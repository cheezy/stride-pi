// (W3286) The hook outcomes. index.ts imports the Pi runtime, so the sections
// run through the same Pi-free entry points it calls (runWithOutcome around
// runHookCommands, then postStepComplete), with real bash commands and an
// injected fetch standing in for the server. Nothing here reaches a network.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { takeStopNotice, type HeartbeatDeps } from "./heartbeat.ts";
import { runHookCommands } from "./hook-runner.ts";
import type { HookResult } from "./hook-result.ts";
import {
  hookOutcomeEvent,
  nextHookAttempt,
  reviewOutcomeRequest,
  runWithOutcome,
  type HookOutcomeRequest,
} from "./hook-outcome.ts";
import { cutAtWord } from "./step-events.ts";
import { newStepBudget, postStepClaim, postStepComplete, type StepBudget } from "./step-events.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const STRIDE_HOOK = join(HERE, "..", "..", "..", "stride", "hooks", "stride-hook.sh");
const COMPLETE_CMD = 'curl -X PATCH "$STRIDE_API_URL/api/tasks/$TASK_ID/complete" -d @payload.json';
const CLIENT = '"client":{"plugin":"stride-pi","version":"1.31.0"}';

let dir = "";
let bodies: string[] = [];
let status = 200;
let errorCode = "";
let delayMs = 0;
let hang = false;

async function fakeFetch(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
  bodies.push(String(init?.body ?? ""));
  if (hang || delayMs) {
    await new Promise<void>((resolve, reject) => {
      const t = hang ? undefined : setTimeout(resolve, delayMs);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      });
    });
  }
  return new Response(errorCode ? `{"error":"${errorCode}"}` : '{"directive":null}', { status });
}

function deps(env: Record<string, string> = {}): HeartbeatDeps {
  return {
    root: dir,
    env,
    now: Date.now,
    fetch: fakeFetch as typeof globalThis.fetch,
    pluginVersion: "1.31.0",
  };
}

const state = (name: string) => join(dir, ".stride", name);

function writeCache(claimId: string | null = "777"): void {
  writeFileSync(
    join(dir, ".stride-env-cache"),
    `TASK_ID='42'\nTASK_IDENTIFIER='W42'\n${claimId === null ? "" : `TASK_CLAIM_ID='${claimId}'\n`}`,
  );
}

const request = (extra: Partial<HookOutcomeRequest> = {}): HookOutcomeRequest => ({
  hook: "after_doing",
  want: "cache",
  budget: newStepBudget(),
  ...extra,
});

/** One section run between its outcome posts, as index.ts's runHook does it. */
function run(
  commands: string[],
  req: HookOutcomeRequest | undefined = request(),
  timeoutMs = 20_000,
  d: HeartbeatDeps = deps(),
): Promise<HookResult> {
  return runWithOutcome(d, req, () =>
    runHookCommands("after_doing", commands, dir, process.env, undefined, timeoutMs),
  );
}

/** The events of every post, in order. */
function events(): Array<Record<string, unknown>> {
  return bodies.flatMap((b) => (JSON.parse(b) as { events: Array<Record<string, unknown>> }).events);
}
const states = () => events().map((e) => `${e.step}:${e.state}`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stride-pi-outcome-"));
  mkdirSync(join(dir, ".stride"));
  writeFileSync(join(dir, ".stride.md"), "## after_doing\n\n## before_review\n");
  writeFileSync(
    join(dir, ".stride_auth.md"),
    "- **API URL:** `https://stride.example.com`\n- **API Token:** `stride_test_tok`\n",
  );
  writeCache();
  bodies = [];
  status = 200;
  errorCode = "";
  delayMs = 0;
  hang = false;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("hook outcome posts", () => {
  it("after_doing posts started, then finished or failed with failed_command and no output", async () => {
    const ok = await run(["true"]);
    assert.equal(ok.success, true);
    assert.deepEqual(states(), ["after_doing:started", "after_doing:finished"]);
    assert.equal(
      bodies[0],
      `{"claim_id":777,"events":[{"step":"after_doing","state":"started","attempt":1}],${CLIENT}}`,
    );
    assert.equal(typeof events()[1].duration_ms, "number");

    bodies = [];
    const command = "printf 'sentinel_%s\\n' output; exit 3";
    const bad = await run([command]);
    assert.equal(bad.exitCode, 3);
    assert.match(bad.output, /sentinel_output/);
    assert.deepEqual(states(), ["after_doing:started", "after_doing:failed"]);
    assert.equal(events()[1].attempt, 2);
    assert.equal(events()[1].failed_command, command);
    assert.equal(events()[1].reason_code, undefined);
    assert.doesNotMatch(bodies.join(""), /sentinel_output/);
  });

  it("a timed-out command posts failed with reason_code timed_out", async () => {
    const result = await run(["sleep 5"], request(), 200);
    assert.equal(result.timedOut, true);
    assert.equal(events()[1].reason_code, "timed_out");
    assert.equal(events()[1].failed_command, "sleep 5");

    bodies = [];
    const spent = await run(["true"], request(), 0);
    assert.equal(spent.timedOut, true);
    assert.equal(events()[1].reason_code, "timed_out");

    bodies = [];
    const own = await run(["exit 124"]);
    assert.equal(own.timedOut, undefined);
    assert.equal(events()[1].reason_code, undefined);
  });

  it("a retried hook posts the next attempt", async () => {
    await run(["false"]);
    await run(["true"]);
    assert.deepEqual(events().map((e) => e.attempt), [1, 1, 2, 2]);
    assert.ok(existsSync(state(".hook-attempt.42.777.after_doing.2")));
  });

  it("two outcome posts at once keep their attempts apart", async () => {
    await Promise.all([run(["true"]), run(["false"])]);
    const started = events().filter((e) => e.state === "started").map((e) => e.attempt);
    assert.deepEqual(started.sort(), [1, 2]);
    for (const n of [1, 2]) {
      assert.equal(events().filter((e) => e.attempt === n).length, 2);
    }
  });

  it("skips a dangling link, and a claim removes other pairs' attempt files", () => {
    symlinkSync(join(dir, "nowhere"), state(".hook-attempt.42.777.after_doing.1"));
    assert.equal(nextHookAttempt(dir, "42", "777", "after_doing"), 2);
    assert.equal(existsSync(join(dir, "nowhere")), false);
    writeFileSync(state(".hook-attempt.41.700.after_doing.1"), "");
    void postStepClaim(deps(), "42", "777");
    const left = readdirSync(join(dir, ".stride")).filter((n) => n.startsWith(".hook-attempt."));
    assert.deepEqual(left.sort(), [
      ".hook-attempt.42.777.after_doing.1",
      ".hook-attempt.42.777.after_doing.2",
    ]);
  });

  it("a hanging server never slows a hook beyond 2 seconds", async () => {
    hang = true;
    const budget = newStepBudget();
    const started = performance.now();
    const result = await run(["true"], request({ budget }));
    await postStepComplete(deps(), COMPLETE_CMD, dir, budget);
    const took = performance.now() - started;
    assert.equal(result.success, true);
    assert.ok(took < 2_600, `took ${took} ms`);
    // The unanswered post drops the rest of the run's posts.
    assert.deepEqual(states(), ["after_doing:started"]);
  });

  it("a slow but answering server is charged to the one shared budget", async () => {
    delayMs = 1_200;
    const budget = newStepBudget();
    const result = await run(["true"], request({ budget }));
    await postStepComplete(deps(), COMPLETE_CMD, dir, budget);
    assert.equal(result.success, true);
    assert.deepEqual(states(), ["after_doing:started"]);
  });

  it("a passing run posts complete started after its outcome", async () => {
    const budget = newStepBudget();
    await run(["true"], request({ budget }));
    await postStepComplete(deps(), COMPLETE_CMD, dir, budget);
    assert.deepEqual(states(), ["after_doing:started", "after_doing:finished", "complete:started"]);
  });

  it("a 404 or 500 leaves the hook's result unchanged", async () => {
    for (const code of [404, 500]) {
      status = code;
      const result = await run(["exit 7"]);
      assert.equal(result.exitCode, 7);
      assert.equal(result.failedCommand, "exit 7");
    }
  });

  it("STRIDE_LIVE_REPORTING=0 sends nothing", async () => {
    const result = await run(["true"], request(), 20_000, deps({ STRIDE_LIVE_REPORTING: "0" }));
    assert.equal(result.success, true);
    assert.equal(bodies.length, 0);
    assert.deepEqual(readdirSync(join(dir, ".stride")), []);
  });

  it("sends nothing with no claim id, another task, or a symlinked .stride/", async () => {
    await run(["true"], request({ want: "43" }));
    writeCache(null);
    await run(["true"]);
    writeCache();
    rmSync(join(dir, ".stride"), { recursive: true });
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), join(dir, ".stride"));
    await run(["true"]);
    assert.equal(bodies.length, 0);
    assert.deepEqual(readdirSync(join(dir, "elsewhere")), []);
  });

  it("a 409 on any post gives the stop message once", async () => {
    status = 409;
    errorCode = "claim_released";
    const budget = newStepBudget();
    const result = await run(["true"], request({ budget }));
    await postStepComplete(deps(), COMPLETE_CMD, dir, budget);
    await run(["true"]);
    assert.equal(result.success, true);
    assert.equal(bodies.length, 1, "the pair is stopped after the first 409");
    assert.ok(takeStopNotice(dir));
    assert.equal(takeStopNotice(dir), null);
  });

  it("before_review passes the completed gate, and its 409 leaves no notice", async () => {
    writeFileSync(state(".heartbeat-completed"), "42:777\n");
    const review = () => reviewOutcomeRequest({ id: 42, needs_review: true });
    await run(["true"], review());
    assert.deepEqual(states(), ["before_review:started", "before_review:finished"]);

    bodies = [];
    status = 409;
    errorCode = "claim_released";
    await run(["true"], review());
    assert.equal(bodies.length, 1);
    assert.equal(takeStopNotice(dir), null);
    assert.equal(readFileSync(state(".heartbeat-stopped"), "utf8"), "42:777\n");

    bodies = [];
    await run(["true"], review());
    assert.equal(bodies.length, 0, "a stopped pair is still honoured");
  });

  it("only a task held for review reports before_review", () => {
    assert.equal(reviewOutcomeRequest({ id: 42, needs_review: false }), undefined);
    assert.equal(reviewOutcomeRequest({ id: "W42", needs_review: true }), undefined);
    assert.equal(reviewOutcomeRequest(null), undefined);
    assert.equal(reviewOutcomeRequest({ id: 42, needs_review: true })?.want, "42");
  });
});

describe("requests match the stride reference bytes", () => {
  const long = `echo ${"a".repeat(190)} secret_token_straddling_the_cut`;
  const commands = [
    "",
    "mix test",
    'echo "q" \\ \t end',
    long,
    `${"x".repeat(200)} tail`,
    "y".repeat(201),
    `${"😀 ".repeat(150)}`,
  ];

  it("cuts failed_command to at most 200 code points at a word boundary", () => {
    for (const command of commands) assert.ok(Array.from(cutAtWord(command, 200)).length <= 200);
    assert.equal(cutAtWord(long, 200), `echo ${"a".repeat(190)}`);
    assert.equal(cutAtWord(`${"x".repeat(200)} tail`, 200), "x".repeat(200));
    assert.equal(cutAtWord("y".repeat(201), 200), "");
  });

  it("builds every event as stride_hook_outcome_event does", (t) => {
    if (!existsSync(STRIDE_HOOK) || spawnSync("jq", ["--version"]).status !== 0) {
      t.skip("needs the stride checkout and jq");
      return;
    }
    const oracle = (...args: string[]): string =>
      spawnSync("bash", ["-c", `. "$0" </dev/null 2>/dev/null; "$@"`, STRIDE_HOOK, "stride_hook_outcome_event", ...args], {
        encoding: "utf8",
      }).stdout;
    assert.equal(hookOutcomeEvent("after_doing", "started", 1), oracle("after_doing", "started", "1"));
    assert.equal(
      hookOutcomeEvent("before_review", "finished", 2, 1234),
      oracle("before_review", "finished", "2", "1234"),
    );
    for (const command of commands) {
      for (const timedOut of [true, false]) {
        assert.equal(
          hookOutcomeEvent("after_doing", "failed", 3, 9, { timedOut, command }),
          oracle("after_doing", "failed", "3", "9", String(timedOut), command),
          command.slice(0, 40),
        );
      }
    }
  });
});

describe("index.ts wiring", () => {
  const source = readFileSync(join(HERE, "index.ts"), "utf8");

  it("runs the section inside runWithOutcome, after the empty-section return", () => {
    const fn = source.slice(source.indexOf("async function runHook("));
    const empty = fn.indexOf("if (commands.length === 0) return null;");
    const wrapped = fn.indexOf("return runWithOutcome(heartbeatDeps(ctx.cwd), outcome,");
    assert.ok(empty > 0 && wrapped > empty);
  });

  it("passes after_doing and before_review their requests, and no other section", () => {
    assert.ok(source.includes('{ hook: "after_doing", want, budget }'));
    assert.ok(source.includes("reviewOutcome = reviewOutcomeRequest(proven);"));
    assert.ok(source.includes("await runHook(hook, ctx, undefined, reviewOutcome);"));
    assert.ok(source.includes('runHook("after_goal", ctx, goalEnv)'));
  });
});
