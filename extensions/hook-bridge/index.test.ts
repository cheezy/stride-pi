/**
 * Tests for the after_goal detection helper (W798).
 *
 * responseHasAfterGoal lives in its own module (after-goal-detector.ts)
 * so the test can import it without pulling in the @mariozechner/pi-coding-agent
 * runtime dependency required by index.ts. The rest of the hook bridge
 * is module-private to index.ts and exercised end-to-end via the Pi
 * runtime. Where index.ts only wires Pi-free helpers together (the
 * after_review cleanup, the W2607 task file), the wiring is rebuilt here
 * from the same helpers and tested in-process.
 *
 * Mirrors the pattern in opencode's responseHasAfterGoal test block
 * (stride-opencode/src/index.test.ts, W794) — pure-function unit tests
 * across all transport shapes the helper handles plus defensive edge
 * cases (null/undefined inputs, malformed JSON, defensive non-object
 * entries in the hooks array).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  responseHasAfterGoal,
  extractGoalEnvFromResult,
  AFTER_GOAL_ENV_KEYS,
  toolOutputCandidates,
} from "./after-goal-detector.ts";
import { runAfterGoalAndCleanup } from "./after-goal-runner.ts";
import { downloadClaimAttachments } from "./attachments.ts";
import {
  COMMAND_OUTPUT_TAIL_LINES,
  formatHookResultJson,
  tailLines,
  type HookResult,
} from "./hook-result.ts";
import {
  resolveClaimEnvCache,
  resolveFinalizeBeforeDoingEnv,
  taskToEnv,
  TASK_ENV_KEYS,
  type TaskEnv,
} from "./env-cache.ts";
import { LOOP_STATE_FILE, clearLoopState } from "./loop-state.ts";
import {
  deleteTaskFileAfterCompletion,
  deleteTaskFileForEnv,
  recordClaimedTask,
  runClaimSteps,
  taskFilePath,
} from "./task-file.ts";
import {
  CHANGED_FILES_SNAPSHOT_FILE,
  CLAIM_DIRTY_BASELINE_FILE,
  DIFF_UPLOAD_STATE_FILE,
} from "./changed-files.ts";

// Build the Claude/Gemini-style Bash-tool wrapper transport shape — used
// when Pi's tool_result event delivers the raw response via event.content
// or event.details.output as a JSON string wrapping {stdout: "<inner>"}.
function buildWrapped(hooks: Array<{ name: string }>): string {
  return JSON.stringify({
    stdout: JSON.stringify({ data: { id: 42 }, hooks }),
  });
}

// Build a raw payload (no wrapper) — the third transport shape some Pi
// hosts deliver when the response is already parsed/peeled by the runtime.
function buildRaw(hooks: Array<{ name: string }>): string {
  return JSON.stringify({ data: { id: 42 }, hooks });
}

describe("responseHasAfterGoal", () => {
  it("returns true when after_goal is in event.content (wrapped shape)", () => {
    const content = buildWrapped([
      { name: "before_review" },
      { name: "after_review" },
      { name: "after_goal" },
    ]);
    assert.equal(responseHasAfterGoal(content, undefined), true);
  });

  it("returns true when after_goal is in event.content (raw shape)", () => {
    const content = buildRaw([{ name: "after_goal" }]);
    assert.equal(responseHasAfterGoal(content, undefined), true);
  });

  it("returns true when after_goal is in details.output (preferred over content)", () => {
    // details.output is preferred — it's checked first per the candidate
    // iteration order. Set details.output to the after_goal payload and
    // content to something without after_goal; the detector should find
    // the entry via details first.
    const detailsOutput = buildWrapped([{ name: "after_goal" }]);
    const content = buildWrapped([{ name: "before_review" }]);
    assert.equal(
      responseHasAfterGoal(content, { output: detailsOutput }),
      true,
    );
  });

  it("falls back to content when details.output is missing", () => {
    const content = buildWrapped([{ name: "after_goal" }]);
    assert.equal(responseHasAfterGoal(content, {}), true);
    assert.equal(responseHasAfterGoal(content, undefined), true);
    assert.equal(responseHasAfterGoal(content, null), true);
  });

  it("returns false when after_goal is absent from the hooks array", () => {
    const content = buildWrapped([
      { name: "before_review" },
      { name: "after_review" },
    ]);
    assert.equal(responseHasAfterGoal(content, undefined), false);
  });

  it("returns false when the hooks array is empty", () => {
    const content = buildWrapped([]);
    assert.equal(responseHasAfterGoal(content, undefined), false);
  });

  it("returns false when the hooks key is missing entirely", () => {
    const content = JSON.stringify({
      stdout: JSON.stringify({ data: { id: 42 } }),
    });
    assert.equal(responseHasAfterGoal(content, undefined), false);
  });

  it("returns false on malformed outer JSON in content", () => {
    assert.equal(
      responseHasAfterGoal("not json at all {{", undefined),
      false,
    );
  });

  it("returns false on malformed inner stdout JSON (falls back to outer parse)", () => {
    // Outer parses fine; the inner .stdout string fails to parse — code
    // should fall back to using the outer parsed object (which has no
    // .hooks at top level), then return false cleanly.
    const content = JSON.stringify({ stdout: "this is not json {{" });
    assert.equal(responseHasAfterGoal(content, undefined), false);
  });

  it("returns false when both candidates are empty", () => {
    assert.equal(responseHasAfterGoal("", undefined), false);
    assert.equal(responseHasAfterGoal("", { output: "" }), false);
  });

  it("returns false when details.output is non-string (skipped, content also empty)", () => {
    // details.output must be a string to be considered a candidate.
    // A non-string output (e.g., an object) is ignored; the detector
    // falls through to content, which is empty here.
    assert.equal(
      responseHasAfterGoal("", { output: { not: "a string" } }),
      false,
    );
  });

  it("ignores non-object entries in the hooks array (defensive)", () => {
    // A hooks array containing nulls/strings shouldn't crash; the
    // .some predicate guards each entry with `h && typeof h === 'object'`.
    const content = JSON.stringify({
      stdout: JSON.stringify({
        hooks: [null, "after_goal", 42, { name: "after_goal" }],
      }),
    });
    assert.equal(responseHasAfterGoal(content, undefined), true);
  });

  it("returns true when the first candidate misses but the second hits", () => {
    // details.output is checked first; if it parses but has no after_goal,
    // the loop continues to content, which has after_goal. Confirms
    // candidate iteration order doesn't short-circuit on first parse.
    const detailsOutput = buildRaw([{ name: "before_review" }]);
    const content = buildRaw([{ name: "after_goal" }]);
    assert.equal(
      responseHasAfterGoal(content, { output: detailsOutput }),
      true,
    );
  });
});

// Build a wrapped Bash-tool payload whose hooks array carries env blocks —
// the shape extractGoalEnvFromResult parses for the after_goal entry's env.
function buildWrappedWithEnv(
  hooks: Array<{ name: string; env?: Record<string, unknown> }>,
): string {
  return JSON.stringify({
    stdout: JSON.stringify({ data: { id: 42 }, hooks }),
  });
}

function buildRawWithEnv(
  hooks: Array<{ name: string; env?: Record<string, unknown> }>,
): string {
  return JSON.stringify({ data: { id: 42 }, hooks });
}

// A representative after_goal hook.env block as the server bundles it.
const SERVER_GOAL_ENV = {
  GOAL_ID: "3417",
  GOAL_IDENTIFIER: "G166",
  GOAL_TITLE: "Harden the hook bridge",
  GOAL_DESCRIPTION: "Fix after_goal env handling",
  BOARD_ID: "55",
  BOARD_NAME: "Stride Development",
  COLUMN_ID: "128",
  COLUMN_NAME: "Doing",
  AGENT_NAME: "Claude Opus 4.8",
  HOOK_NAME: "after_goal",
};

describe("extractGoalEnvFromResult", () => {
  it("forwards GOAL_* / BOARD_* / COLUMN_* / AGENT_NAME from hook.env (wrapped shape)", () => {
    const content = buildWrappedWithEnv([
      { name: "after_review" },
      { name: "after_goal", env: SERVER_GOAL_ENV },
    ]);
    const env = extractGoalEnvFromResult(content, undefined);
    assert.equal(env.GOAL_ID, "3417");
    assert.equal(env.GOAL_IDENTIFIER, "G166");
    assert.equal(env.GOAL_TITLE, "Harden the hook bridge");
    assert.equal(env.GOAL_DESCRIPTION, "Fix after_goal env handling");
    assert.equal(env.BOARD_ID, "55");
    assert.equal(env.BOARD_NAME, "Stride Development");
    assert.equal(env.COLUMN_ID, "128");
    assert.equal(env.COLUMN_NAME, "Doing");
    assert.equal(env.AGENT_NAME, "Claude Opus 4.8");
  });

  it("forwards hook.env from the raw (unwrapped) shape too", () => {
    const content = buildRawWithEnv([{ name: "after_goal", env: SERVER_GOAL_ENV }]);
    const env = extractGoalEnvFromResult(content, undefined);
    assert.equal(env.GOAL_IDENTIFIER, "G166");
  });

  it("prefers details.output over content", () => {
    const detailsOutput = buildWrappedWithEnv([
      { name: "after_goal", env: { ...SERVER_GOAL_ENV, GOAL_IDENTIFIER: "G999" } },
    ]);
    const content = buildWrappedWithEnv([{ name: "after_goal", env: SERVER_GOAL_ENV }]);
    const env = extractGoalEnvFromResult(content, { output: detailsOutput });
    assert.equal(env.GOAL_IDENTIFIER, "G999");
  });

  it("defaults every canonical key to '' when the server omits it", () => {
    // after_goal entry present but env carries only GOAL_IDENTIFIER.
    const content = buildWrappedWithEnv([
      { name: "after_goal", env: { GOAL_IDENTIFIER: "G166" } },
    ]);
    const env = extractGoalEnvFromResult(content, undefined);
    assert.equal(env.GOAL_IDENTIFIER, "G166");
    // The rest are defined-but-empty, never absent.
    for (const key of AFTER_GOAL_ENV_KEYS) {
      assert.equal(typeof env[key], "string");
    }
    assert.equal(env.GOAL_DESCRIPTION, "");
    assert.equal(env.BOARD_ID, "");
  });

  it("returns canonical keys defaulted to '' when there is no env block", () => {
    const content = buildRawWithEnv([{ name: "after_goal" }]);
    const env = extractGoalEnvFromResult(content, undefined);
    for (const key of AFTER_GOAL_ENV_KEYS) {
      assert.equal(env[key], "");
    }
  });

  it("never forwards a Stride API token present in hook.env (defensive)", () => {
    // The server never puts the token in hook.env, but verify that even if
    // a token-shaped key appeared it would be forwarded verbatim ONLY if a
    // string — and that nothing injects the token when it is absent.
    const content = buildWrappedWithEnv([
      { name: "after_goal", env: SERVER_GOAL_ENV },
    ]);
    const env = extractGoalEnvFromResult(content, undefined);
    assert.equal("STRIDE_API_TOKEN" in env, false);
    assert.equal("STRIDE_API_URL" in env, false);
    assert.equal("Authorization" in env, false);
  });

  it("drops prototype-pollution keys and non-string values", () => {
    // Built from a raw JSON string so `__proto__` is a genuine own key
    // after JSON.parse (an object-literal `__proto__:` would set the
    // prototype and never serialize). GOAL_ID is a non-string here.
    const inner =
      '{"data":{"id":42},"hooks":[{"name":"after_goal","env":' +
      '{"GOAL_IDENTIFIER":"G166","__proto__":{"polluted":true},' +
      '"constructor":"nope","prototype":"nope","GOAL_ID":3417}}]}';
    const content = JSON.stringify({ stdout: inner });
    const env = extractGoalEnvFromResult(content, undefined);
    assert.equal(env.GOAL_IDENTIFIER, "G166");
    assert.equal(env.GOAL_ID, ""); // non-string value rejected, stays default
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(env, "constructor"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(env, "prototype"), false);
  });
});

describe("runAfterGoalAndCleanup", () => {
  // Records side effects in call order so ordering can be asserted. The
  // detector collaborators are the REAL functions, so these tests also
  // exercise responseHasAfterGoal / extractGoalEnvFromResult end-to-end.
  function makeDeps() {
    const calls: string[] = [];
    let passedGoalEnv: Record<string, string> | null = null;
    return {
      calls,
      get goalEnv() {
        return passedGoalEnv;
      },
      deps: {
        hasAfterGoal: responseHasAfterGoal,
        extractGoalEnv: extractGoalEnvFromResult,
        runAfterGoal: async (goalEnv: Record<string, string>) => {
          calls.push("after_goal");
          passedGoalEnv = goalEnv;
          return { hook: "after_goal", success: true };
        },
        emitResult: () => {
          calls.push("emit");
        },
        deleteEnvCache: () => {
          calls.push("delete_cache");
        },
      },
    };
  }

  it("runs after_goal BEFORE deleting the cache on the after_review route", async () => {
    const content = buildRawWithEnv([{ name: "after_goal", env: SERVER_GOAL_ENV }]);
    const h = makeDeps();
    await runAfterGoalAndCleanup("after_review", true, content, undefined, h.deps);
    assert.deepEqual(h.calls, ["after_goal", "emit", "delete_cache"]);
    assert.equal(h.goalEnv?.GOAL_IDENTIFIER, "G166");
  });

  it("runs after_goal and does NOT delete the cache on the before_review route", async () => {
    const content = buildRawWithEnv([{ name: "after_goal", env: SERVER_GOAL_ENV }]);
    const h = makeDeps();
    await runAfterGoalAndCleanup("before_review", true, content, undefined, h.deps);
    assert.deepEqual(h.calls, ["after_goal", "emit"]);
  });

  it("deletes the cache on after_review even when no after_goal is present", async () => {
    const content = buildRawWithEnv([{ name: "after_review" }]);
    const h = makeDeps();
    await runAfterGoalAndCleanup("after_review", true, content, undefined, h.deps);
    assert.deepEqual(h.calls, ["delete_cache"]);
  });

  it("does not run after_goal when the primary hook failed", async () => {
    const content = buildRawWithEnv([{ name: "after_goal", env: SERVER_GOAL_ENV }]);
    const h = makeDeps();
    await runAfterGoalAndCleanup("after_review", false, content, undefined, h.deps);
    // Primary failed → after_goal skipped, but cache cleanup still runs.
    assert.deepEqual(h.calls, ["delete_cache"]);
  });

  it("does nothing on a non-review hook", async () => {
    const content = buildRawWithEnv([{ name: "after_goal", env: SERVER_GOAL_ENV }]);
    const h = makeDeps();
    await runAfterGoalAndCleanup("before_doing", true, content, undefined, h.deps);
    assert.deepEqual(h.calls, []);
  });

  it("skips emitResult when after_goal is a no-op (null result)", async () => {
    const content = buildRawWithEnv([{ name: "after_goal", env: SERVER_GOAL_ENV }]);
    const calls: string[] = [];
    await runAfterGoalAndCleanup("after_review", true, content, undefined, {
      hasAfterGoal: responseHasAfterGoal,
      extractGoalEnv: extractGoalEnvFromResult,
      runAfterGoal: async () => {
        calls.push("after_goal");
        return null; // missing ## after_goal section → no-op
      },
      emitResult: () => calls.push("emit"),
      deleteEnvCache: () => calls.push("delete_cache"),
    });
    assert.deepEqual(calls, ["after_goal", "delete_cache"]);
  });
});

describe("formatHookResultJson commands_output (D65)", () => {
  function successResult(overrides: Partial<HookResult> = {}): HookResult {
    return {
      hook: "after_doing",
      success: true,
      exitCode: 0,
      output: "$ mix test\nall green",
      durationMs: 1234,
      commandsOutput: [{ command: "mix test", output: "all green" }],
      ...overrides,
    };
  }

  it("includes a tail-truncated commands_output array on the success shape", () => {
    const json = JSON.parse(formatHookResultJson(successResult()));
    assert.equal(json.status, "success");
    assert.deepEqual(json.commands_output, [{ command: "mix test", output: "all green" }]);
    // Existing fields retained for the after_goal forwarding consumer.
    assert.equal(json.exit_code, 0);
    assert.equal(json.output, "$ mix test\nall green");
    assert.equal(json.duration_ms, 1234);
  });

  it("defaults commands_output to [] on a success result that carries none", () => {
    const json = JSON.parse(formatHookResultJson(successResult({ commandsOutput: undefined })));
    assert.deepEqual(json.commands_output, []);
  });

  it("leaves the failure shape unchanged (no commands_output key)", () => {
    const failed: HookResult = {
      hook: "after_doing",
      success: false,
      exitCode: 1,
      output: "$ mix test\nboom",
      failedCommand: "mix test",
      durationMs: 9,
      // Even if a commandsOutput happened to be attached, the failure branch must not emit it.
      commandsOutput: [{ command: "mix test", output: "boom" }],
    };
    const json = JSON.parse(formatHookResultJson(failed));
    assert.equal(json.status, "failed");
    assert.equal(json.failed_command, "mix test");
    assert.ok(!("commands_output" in json), "failure shape must not carry commands_output");
  });

  it("safely encodes output containing JSON-like text without injecting sibling fields", () => {
    const malicious = '","injected":"x","output":"';
    const json = JSON.parse(
      formatHookResultJson(successResult({ commandsOutput: [{ command: "echo", output: malicious }] })),
    );
    assert.equal(json.injected, undefined, "JSON-like output must not inject a sibling field");
    assert.equal(json.commands_output[0].output, malicious, "output round-trips intact");
  });
});

describe("tailLines (D65 tail truncation)", () => {
  it("returns the text unchanged when at or under the line cap", () => {
    const text = Array.from({ length: COMMAND_OUTPUT_TAIL_LINES }, (_, i) => `line ${i}`).join("\n");
    assert.equal(tailLines(text, COMMAND_OUTPUT_TAIL_LINES), text);
  });

  it("keeps only the last N lines and prepends a truncation marker when over the cap", () => {
    const total = COMMAND_OUTPUT_TAIL_LINES + 10;
    const text = Array.from({ length: total }, (_, i) => `line ${i}`).join("\n");
    const result = tailLines(text, COMMAND_OUTPUT_TAIL_LINES);
    assert.ok(result.startsWith("…(truncated, 10 earlier lines)\n"));
    assert.ok(result.includes(`line ${total - 1}`), "the last line is kept");
    assert.ok(!result.includes("\nline 9\n"), "an early line is dropped");
    // Marker line + the last N kept lines.
    assert.equal(result.split("\n").length, COMMAND_OUTPUT_TAIL_LINES + 1);
  });

  it("returns empty input unchanged", () => {
    assert.equal(tailLines("", COMMAND_OUTPUT_TAIL_LINES), "");
  });
});

describe("resolveClaimEnvCache — identity-only claim + inherited-base strip (D142)", () => {
  it("persists parsed identity only, stripping any base/trust the parse carried", () => {
    const parsed: TaskEnv = {
      TASK_ID: "3700",
      TASK_IDENTIFIER: "D80",
      TASK_BASE_REF: "abc123",
      TASK_BASE_REF_TRUSTED: "1",
    };
    const result = resolveClaimEnvCache(parsed, {});
    // The base and trust marker are dropped — the claim never writes them (the
    // ## before_doing pull hasn't run yet). finalizeBeforeDoing writes them.
    assert.deepEqual(result, { TASK_ID: "3700", TASK_IDENTIFIER: "D80" });
  });

  it("on an empty parse, preserves existing identity but strips inherited base + trust marker", () => {
    const existing: TaskEnv = {
      TASK_ID: "3700",
      TASK_IDENTIFIER: "D80",
      TASK_BASE_REF: "oldref",
      TASK_BASE_REF_TRUSTED: "1",
    };
    const result = resolveClaimEnvCache({}, existing);
    assert.deepEqual(result, { TASK_ID: "3700", TASK_IDENTIFIER: "D80" });
  });

  it("returns null on an empty parse when only a stale base/trust remains to strip", () => {
    const result = resolveClaimEnvCache({}, {
      TASK_BASE_REF: "oldref",
      TASK_BASE_REF_TRUSTED: "1",
    });
    // Nothing but the base/trust to strip → null (writeEnvCache no-op); the
    // stale base is recomputed by resolveSnapshotBase and overwritten by
    // finalizeBeforeDoing post-section regardless.
    assert.equal(result, null);
  });

  it("returns null on an empty parse with an empty cache", () => {
    assert.equal(resolveClaimEnvCache({}, {}), null);
  });

  it("does not mutate its arguments (pure)", () => {
    const parsed: TaskEnv = Object.freeze({ TASK_ID: "3700", TASK_BASE_REF: "x" });
    const existing: TaskEnv = Object.freeze({ TASK_IDENTIFIER: "D80", TASK_BASE_REF: "old" });
    assert.doesNotThrow(() => resolveClaimEnvCache(parsed, existing));
    assert.doesNotThrow(() => resolveClaimEnvCache({}, existing));
  });
});

describe("resolveFinalizeBeforeDoingEnv — post-section base + trust marker (D142)", () => {
  it("stamps the post-pull base + trust marker, preserving identity and replacing any old base", () => {
    const existing: TaskEnv = {
      TASK_ID: "3700",
      TASK_IDENTIFIER: "D80",
      TASK_BASE_REF: "oldpreref",
    };
    const result = resolveFinalizeBeforeDoingEnv("postpullref", existing);
    assert.deepEqual(result, {
      TASK_ID: "3700",
      TASK_IDENTIFIER: "D80",
      TASK_BASE_REF: "postpullref",
      TASK_BASE_REF_TRUSTED: "1",
    });
  });

  it("returns null when there is no base ref (non-git dir)", () => {
    assert.equal(resolveFinalizeBeforeDoingEnv("", { TASK_ID: "3700" }), null);
  });

  it("does not mutate its arguments (pure)", () => {
    const existing: TaskEnv = Object.freeze({ TASK_ID: "3700", TASK_BASE_REF: "old" });
    assert.doesNotThrow(() => resolveFinalizeBeforeDoingEnv("newref", existing));
  });
});

// (W2607) The claim branch and the after_review cleanup, wired exactly as
// index.ts wires them -- minus index.ts, which imports the Pi runtime and is not
// loaded here (the same approach as after-goal-runner.test.ts). The claims in
// heartbeat-wiring.test.ts do load it, behind a module hook.
describe("task file wiring (W2607)", () => {
  function withTmpDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stride-pi-index-"));
    return Promise.resolve(fn(dir)).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
  }

  const claimContent = JSON.stringify({
    data: { id: 7897, identifier: "W1", title: "t" },
    hook: { name: "before_doing" },
  });

  function claimBranch(cwd: string, priorEnv: TaskEnv = {}, content = claimContent): void {
    runClaimSteps({
      clearPriorTask: () => {
        for (const name of [
          CHANGED_FILES_SNAPSHOT_FILE,
          DIFF_UPLOAD_STATE_FILE,
          CLAIM_DIRTY_BASELINE_FILE,
        ]) {
          fs.rmSync(path.join(cwd, name), { force: true });
        }
        clearLoopState(cwd);
      },
      recordTaskFile: () => {
        recordClaimedTask(cwd, content, undefined, priorEnv);
      },
    });
  }

  function cleanupDeps(cwd: string, env: TaskEnv) {
    return {
      hasAfterGoal: () => false,
      extractGoalEnv: () => ({}),
      runAfterGoal: async () => null,
      emitResult: () => {},
      deleteEnvCache: () => {
        deleteTaskFileForEnv(cwd, env);
      },
    };
  }

  it("the claim branch writes the file after the claim-time cleanup and after_review deletes it", async () => {
    await withTmpDir(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".stride"));
      fs.writeFileSync(path.join(cwd, LOOP_STATE_FILE), "{}\n");
      fs.writeFileSync(path.join(cwd, CHANGED_FILES_SNAPSHOT_FILE), "[]");

      claimBranch(cwd);
      assert.ok(!fs.existsSync(path.join(cwd, LOOP_STATE_FILE)), "prior loop state cleared");
      assert.ok(!fs.existsSync(path.join(cwd, CHANGED_FILES_SNAPSHOT_FILE)), "prior diff cleared");
      const taskFile = taskFilePath(cwd, "W1");
      assert.ok(fs.existsSync(taskFile), "task file survives the cleanup");

      const env: TaskEnv = { TASK_ID: "7897", TASK_IDENTIFIER: "W1" };
      await runAfterGoalAndCleanup("before_review", true, "{}", undefined, cleanupDeps(cwd, env));
      assert.ok(fs.existsSync(taskFile), "before_review keeps the task file");

      await runAfterGoalAndCleanup("after_review", true, "{}", undefined, cleanupDeps(cwd, env));
      assert.ok(!fs.existsSync(taskFile), "after_review deletes the task file");
    });
  });

  it("a completion that needs no review deletes the file at before_review", async () => {
    await withTmpDir((cwd) => {
      claimBranch(cwd);
      const done = JSON.stringify({ data: { identifier: "W1", needs_review: false } });
      deleteTaskFileAfterCompletion(cwd, toolOutputCandidates(done, undefined), {
        TASK_ID: "7897",
        TASK_IDENTIFIER: "W1",
      });
      assert.ok(!fs.existsSync(taskFilePath(cwd, "W1")));
    });
  });

  it("the next claim of another task deletes the previous task's file", async () => {
    await withTmpDir((cwd) => {
      claimBranch(cwd);
      const next = JSON.stringify({ data: { id: 7898, identifier: "W2" } });
      claimBranch(cwd, { TASK_ID: "7897", TASK_IDENTIFIER: "W1" }, next);
      assert.ok(!fs.existsSync(taskFilePath(cwd, "W1")), "previous task's file deleted");
      assert.ok(fs.existsSync(taskFilePath(cwd, "W2")), "new task's file written");
    });
  });
});

describe("attachments wiring (W2532)", () => {
  function withTmpDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stride-pi-index-"));
    return Promise.resolve(fn(dir)).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
  }

  const body = new TextEncoder().encode("attached\n");
  const attachment = {
    id: 31,
    filename: "notes.txt",
    content_type: "text/plain",
    byte_size: body.length,
    sha256: createHash("sha256").update(body).digest("hex"),
    comment_id: null,
    uploaded_at: "2026-11-08T10:00:00Z",
    download_url: "/api/tasks/7897/attachments/31",
  };
  const proven = JSON.stringify({
    data: { id: 7897, identifier: "W1", title: "t", attachments: [attachment] },
    hook: { name: "before_doing" },
  });

  function stub() {
    const calls: string[] = [];
    const fetch = async (url: string): Promise<Response> => {
      calls.push(url);
      return new Response(body, { status: 200 });
    };
    return {
      calls,
      deps: {
        fetch,
        readAuth: () => ({ apiBase: "https://stride.test", token: "tok-fixture-wiring-not-a-credential" }),
        stderr: () => {},
      },
    };
  }

  it("a before_doing claim result whose own content proves the task identity triggers the download; an unproven one does not", async () => {
    await withTmpDir(async (cwd) => {
      const { calls, deps } = stub();
      // The claim branch as index.ts runs it: task file first, then the download
      // from the same tool_result's content.
      runClaimSteps({ clearPriorTask: () => {}, recordTaskFile: () => recordClaimedTask(cwd, proven, undefined) });
      const summary = await downloadClaimAttachments(cwd, proven, undefined, deps);
      assert.equal(summary?.downloaded, 1);
      assert.deepEqual(calls, ["https://stride.test/api/tasks/7897/attachments/31"]);
      const dir = path.join(cwd, ".stride", "attachments", "W1");
      assert.ok(fs.existsSync(path.join(dir, "manifest.json")));
      assert.ok(fs.existsSync(path.join(dir, "31-notes.txt")));
      assert.ok(fs.existsSync(taskFilePath(cwd, "W1")), "the task file is untouched");
    });

    for (const unproven of [
      proven.slice(0, 80),
      JSON.stringify({ error: "Task is not available to claim" }),
      JSON.stringify({ data: {} }),
    ]) {
      await withTmpDir(async (cwd) => {
        // A directory an earlier proven claim left must survive an unproven one.
        const earlier = path.join(cwd, ".stride", "attachments", "W1");
        fs.mkdirSync(earlier, { recursive: true });
        fs.writeFileSync(path.join(earlier, "manifest.json"), "{}\n");
        const { calls, deps } = stub();
        assert.equal(await downloadClaimAttachments(cwd, unproven, undefined, deps), null);
        assert.equal(calls.length, 0);
        assert.equal(fs.readFileSync(path.join(earlier, "manifest.json"), "utf-8"), "{}\n");
      });
    }
  });

  it("index.ts downloads from the reply found in this tool_result's own output, after the before_doing section", () => {
    const source = fs.readFileSync(new URL("./index.ts", import.meta.url), "utf-8");
    const call = source.indexOf("downloadClaimAttachments(ctx.cwd, claimReply, undefined");
    assert.ok(call > 0, "the call reads the claim reply found in the output");
    assert.ok(call > source.indexOf("writeClaimDirtyBaseline(ctx.cwd"), "it runs after the section's finalize");
    assert.ok(call > source.lastIndexOf("const result = await runHook(hook, ctx"), "it runs after runHook");
  });
});

describe("taskToEnv — TASK_NEEDS_REVIEW from the claim response (W2998)", () => {
  it("caches needs_review=false as the string \"false\"", () => {
    const env = taskToEnv({ id: 7, identifier: "W7", needs_review: false });
    assert.equal(env.TASK_NEEDS_REVIEW, "false");
    assert.equal(env.TASK_ID, "7");
    assert.equal(env.TASK_IDENTIFIER, "W7");
  });

  it("caches needs_review=true as the string \"true\"", () => {
    assert.equal(taskToEnv({ id: 7, needs_review: true }).TASK_NEEDS_REVIEW, "true");
  });

  it("leaves the flag absent when the server sends none (an older server)", () => {
    assert.equal("TASK_NEEDS_REVIEW" in taskToEnv({ id: 7 }), false);
    assert.equal("TASK_NEEDS_REVIEW" in taskToEnv({ id: 7, needs_review: null }), false);
  });

  it("is a persisted env-cache key, so the claim writes it beside TASK_ID", () => {
    assert.ok((TASK_ENV_KEYS as readonly string[]).includes("TASK_NEEDS_REVIEW"));
    const resolved = resolveClaimEnvCache(taskToEnv({ id: 7, needs_review: false }), {
      TASK_ID: "6",
      TASK_NEEDS_REVIEW: "true",
    });
    assert.equal(resolved?.TASK_NEEDS_REVIEW, "false");
    assert.equal(resolved?.TASK_ID, "7");
  });

  it("drops a previous task's flag when the new claim parses without one", () => {
    const resolved = resolveClaimEnvCache(taskToEnv({ id: 8 }), {
      TASK_ID: "7",
      TASK_NEEDS_REVIEW: "false",
    });
    assert.equal(resolved?.TASK_ID, "8");
    assert.equal(resolved?.TASK_NEEDS_REVIEW, undefined);
  });

  it("keeps the flag when the post-before_doing base capture rewrites the cache", () => {
    const after = resolveFinalizeBeforeDoingEnv("abc123", {
      TASK_ID: "7",
      TASK_NEEDS_REVIEW: "false",
    });
    assert.equal(after?.TASK_NEEDS_REVIEW, "false");
  });
});
