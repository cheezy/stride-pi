// (W3286) The hook outcomes — the port of stride's W3280, section 24 of
// stride/docs/porting-live-reporting.md, after stride-opencode's
// src/hook-outcome.ts (W3285). The reference is stride_hook_outcome_event,
// stride_hook_attempt_next, stride_hook_outcome_start and
// stride_hook_outcome_end in stride/hooks/stride-hook.sh.
//
// A run of ## after_doing or ## before_review posts `started` before its first
// command and `finished` or `failed` after its last, both waited for, so a
// failed outcome leaves before the hook returns its failure. A failed event
// carries the failing .stride.md command line, cut to 200 code points, and
// NEVER any output: nothing here reads a result's output.
//
// The posts go through the step events' gates and the run's shared budget
// (step-events.ts). Never fatal. No Pi import, so the tests run under plain
// `node --test`.

import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { readAuth, stateDir, type HeartbeatDeps } from "./heartbeat.ts";
import type { HookResult } from "./hook-result.ts";
import {
  HOOK_ATTEMPT,
  claimedPair,
  clampDuration,
  jqString,
  newStepBudget,
  postForeground,
  strideDirReal,
  type StepBudget,
} from "./step-events.ts";

/** A failed_command is cut to this many code points. */
export const COMMAND_MAX_CODE_POINTS = 200;
const ATTEMPT_MAX = 999;

/** The sections that report an outcome. */
export type OutcomeHook = "after_doing" | "before_review";

/**
 * The command line a failed event carries, as stride's jq filter cuts it: over
 * 200 code points it keeps the first 200 back to the end of the last whole word
 * in them, so a token straddling the cut is dropped whole rather than sent in
 * part, where the server's redaction could no longer recognise it. "" when
 * nothing is left.
 */
export function cutCommand(command: string): string {
  const points = Array.from(command);
  if (points.length <= COMMAND_MAX_CODE_POINTS) return command;
  let kept = points.slice(0, COMMAND_MAX_CODE_POINTS).join("");
  if (!/^[ \t\r\n]/.test(points[COMMAND_MAX_CODE_POINTS])) kept = kept.replace(/[^ \t\r\n]+$/, "");
  return kept.replace(/[ \t\r\n]+$/, "");
}

/** What a failed section adds to its outcome. */
export interface OutcomeFailure {
  timedOut: boolean;
  command: string;
}

/** One outcome event, keys in stride's fixed order. */
export function hookOutcomeEvent(
  step: OutcomeHook,
  state: "started" | "finished" | "failed",
  attempt: number,
  durationMs = 0,
  failure?: OutcomeFailure,
): string {
  let ev = `{"step":"${step}","state":"${state}","attempt":${attempt}`;
  if (state !== "started") ev += `,"duration_ms":${clampDuration(durationMs)}`;
  if (state === "failed" && failure) {
    if (failure.timedOut) ev += `,"reason_code":"timed_out"`;
    const command = cutCommand(failure.command);
    if (command) ev += `,"failed_command":${jqString(command)}`;
  }
  return `${ev}}`;
}

/**
 * The attempt number of this run of `hook`: the first n from 1 whose
 * .stride/.hook-attempt.<task>.<claim>.<hook>.<n> this call creates, so two
 * runs racing get different numbers. A name that exists in any form, a dangling
 * link included, is skipped without being opened. A name that cannot be created
 * and does not exist means .stride/ is unusable: null.
 */
export function nextHookAttempt(root: string, tid: string, cid: string, hook: OutcomeHook): number | null {
  try {
    mkdirSync(stateDir(root), { recursive: true });
    if (!strideDirReal(root)) return null;
  } catch {
    return null;
  }
  for (let n = 1; n <= ATTEMPT_MAX; n++) {
    const file = join(stateDir(root), `${HOOK_ATTEMPT}${tid}.${cid}.${hook}.${n}`);
    if (lstatExists(file)) continue;
    try {
      closeSync(openSync(file, "wx"));
      return n;
    } catch {
      if (!lstatExists(file)) return null;
    }
  }
  return null;
}

/** True when the name exists, without following it. */
function lstatExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** A hook run to report on. */
export interface HookOutcomeRequest {
  hook: OutcomeHook;
  /** The task id the completion names, or "cache" to take the env cache's. */
  want: "cache" | string;
  /** A before_review run of a task held for review. */
  review?: boolean;
  budget: StepBudget;
}

/**
 * The before_review request for a completion its own response proved: only a
 * task held for review (needs_review true) with a numeric id reports. A task
 * that needed no review is Done and its claim is gone.
 */
export function reviewOutcomeRequest(
  data: { id?: unknown; needs_review?: unknown } | null | undefined,
): HookOutcomeRequest | undefined {
  if (!data || data.needs_review !== true) return undefined;
  const id = String(data.id);
  if (!/^[0-9]{1,18}$/.test(id)) return undefined;
  return { hook: "before_review", want: id, review: true, budget: newStepBudget() };
}

export interface HookOutcomeRun {
  end(result: HookResult): Promise<void>;
}

/**
 * Before a section's first command: decides whether this run reports, takes the
 * attempt number and posts started, awaited. Returns the run whose end() posts
 * finished or failed once, or null when nothing is reported. Never throws.
 */
export async function startHookOutcome(
  deps: HeartbeatDeps,
  request: HookOutcomeRequest,
): Promise<HookOutcomeRun | null> {
  try {
    const { hook, review, budget } = request;
    if (budget.down) return null;
    const ids = claimedPair(deps, review);
    if (!ids) return null;
    if (request.want !== "cache" && request.want !== ids.tid) return null;
    if (!readAuth(deps.root)) return null;
    const attempt = nextHookAttempt(deps.root, ids.tid, ids.cid, hook);
    if (attempt === null) return null;
    const post = (events: string) =>
      postForeground(deps, {
        wantTid: ids.tid,
        wantCid: ids.cid,
        label: hook,
        events,
        mark: null,
        review,
        budget,
      });
    await post(hookOutcomeEvent(hook, "started", attempt));
    let ended = false;
    return {
      async end(result: HookResult): Promise<void> {
        try {
          if (ended) return;
          ended = true;
          await post(
            result.success
              ? hookOutcomeEvent(hook, "finished", attempt, result.durationMs)
              : hookOutcomeEvent(hook, "failed", attempt, result.durationMs, {
                  timedOut: result.timedOut === true,
                  command: result.failedCommand ?? "",
                }),
          );
        } catch {
          // never fatal
        }
      },
    };
  } catch {
    return null;
  }
}

/**
 * Runs a section between its two outcome posts and returns its result
 * unchanged. With no request, or one that reports nothing, it only runs it.
 */
export async function runWithOutcome(
  deps: HeartbeatDeps,
  request: HookOutcomeRequest | undefined,
  run: () => Promise<HookResult>,
): Promise<HookResult> {
  const report = request ? await startHookOutcome(deps, request) : null;
  const result = await run();
  await report?.end(result);
  return result;
}
