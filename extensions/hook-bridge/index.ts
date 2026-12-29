/**
 * stride-pi hook-bridge extension
 *
 * Bridges Pi's tool_call / tool_result events onto Stride's five .stride.md
 * lifecycle hooks (before_doing, after_doing, before_review, after_review,
 * after_goal). Mirrors stride-gemini/hooks/stride-hook.sh in behavior.
 *
 * Implementation choices (see stride-pi/docs/ADR-002-hook-mechanism.md):
 *   - before_doing / before_review / after_review run in tool_result (post-call).
 *     Failures are logged but do not affect the call (it already succeeded).
 *   - after_doing runs in tool_call (pre-call). Failure returns
 *     { block: true, reason } to veto the /complete curl — handler return
 *     shape is ToolCallEventResult.
 *   - after_goal is not URL-routed; it fires when the /complete or
 *     /mark_reviewed response payload bundles an after_goal entry (see
 *     after-goal-detector.ts / after-goal-runner.ts).
 *   - Each hook has its own budget from HOOK_TIMEOUTS_MS (after_doing
 *     300 000 ms, the other four 60 000 ms), not a single shared deadline.
 *     runHookCommands runs the section's commands sequentially, giving each
 *     command the time still remaining in the hook budget; when the budget is
 *     exhausted the child is SIGTERM'd then SIGKILL'd after a 5 s grace.
 *   - After a successful claim, the API response is parsed to extract task
 *     metadata and written to `.stride-env-cache` so subsequent hook
 *     commands can reference $TASK_IDENTIFIER, $TASK_TITLE, etc.
 *     (D518) The response is first found among whatever else the claim command
 *     printed (claim-reply.ts); a claim that ends without its claim id adds one
 *     fixed warning line to its own tool result.
 *   - The cache is deleted after after_review fires.
 *   - (W2607) The same claim also saves the response's data object to
 *     `.stride/.task-<IDENTIFIER>.json` (task-file.ts), after the claim-time
 *     cleanup. It is deleted by a completion that needs no review, by the
 *     after_review cleanup, or by the next claim of a different task.
 *   - (W2532) After the ## before_doing section, the attachments that the
 *     claim's own proven output lists are downloaded into
 *     `.stride/attachments/<STEM>/` with manifest.json written last
 *     (attachments.ts). Never fatal; nothing reaches stdout.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { isToolCallEventType, isBashToolResult } from "@mariozechner/pi-coding-agent";

import { parseHookSection } from "./stride-md-parser.js";
import { detectStrideHook, taskIdFromCommand, type StrideHookName } from "./curl-matcher.js";
import {
  clearLoopState,
  provenCompletionData,
  recordLoopStateForCompletion,
} from "./loop-state.js";
import {
  deleteTaskFileAfterCompletion,
  deleteTaskFileForEnv,
  recordClaimedTask,
  runClaimSteps,
} from "./task-file.js";
import {
  ADVISORY_CUSTOM_TYPE,
  decideAdvisoryContinuation,
  type AdvisoryDecision,
} from "./advisory-continuation.js";
import {
  finalizeAfterDoing,
  selfHealChangedFilesUpload,
  readFinalizerEnv,
  captureClaimDirtyBaseline,
  writeClaimDirtyBaseline,
  CHANGED_FILES_SNAPSHOT_FILE,
  DIFF_UPLOAD_STATE_FILE,
  CLAIM_DIRTY_BASELINE_FILE,
} from "./changed-files.js";
import {
  responseHasAfterGoal,
  extractGoalEnvFromResult,
  extractPhaseHookEnvFromResult,
  toolOutputCandidates,
  toolResultText,
} from "./after-goal-detector.js";
import {
  getAfterGoalStatus,
  readCanonicalResponse,
  writeCanonicalResponse,
} from "./after-goal-status.js";
import { runAfterGoalAndCleanup } from "./after-goal-runner.js";
import { downloadClaimAttachments } from "./attachments.js";
import { type HookResult, formatHookResultJson } from "./hook-result.js";
import { runHookCommands } from "./hook-runner.js";
import {
  appendStopNotice,
  claimLivenessFromOutput,
  isStrideApiCommand,
  readCacheIds,
  type HeartbeatDeps,
} from "./heartbeat.js";
import {
  maybeLiveReport,
  noteSessionKey,
  recordCompletedClaim,
  sectionActivity,
  type SignalActivity,
} from "./session-signal.js";
import { readInstalledVersion } from "./check-plugin-current.js";
import { clearStateLinks, readTextFile, strideDirIsLink, writeStateFile } from "./state-file.js";
import { readStrideAuth } from "./stride-auth.js";
import { CLAIM_WARNING, readClaimOutput } from "./claim-reply.js";
import {
  agentStepPost,
  agentStepPre,
  completeTarget,
  newStepBudget,
  postStepClaim,
  postStepComplete,
} from "./step-events.js";
import { type HookOutcomeRequest, reviewOutcomeRequest, runWithOutcome } from "./hook-outcome.js";
import {
  type TaskEnv,
  TASK_ENV_KEYS,
  applyClaimLiveness,
  parseEnvCacheText,
  resolveClaimEnvCache,
  resolveFinalizeBeforeDoingEnv,
  taskToEnv,
} from "./env-cache.js";

// Per-hook timeout budgets. after_doing runs the full quality-gate suite
// (tests/lint/build) so it gets the largest window; the others are quick
// pre/post actions. The early changed-files snapshot is captured BEFORE the
// after_doing gate runs (and re-attempted by the before_review self-heal), so
// even if a long gate exhausts this budget the diff still survives. Matches the
// README timeout table and the canonical stride hooks.json 300s after_doing.
const HOOK_TIMEOUTS_MS: Record<StrideHookName, number> = {
  before_doing: 60_000,
  after_doing: 300_000,
  before_review: 60_000,
  after_review: 60_000,
  after_goal: 60_000,
};

// (W3254) This extension's own version, for the heartbeat's `client` field.
// Read once at load; null (no `client` sent) when it cannot be read.
const HEARTBEAT_PLUGIN_VERSION: string | null = (() => {
  try {
    return readInstalledVersion(path.dirname(fileURLToPath(import.meta.url)))?.version ?? null;
  } catch {
    return null;
  }
})();

function heartbeatDeps(cwd: string): HeartbeatDeps {
  return {
    root: cwd,
    env: process.env,
    now: Date.now,
    fetch: globalThis.fetch,
    pluginVersion: HEARTBEAT_PLUGIN_VERSION,
  };
}

/**
 * (W3254) Fire the claim heartbeat and never wait for it. maybeLiveReport is
 * synchronous up to its stamp write and returns the in-flight post, which is
 * deliberately not awaited: a hanging server must never slow a tool call or a
 * hook. This is the only place the real fetch is handed to the heartbeat.
 * (W3266, port of stride W3261) With no claim it sends the session signal
 * instead; `activity` is passed only by the section runner, in-process, so a
 * tool event never names one.
 */
function fireHeartbeat(cwd: string, activity?: SignalActivity): void {
  try {
    maybeLiveReport(heartbeatDeps(cwd), activity)?.then(undefined, () => {});
  } catch {
    // never fatal to the tool call
  }
}

/**
 * (W3335, port of stride W3274) Fire a dispatch step event and never wait for
 * it. Only a dispatch_agent event is acted on, and of its input only `agent`
 * is read (step-events.ts): never the prompt.
 */
function fireAgentStep(cwd: string, event: unknown, phase: "pre" | "post"): void {
  try {
    const deps = heartbeatDeps(cwd);
    (phase === "pre" ? agentStepPre(deps, event) : agentStepPost(deps, event))?.then(
      undefined,
      () => {},
    );
  } catch {
    // never fatal to the tool call
  }
}

export default function (pi: ExtensionAPI): void {
  // (W3254) The claim heartbeat on every tool call, of every tool, registered
  // ahead of the bash-only handler below so its early returns cannot skip it,
  // and before the after_doing gate can hold the call for minutes. Pi does not
  // catch a throwing tool_call handler, so this one cannot throw.
  // (W3266) It first stores the SHA-256 of this Pi session's id for the
  // session signal — from the runtime's session manager, never the tool input.
  pi.on("tool_call", (event, ctx) => {
    // (D605) The skills' own commands write in .stride/ with > and tee, which
    // follow a link, so the links there go before a command runs.
    if (isToolCallEventType("bash", event)) clearStateLinks(ctx.cwd, ".stride-env-cache");
    try {
      noteSessionKey(ctx.cwd, () => ctx.sessionManager.getSessionId(), process.env);
    } catch {
      // never fatal to the tool call
    }
    fireHeartbeat(ctx.cwd);
    // (W3335) explorer or reviewer started, before a dispatch_agent call runs.
    fireAgentStep(ctx.cwd, event, "pre");
    return undefined;
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!isToolCallEventType("bash", event)) return;
    const command = event.input.command;
    const hook = detectStrideHook("pre", command);
    if (hook !== "after_doing") return;

    // Capture and PUT the diff snapshot BEFORE the after_doing gate runs, so a
    // gate failure or timeout still leaves a usable snapshot on the server. The
    // post-gate finalize below refreshes it with the gate's own changes. This
    // pre-gate call is gated to after_doing by the early return above, so it
    // never fires for before_doing/before_review/after_review/after_goal.
    try {
      await finalizeAfterDoing({ cwd: ctx.cwd, command, ...readFinalizerEnv(ctx.cwd) });
    } catch {
      // intentional: never veto /complete on capture/upload failure
    }

    // (W3286, port of stride W3280) started before the section, finished or
    // failed after it, both inside runHook, so a failed outcome is out before the
    // block below. One budget covers them and complete started.
    const budget = newStepBudget();
    const want = completeTarget(command);
    const outcome: HookOutcomeRequest | undefined =
      want === null ? undefined : { hook: "after_doing", want, budget };
    const result = await runHook(hook, ctx, undefined, outcome);
    if (result && !result.success) {
      return {
        block: true,
        reason: formatBlockReason(result),
      };
    }

    // Gate succeeded (or no hook configured). Refresh the snapshot so any
    // changes the gate itself produced (e.g. formatters) are captured. Fail-soft:
    // any error here must not block the agent's /complete curl.
    try {
      await finalizeAfterDoing({ cwd: ctx.cwd, command, ...readFinalizerEnv(ctx.cwd) });
    } catch {
      // intentional: never veto /complete on capture/upload failure
    }

    // (W3335, port of stride W3273) complete started and the skipped events,
    // awaited (bounded, never throws) so they reach the server before the
    // completion request, while the claim is still held. Never reached when
    // the gate blocked above.
    try {
      await postStepComplete(heartbeatDeps(ctx.cwd), command, ctx.cwd, budget);
    } catch {
      // never fatal to the completion
    }
    return;
  });

  pi.on("tool_result", async (event, ctx) => {
    if (!isBashToolResult(event)) return;
    const command = readBashCommand(event.input);
    if (!command) return;

    const hook = detectStrideHook("post", command);
    if (!hook) return;

    // (D518) Pi's content is a list of blocks; every reader below takes text.
    const output = toolResultText(event.content);
    // The claim's own reply, "" when its output holds none that can be trusted.
    let claimReply = "";
    let warnNoClaimId = false;

    if (hook === "before_doing") {
      if (strideDirIsLink(ctx.cwd)) {
        process.stderr.write(
          "stride-pi: .stride is a link, so it is not used: no heartbeat, step report or task file. Make it a real folder.\n",
        );
      }
      // (D142) Persist task IDENTITY only and strip any inherited
      // TASK_BASE_REF / TASK_BASE_REF_TRUSTED. The base is (re)captured and
      // (re)persisted AFTER runHook returns (finalizeBeforeDoing below), once
      // the ## before_doing section's `git pull` has moved HEAD to the
      // post-pull branch point — capturing it now would anchor the diff at the
      // PRE-pull commit and span another clone's pulled work (D132/W1678).
      // (W2607) The identity the cache held BEFORE this claim, so the claim can
      // delete the previous task's file once the cache no longer names it.
      const priorEnv = loadEnvCache(ctx.cwd);
      // (D518) A claim command can print other text around the reply. The task's
      // identity, the claim id, the task file and the attachments all come from
      // the one reply found in THIS call's own output, so they can never name
      // different claims.
      const claim = readClaimOutput(
        toolOutputCandidates(output, event.details)[0] ?? "",
        priorEnv.TASK_CLAIM_ID ?? "",
      );
      claimReply = claim.text;
      const taskEnv = taskEnvFromReply(claimReply);
      // (W3254) TASK_CLAIM_ID and AGENT_NAME come from this claim's own
      // output, and only when it names the task just parsed.
      const resolved = applyClaimLiveness(
        resolveClaimEnvCache(taskEnv, priorEnv),
        taskEnv,
        claimLivenessFromOutput(claimReply, undefined, taskEnv.TASK_ID),
      );
      if (resolved) writeEnvCache(ctx.cwd, resolved);
      // (D518) Tell the agent when this claim ends without its id on disk, where
      // the heartbeat reads it. An older server sends no id, and a refused claim
      // has nothing to report on.
      if (claim.kind === "reply" || claim.kind === "unreadable") {
        const saved = resolved?.TASK_CLAIM_ID;
        warnNoClaimId = saved === undefined || readCacheIds(ctx.cwd)?.cid !== saved;
      }
      // (W3335, port of stride W3273) claim finished, in the background, once
      // this claim's own response proved the task and its claim id and the
      // cache names the same pair. Never awaited.
      try {
        if (resolved?.TASK_ID && resolved.TASK_CLAIM_ID) {
          postStepClaim(heartbeatDeps(ctx.cwd), resolved.TASK_ID, resolved.TASK_CLAIM_ID)?.then(
            undefined,
            () => {},
          );
        }
      } catch {
        // never fatal to the claim
      }
      runClaimSteps({
        clearPriorTask: () => {
          // Clear any leftover snapshot/upload-state/claim-dirty-baseline from a
          // prior task so a stale 2xx cannot suppress the new task's before_review
          // self-heal. Runs on the claim regardless of whether task env parsed. The
          // claim-time dirty baseline is likewise (re)recorded post-section, hashed
          // against the post-pull tree.
          deleteDiffArtifacts(ctx.cwd);
          // (W2150) A claim opens a new task window, so the previous completion's
          // loop-state record is stale. Cleared unconditionally on ANY command
          // matching the claim URL -- success or failure of the claim itself --
          // exactly as stride-hook.sh does. The routing is by URL pattern, and an
          // over-eager clear costs only a missed gate, which is the safe side.
          clearLoopState(ctx.cwd);
        },
        // (W2607) Save the claimed task's data object to
        // .stride/.task-<IDENTIFIER>.json -- AFTER the cleanup above, and before
        // ## before_doing runs -- deleting the previous task's file first when
        // it names a different task. A failed, truncated or identity-unproven
        // claim writes nothing, deletes nothing, and leaves any earlier file
        // untouched.
        recordTaskFile: () => {
          recordClaimedTask(ctx.cwd, claimReply, undefined, priorEnv);
        },
      });
    }

    // before_review self-heal: if the after_doing finalize never landed the
    // diff (gate timeout, transport failure, non-2xx), re-upload it now on the
    // fresh tool_result budget. Gated to before_review; fail-soft.
    if (hook === "before_review") {
      try {
        // (W2998) The server's before_review hook env overrides the cached
        // TASK_NEEDS_REVIEW for the no-review gate — the server decides.
        await selfHealChangedFilesUpload({
          cwd: ctx.cwd,
          command,
          ...readFinalizerEnv(ctx.cwd),
          hookEnv: extractPhaseHookEnvFromResult(output, event.details, "before_review"),
        });
      } catch {
        // intentional: never disturb the already-succeeded /complete call
      }
    }

    // D118 (write side): the after_goal entry rides in the /complete
    // (before_review) or /mark_reviewed (after_review) response, which the
    // harness can truncate — dropping the entry from event.content /
    // details.output. Capture the intercepted output to the canonical file
    // now so the detector below reads the untruncated payload. Only a
    // complete, valid-JSON candidate is written (writeCanonicalResponse
    // refuses anything else), so a truncated output is skipped and any good
    // file from the agent's `| tee` survives; a complete current output
    // overwrites a stale prior-call file.
    if (hook === "before_review" || hook === "after_review") {
      for (const raw of toolOutputCandidates(output, event.details)) {
        if (writeCanonicalResponse(ctx.cwd, raw)) break;
      }
    }

    // (W2150) Record the loop state for a successful completion -- the fleet
    // contract at .stride/.loop-state.json that stride's Stop gate reads out of
    // a shared checkout. Gated to before_review (the route that fires AFTER a
    // /complete succeeds), placed after the canonical capture above so the
    // guarded Tier 2 fallback can see a fresh file, and before runHook so the
    // ordering mirrors stride-hook.sh. Best-effort throughout: nothing here can
    // disturb the already-succeeded /complete.
    // (W3286) Set only for a task held for review: the only before_review run
    // that reports an outcome.
    let reviewOutcome: HookOutcomeRequest | undefined;
    if (hook === "before_review") {
      let sessionId = "";
      try {
        sessionId = ctx.sessionManager.getSessionId() ?? "";
      } catch {
        sessionId = "";
      }
      recordLoopStateForCompletion({
        cwd: ctx.cwd,
        ownCandidates: toolOutputCandidates(output, event.details),
        canonicalText: readCanonicalResponse(ctx.cwd),
        taskId: taskIdFromCommand(command),
        sessionId,
      });
      // (W2607) A completion that needs no review is never followed by
      // /mark_reviewed, so the after_review cleanup would never delete the
      // task file. Reads only this call's own output. Best-effort.
      try {
        deleteTaskFileAfterCompletion(
          ctx.cwd,
          toolOutputCandidates(output, event.details),
          loadEnvCache(ctx.cwd),
        );
      } catch {
        // intentional: never disturb the already-succeeded /complete call
      }
      // (W3266) A proven completion of the cache's own task records its
      // task:claim pair in .heartbeat-completed, so the cache kept for the
      // after_goal PATCH no longer counts as a claim: no heartbeat (and so no
      // 409 stop message) for a finished task, and the session signal resumes.
      // A 422 proves nothing and writes nothing. Best-effort.
      try {
        const proven = provenCompletionData({
          ownCandidates: toolOutputCandidates(output, event.details),
          canonicalText: readCanonicalResponse(ctx.cwd),
          taskId: taskIdFromCommand(command),
        });
        recordCompletedClaim(ctx.cwd, proven);
        reviewOutcome = reviewOutcomeRequest(proven);
      } catch {
        // intentional: never disturb the already-succeeded /complete call
      }
    }

    const result = await runHook(hook, ctx, undefined, reviewOutcome);
    if (result && !result.success) {
      reportNonBlockingFailure(ctx, result);
    }

    // (D142) Capture TASK_BASE_REF only now — AFTER the ## before_doing section
    // ran its `git pull` / branch checkout — so the base is the post-pull branch
    // point, then re-record the claim-time dirty baseline against that same
    // post-pull tree. Runs even when the section failed (the claim already
    // succeeded — this tool_result cannot veto it — and a partially-run section
    // still leaves HEAD more accurate than the pre-pull value). No-op for every
    // other hook route.
    if (hook === "before_doing") {
      const baseRef = captureBaseRef(ctx.cwd);
      const finalized = resolveFinalizeBeforeDoingEnv(baseRef, loadEnvCache(ctx.cwd));
      if (finalized) writeEnvCache(ctx.cwd, finalized);
      writeClaimDirtyBaseline(ctx.cwd, captureClaimDirtyBaseline(ctx.cwd));
      // (W2532) Download the attachments THIS claim's own output lists, only
      // when that output proves the task identity; never from the env cache
      // or a persisted response. Runs after the ## before_doing section, as
      // stride-hook.sh does, so a slow download cannot shrink the section's
      // budget. Awaited so manifest.json exists before the agent's next turn;
      // bounded by the module's own 120 s budget. Never fatal, nothing on
      // stdout.
      try {
        await downloadClaimAttachments(ctx.cwd, claimReply, undefined, { fetch });
      } catch {
        // intentional: never disturb the already-succeeded claim
      }
    }

    // Run `## after_goal` (when the server bundled one) and then clean up
    // the env cache. Ordering matters: cleanup must follow after_goal so
    // the hook runs with its env intact on the mark_reviewed route. The
    // forwarded goalEnv carries the GOAL_* / BOARD_* / COLUMN_* /
    // AGENT_NAME values the server supplied verbatim in `hook.env`. The
    // detector reads the canonical file FIRST (D118 read side) via the
    // injected reader, falling back to the tool-output candidates.
    const canonicalReader = () => readCanonicalResponse(ctx.cwd);
    await runAfterGoalAndCleanup(hook, !result || result.success, output, event.details, {
      hasAfterGoal: (content, details) => responseHasAfterGoal(content, details, canonicalReader),
      extractGoalEnv: (content, details) =>
        extractGoalEnvFromResult(content, details, canonicalReader),
      // D119: when the fast path (file/output) detects no after_goal — the
      // truncated-output case — ask the server directly. Keyed off the just-
      // completed task id (from the env cache written at claim time), with
      // the address and token of .stride_auth.md.
      // Returns null when we cannot form the request, so the runner no-ops.
      freshAfterGoalStatus: async () => {
        const { taskId } = readFinalizerEnv(ctx.cwd);
        const { apiBase, token } = readStrideAuth(ctx.cwd);
        if (!taskId || !apiBase || !token) return null;
        return getAfterGoalStatus({ fetch, apiBase, token, taskId });
      },
      runAfterGoal: (goalEnv) => runHook("after_goal", ctx, goalEnv),
      emitResult: (agResult) => process.stdout.write(formatHookResultJson(agResult) + "\n"),
      deleteEnvCache: () => {
        // (W2607) The task file's name comes from the env cache, so delete it
        // before the cache goes.
        deleteTaskFileForEnv(ctx.cwd, loadEnvCache(ctx.cwd));
        deleteEnvCache(ctx.cwd);
        deleteDiffArtifacts(ctx.cwd);
      },
    });

    // (D518) One more text block; the reply, the exit code and isError stay.
    if (warnNoClaimId) {
      return { content: [...event.content, { type: "text" as const, text: CLAIM_WARNING }] };
    }
  });

  // (W3254) The stop notice and the claim heartbeat after every tool call, of
  // every tool. Registered AFTER the bridge's tool_result handler, so the
  // bridge parses unmodified output and a claim in this same call has already
  // written its new TASK_CLAIM_ID (a notice for the old claim is then dropped).
  // The notice is delivered before the heartbeat's due and opt-out checks. The
  // bash command is read only to keep the notice off a Stride API call's JSON;
  // the heartbeat itself is never given the tool input.
  pi.on("tool_result", (event, ctx) => {
    try {
      const command = isBashToolResult(event) ? readBashCommand(event.input) : null;
      const content = appendStopNotice(ctx.cwd, event.content, isStrideApiCommand(command));
      fireHeartbeat(ctx.cwd);
      // (W3335) explorer or reviewer finished, after a dispatch_agent call.
      fireAgentStep(ctx.cwd, event, "post");
      return content ? { content: content as typeof event.content } : undefined;
    } catch {
      return undefined;
    }
  });

  // (W2151) Advisory loop continuation.
  //
  // NOT a gate, and not a weaker version of one: `turn_end` and `agent_end`
  // register with no result type, so nothing this extension puts on them could
  // refuse a stop even in principle. This fires at the head of the NEXT turn --
  // the turn that should have claimed the next task has already ended, and if
  // the user never prompts again this never runs at all. See the ADR-002
  // addendum for why that is the strongest thing available in this runtime.
  //
  // All the logic lives in advisory-continuation.ts, which is Pi-free and takes
  // `fetch` as a parameter. This site is the only place the real global fetch is
  // supplied to it. Plain `node --test` cannot load this file; the tests that do
  // (heartbeat-wiring.test.ts, behind a module hook) replace globalThis.fetch for
  // every test and never fire this event, so no test calls the API.
  pi.on("before_agent_start", async (_event, ctx) => {
    let sessionId = "";
    try {
      sessionId = ctx.sessionManager.getSessionId() ?? "";
    } catch {
      sessionId = "";
    }
    let decision: AdvisoryDecision;
    try {
      decision = await decideAdvisoryContinuation({ cwd: ctx.cwd, sessionId, fetch });
    } catch {
      return; // never disturb the user's turn
    }
    if (!decision.inject) return;
    // Deliberately no `systemPrompt`: that field chains across extensions and
    // would persist a Stride instruction into unrelated turns. One message is
    // the smallest thing that satisfies the requirement.
    return {
      message: {
        customType: ADVISORY_CUSTOM_TYPE,
        content: decision.text,
        display: true,
      },
    };
  });
}

async function runHook(
  hook: StrideHookName,
  ctx: ExtensionContext,
  extraEnv?: Record<string, string>,
  outcome?: HookOutcomeRequest,
): Promise<HookResult | null> {
  const stridePath = path.join(ctx.cwd, ".stride.md");
  if (!fs.existsSync(stridePath)) return null;

  let content: string;
  try {
    content = readTextFile(stridePath);
  } catch {
    return null;
  }

  const commands = parseHookSection(content, hook);
  if (commands.length === 0) return null;

  const env = buildHookEnv(ctx.cwd, hook, extraEnv);
  // (W3254) A long section heartbeats between its commands, never before the
  // first; a 409 it gets leaves a notice for the next tool result.
  // (W3266) after_review and after_goal name their activity in the signal.
  // (W3286) The outcome posts sit outside the section's own time budget, and an
  // empty or absent section has already returned, so it reports nothing.
  return runWithOutcome(heartbeatDeps(ctx.cwd), outcome, () =>
    runHookCommands(hook, commands, ctx.cwd, env, ctx.signal, HOOK_TIMEOUTS_MS[hook], () =>
      fireHeartbeat(ctx.cwd, sectionActivity(hook)),
    ),
  );
}

function buildHookEnv(
  cwd: string,
  hook: StrideHookName,
  extraEnv?: Record<string, string>,
): NodeJS.ProcessEnv {
  const cached = loadEnvCache(cwd);
  return {
    ...process.env,
    ...cached,
    ...(extraEnv ?? {}),
    HOOK_NAME: hook,
  };
}

function envCachePath(cwd: string): string {
  return path.join(cwd, ".stride-env-cache");
}

function loadEnvCache(cwd: string): TaskEnv {
  const file = envCachePath(cwd);
  if (!fs.existsSync(file)) return {};

  let text: string;
  try {
    text = readTextFile(file);
  } catch {
    return {};
  }

  // (W3254) Quote-aware, so a multi-line value is read whole and a line inside
  // it is never taken as a key.
  const result: TaskEnv = {};
  for (const [key, value] of Object.entries(parseEnvCacheText(text))) {
    if (!(TASK_ENV_KEYS as readonly string[]).includes(key)) continue;
    result[key as (typeof TASK_ENV_KEYS)[number]] = value;
  }
  return result;
}

function writeEnvCache(cwd: string, env: TaskEnv): void {
  const lines: string[] = [];
  for (const key of TASK_ENV_KEYS) {
    const value = env[key];
    if (value === undefined || value === null || value === "") continue;
    const escaped = String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    lines.push(`${key}='${escaped}'`);
  }
  if (lines.length === 0) return;
  // Best effort — the env cache is an optimization, not a correctness requirement.
  writeStateFile(envCachePath(cwd), `${lines.join("\n")}\n`);
}

function deleteEnvCache(cwd: string): void {
  try {
    fs.rmSync(envCachePath(cwd), { force: true });
  } catch {
    // best effort
  }
}

/**
 * Remove the changed-files snapshot and diff-upload-state artifacts. Called on
 * claim (clear any prior task's leftovers) and after_review (final cleanup), so
 * a stale 2xx upload-state can never suppress a later task's self-heal. Mirrors
 * the rm cleanup in stride-hook.sh's claim and after_review paths. Best-effort.
 */
function deleteDiffArtifacts(cwd: string): void {
  for (const name of [
    CHANGED_FILES_SNAPSHOT_FILE,
    DIFF_UPLOAD_STATE_FILE,
    CLAIM_DIRTY_BASELINE_FILE,
  ]) {
    try {
      fs.rmSync(path.join(cwd, name), { force: true });
    } catch {
      // best effort
    }
  }
}

/**
 * Capture the commit HEAD points at when the task is claimed (before_doing).
 * changed-files anchors its per-file diff to this baseline (via TASK_BASE_REF in
 * the env cache) so a multi-commit task reports the full claim->completion delta
 * instead of only the last commit. Mirrors stride-hook.sh, which runs
 * `git rev-parse HEAD` at claim and writes TASK_BASE_REF. Best-effort: returns
 * "" on any git failure, which makes resolveBase fall back to HEAD~1.
 */
function captureBaseRef(cwd: string): string {
  try {
    const result = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf-8",
    });
    if (result.status === 0 && typeof result.stdout === "string") {
      return result.stdout.trim();
    }
  } catch {
    // best effort — absent a base ref, changed-files falls back to HEAD~1
  }
  return "";
}

function readBashCommand(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const cmd = (input as Record<string, unknown>).command;
  return typeof cmd === "string" ? cmd : null;
}

/**
 * Task metadata from a claim reply: the `{data: {...}}` API envelope, or the
 * unwrapped `{id, ...}` task object. `reply` is what readClaimOutput found, one
 * JSON document or "", which gives an empty env.
 */
function taskEnvFromReply(reply: string): TaskEnv {
  try {
    const task = extractTaskObject(JSON.parse(reply));
    return task ? taskToEnv(task) : {};
  } catch {
    return {};
  }
}

function extractTaskObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (obj.data && typeof obj.data === "object" && "id" in (obj.data as object)) {
    return obj.data as Record<string, unknown>;
  }
  if ("id" in obj) return obj;
  return null;
}

function formatBlockReason(result: HookResult): string {
  const failed = result.failedCommand ?? "<unknown>";
  const head = `Stride ${result.hook} hook failed (exit ${result.exitCode}). Command: ${failed}`;
  const tail = result.output ? truncate(result.output, 2000) : "(no output captured)";
  return `${head}\n\n${tail}`;
}

function reportNonBlockingFailure(ctx: ExtensionContext, result: HookResult): void {
  const failed = result.failedCommand ?? "<unknown>";
  const message = `Stride ${result.hook} hook failed (exit ${result.exitCode}). Command: ${failed}`;
  // stderr so the agent and operator both see it; tool_result is not modified.
  process.stderr.write(`${message}\n${truncate(result.output, 1000)}\n`);
  try {
    ctx.ui?.notify(message, "warning");
  } catch {
    // ctx.ui may be unavailable in -p / JSON mode
  }
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…(truncated, ${text.length - max} more chars)`;
}
