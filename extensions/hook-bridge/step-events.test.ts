// (W3335) The step events — the port of stride 1.97.0 (W3273, W3274), sections
// 21 to 26 of stride/docs/porting-live-reporting.md, after stride-opencode's
// src/step-events.test.ts (W3334). index.ts imports the Pi runtime, so — as in
// heartbeat-wiring.test.ts — the claim, completion and dispatch paths are
// driven through the same Pi-free entry points index.ts calls, with an
// injected fetch, clock and environment. Nothing here reaches a network.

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

import { buildBody, type HeartbeatDeps } from "./heartbeat.ts";
import {
  DISPATCH_TOOL,
  MAX_SKIPPED,
  agentStepEvent,
  agentStepName,
  agentStepPost,
  agentStepPre,
  clampDuration,
  completeTarget,
  completionPayloadFile,
  cutCodePoints,
  jqString,
  postStepClaim,
  postStepComplete,
  readDispatchAgent,
  readPayload,
  readToolCallId,
  skippedEvents,
  takeStamp,
} from "./step-events.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const STRIDE_HOOK = join(HERE, "..", "..", "..", "stride", "hooks", "stride-hook.sh");
const TOKEN = "stride_test_tok";
const NOW_MS = 1_800_000_000_000;
const COMPLETE_CMD =
  'curl -X PATCH "$STRIDE_API_URL/api/tasks/$TASK_ID/complete" -d @payload.json | tee .stride/.last-api-response.json';
const ACTIVITY_URL = "https://stride.example.com/api/tasks/42/activity";
const CLIENT = '"client":{"plugin":"stride-pi","version":"1.30.0"}';
const SECRET_PROMPT = "Authorization: Bearer leaked_secret_in_prompt";

type Post = { url: string; body: string; ua: string; auth: string };

let dir = "";
let posts: Post[] = [];
let status = 200;
let errorCode = "";
let hold: Promise<void> | null = null;
let clock = NOW_MS;

async function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  posts.push({
    url: String(url),
    body: String(init?.body ?? ""),
    ua: headers["User-Agent"] ?? "",
    auth: headers.Authorization ?? "",
  });
  if (hold) {
    // A hanging server: answers only when released, or never; the abort
    // signal still ends the request, as a real fetch does.
    await Promise.race([
      hold,
      new Promise<void>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
    ]);
  }
  const body = errorCode ? `{"error":"${errorCode}"}` : '{"accepted":1,"directive":null}';
  return new Response(body, { status });
}

function deps(env: Record<string, string> = {}, timeoutMs?: number): HeartbeatDeps {
  return {
    root: dir,
    env,
    now: () => clock,
    fetch: fakeFetch as typeof globalThis.fetch,
    timeoutMs,
    pluginVersion: "1.30.0",
  };
}

function writeStrideMd(extra = ""): void {
  writeFileSync(join(dir, ".stride.md"), `${extra}## before_doing\n\n## after_doing\n\n## before_review\n`);
}

/** Let fire-and-forget posts settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5));
}

/** The step-event posts only. */
function steps(): Post[] {
  return posts.filter((p) => p.url.endsWith("/activity") && !p.body.includes('"step":"heartbeat"'));
}

/**
 * index.ts's claim path: the claim's own response proved task 42 and claim
 * `claimId`, writeEnvCache wrote the shell-quoted cache, then postStepClaim
 * runs unawaited. With no claim id (an older server) nothing is called.
 */
async function claim(d: HeartbeatDeps = deps(), claimId: string | null = "777"): Promise<void> {
  writeFileSync(
    join(dir, ".stride-env-cache"),
    `TASK_ID='42'\nTASK_IDENTIFIER='W42'\n${claimId === null ? "" : `TASK_CLAIM_ID='${claimId}'\n`}`,
  );
  if (claimId !== null) postStepClaim(d, "42", claimId)?.then(undefined, () => {});
  await settle();
}

/** index.ts's completion path once ## after_doing has passed. */
async function complete(d: HeartbeatDeps = deps(), command = COMPLETE_CMD): Promise<void> {
  await postStepComplete(d, command, dir);
}

function writePayload(workflowSteps: unknown[], name = "payload.json"): void {
  writeFileSync(join(dir, name), JSON.stringify({ completion_summary: "s", workflow_steps: workflowSteps }));
}

/** index.ts's source: it imports the Pi runtime, so its wiring is checked as text. */
function indexSource(): string {
  return readFileSync(join(HERE, "index.ts"), "utf8");
}

/** A dispatch_agent tool_call then tool_result, as Pi passes them. */
async function dispatch(
  d: HeartbeatDeps,
  agent: string | undefined,
  toolCallId: string | undefined = "call_1",
  advanceMs = 1_500,
  isError = false,
): Promise<void> {
  const input: Record<string, unknown> = { prompt: SECRET_PROMPT };
  if (agent !== undefined) input.agent = agent;
  const event: Record<string, unknown> = { toolName: DISPATCH_TOOL, input };
  if (toolCallId !== undefined) event.toolCallId = toolCallId;
  agentStepPre(d, event)?.then(undefined, () => {});
  await settle();
  clock += advanceMs;
  agentStepPost(d, { ...event, content: [{ type: "text", text: SECRET_PROMPT }], isError })?.then(
    undefined,
    () => {},
  );
  await settle();
}

/** Forget every claim: the state directory and the env cache. */
function reset(): void {
  rmSync(join(dir, ".stride"), { recursive: true, force: true });
  rmSync(join(dir, ".stride-env-cache"), { force: true });
}

function strideFiles(): string[] {
  try {
    return readdirSync(join(dir, ".stride"));
  } catch {
    return [];
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stride-pi-steps-"));
  writeStrideMd();
  writeFileSync(
    join(dir, ".stride_auth.md"),
    `- **API URL:** \`https://stride.example.com\`\n- **API Token:** \`${TOKEN}\`\n`,
  );
  posts = [];
  status = 200;
  errorCode = "";
  hold = null;
  clock = NOW_MS;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("step-events units", () => {
  it("maps exactly the explorer, planner and reviewer agents", () => {
    assert.equal(agentStepName("stride-task-explorer"), "explorer");
    assert.equal(agentStepName("stride:task-explorer"), "explorer");
    assert.equal(agentStepName("Plan"), "planner");
    assert.equal(agentStepName("stride-task-reviewer"), "reviewer");
    assert.equal(agentStepName("stride:task-reviewer"), "reviewer");
    for (const other of [
      "stride-task-decomposer",
      "stride-hook-diagnostician",
      "stride-task-enricher",
      "plan",
      "Stride-Task-Explorer",
      "task-explorer",
      "",
    ]) {
      assert.equal(agentStepName(other), null, other);
    }
  });

  it("reads only agent and toolCallId, each in its charset", () => {
    assert.equal(readDispatchAgent({ agent: "stride-task-explorer" }), "stride-task-explorer");
    assert.equal(readDispatchAgent({ agent: "bad agent" }), "");
    assert.equal(readDispatchAgent({ agent: "x".repeat(65) }), "");
    assert.equal(readDispatchAgent({ agent: 7 }), "");
    assert.equal(readDispatchAgent(null), "");
    assert.equal(readDispatchAgent([]), "");
    assert.equal(readToolCallId({ toolCallId: "call_AB-9" }), "call_AB-9");
    assert.equal(readToolCallId({ toolCallId: "call.1" }), "");
    assert.equal(readToolCallId({ toolCallId: "toolu_1|fc_2" }), "");
    assert.equal(readToolCallId({ toolCallId: "a/b" }), "");
    assert.equal(readToolCallId({}), "");
  });

  it("names the completion's task only from $TASK_ID or a literal numeric id", () => {
    assert.equal(completeTarget(COMPLETE_CMD), "cache");
    assert.equal(completeTarget("curl -X PATCH https://h/api/tasks/${TASK_ID}/complete"), "cache");
    assert.equal(completeTarget('curl -X PATCH "https://h/api/tasks/"$TASK_ID"/complete"'), "cache");
    assert.equal(completeTarget("curl -X PATCH https://h/api/tasks/42/complete?response_view=slim"), "42");
    assert.equal(completeTarget("curl -X PATCH https://h/api/tasks/W42/complete"), null);
    assert.equal(completeTarget("curl -X PATCH https://h/api/tasks/$OTHER/complete"), null);
    assert.equal(completeTarget("curl -X PATCH https://h/api/tasks/42/mark_reviewed"), null);
  });

  it("finds the payload file as stride_completion_payload_file does", () => {
    const url = "https://h/api/tasks/42/complete";
    const cases: [string, string | null][] = [
      [`curl -X PATCH ${url} -d @payload.json`, join(dir, "payload.json")],
      [`curl -X PATCH ${url} --data-binary @/abs/p.json`, "/abs/p.json"],
      [`curl -X PATCH ${url} --data=@p.json`, join(dir, "p.json")],
      [`curl -X PATCH ${url} --json @p.json`, join(dir, "p.json")],
      [`curl -X PATCH ${url} -d@p.json`, join(dir, "p.json")],
      [`curl -sSd @p.json -X PATCH ${url}`, join(dir, "p.json")],
      [`curl -sd@p.json -X PATCH ${url}`, join(dir, "p.json")],
      [`curl -X PATCH ${url} -d "@p.json"`, join(dir, "p.json")],
      [`curl -X PATCH \\\n  ${url} \\\n  -d @p.json`, join(dir, "p.json")],
      [`curl -X PATCH ${url} -d @-`, null],
      [`curl -X PATCH ${url} -d @`, null],
      [`curl -X PATCH ${url} -d '{"workflow_steps":[]}'`, null],
      [`curl -X PATCH https://h/api/tasks/42/claim -d @p.json`, null],
    ];
    for (const [cmd, want] of cases) assert.equal(completionPayloadFile(cmd, dir), want, cmd);
  });

  it("reads a payload only from a plain file of at most 1 MiB", () => {
    writePayload([{ name: "planner", dispatched: false }]);
    assert.deepEqual((readPayload(join(dir, "payload.json")) as { workflow_steps: unknown[] }).workflow_steps, [
      { name: "planner", dispatched: false },
    ]);
    symlinkSync(join(dir, "payload.json"), join(dir, "link.json"));
    assert.equal(readPayload(join(dir, "link.json")), null);
    // Valid JSON one byte past the cap, so only the size check refuses it.
    const pad = 1_048_577 - '{"workflow_steps":[],"pad":""}'.length;
    writeFileSync(join(dir, "big.json"), `{"workflow_steps":[],"pad":"${"x".repeat(pad)}"}`);
    assert.equal(readPayload(join(dir, "big.json")), null);
    writeFileSync(join(dir, "bad.json"), "{");
    assert.equal(readPayload(join(dir, "bad.json")), null);
    assert.equal(readPayload(null), null);
  });

  it("builds agent events in the fixed key order and clamps durations", () => {
    assert.equal(agentStepEvent("planner", "started"), '{"step":"planner","state":"started"}');
    assert.equal(
      agentStepEvent("planner", "finished", 12),
      '{"step":"planner","state":"finished","duration_ms":12}',
    );
    assert.equal(clampDuration(-5), 0);
    assert.equal(clampDuration(3_000_000_000), 2_147_483_647);
    assert.equal(clampDuration(2_147_483_647), 2_147_483_647);
    assert.equal(clampDuration(2_147_483_648), 2_147_483_647);
    assert.equal(clampDuration(Number.NaN), 0);
  });

  it("escapes as jq does and cuts by code point", () => {
    assert.equal(
      jqString('q"b\\n\nt\tc\u0001d\u007f/\u2028\u00e9'),
      '"q\\"b\\\\n\\nt\\tc\\u0001d\\u007f/\u2028\u00e9"',
    );
    assert.equal(jqString("a\uD800b"), '"a\uFFFDb"');
    assert.equal(cutCodePoints("\u00e9\u{1F600}".repeat(125), 200), "\u00e9\u{1F600}".repeat(100));
    assert.equal(cutCodePoints("abc", 200), "abc");
  });

  it("takes a stamp once, and refuses a symlinked or malformed one", () => {
    mkdirSync(join(dir, ".stride"), { recursive: true });
    const p = join(dir, ".stride", ".agent-step.42.777.explorer.k");
    writeFileSync(p, "1799999999000\n");
    assert.equal(takeStamp(p), 1_799_999_999_000);
    assert.equal(takeStamp(p), null);
    writeFileSync(p, "12a\n");
    assert.equal(takeStamp(p), null);
    writeFileSync(p, "1".repeat(16));
    assert.equal(takeStamp(p), null);
    writeFileSync(join(dir, "real"), "1799999999000\n");
    symlinkSync(join(dir, "real"), p);
    assert.equal(takeStamp(p), null);
    assert.equal(existsSync(join(dir, "real")), true);
  });

  it("keeps the heartbeat's own body unchanged when no events are given", () => {
    assert.equal(
      buildBody("777", "Claude", "1.30.0"),
      `{"claim_id":777,"agent_name":"Claude","events":[{"step":"heartbeat"}],${CLIENT}}`,
    );
  });
});

describe("step events through the wiring", () => {
  it("stride-pi: a successful claim posts claim finished once, in the background", async () => {
    // Markers and stamps of another pair are removed by the claim.
    mkdirSync(join(dir, ".stride"), { recursive: true });
    writeFileSync(join(dir, ".stride", ".step-sent.41.700.claim"), "");
    writeFileSync(join(dir, ".stride", ".agent-step.41.700.explorer._"), "1");
    let release: () => void = () => {};
    hold = new Promise<void>((r) => (release = r));
    const started = Date.now();
    await claim();
    assert.ok(Date.now() - started < 1_000);
    assert.equal(steps().length, 1);
    assert.equal(steps()[0].url, ACTIVITY_URL);
    assert.equal(steps()[0].body, `{"claim_id":777,"events":[{"step":"claim","state":"finished"}],${CLIENT}}`);
    assert.equal(steps()[0].ua, "curl/8.0 (stride-heartbeat)");
    assert.equal(steps()[0].auth, `Bearer ${TOKEN}`);
    release();
    hold = null;
    await settle();
    assert.ok(strideFiles().includes(".step-sent.42.777.claim"));
    assert.ok(!strideFiles().includes(".step-sent.41.700.claim"));
    assert.ok(!strideFiles().includes(".agent-step.41.700.explorer._"));
    // The same claim again sends nothing more.
    await claim();
    assert.equal(steps().length, 1);
    // A claim with no claim_id (an older server) sends nothing.
    posts = [];
    reset();
    await claim(deps(), null);
    assert.equal(steps().length, 0);
    // A claim whose ids the cache does not name sends nothing.
    reset();
    await claim(deps(), "777");
    posts = [];
    rmSync(join(dir, ".stride", ".step-sent.42.777.claim"));
    postStepClaim(deps(), "42", "778");
    postStepClaim(deps(), "W42", "777");
    await settle();
    assert.equal(steps().length, 0);
  });

  it("stride-pi: a completion posts complete started and one skipped event per undispatched explorer, planner, implementation or reviewer step, before the completion request", async () => {
    await claim();
    posts = [];
    writePayload([
      { name: "explorer", dispatched: false, reason_code: "ran_inline", reason: "r" },
      { name: "planner", dispatched: false, reason: "no code given" },
      { name: "implementation", dispatched: true, duration_ms: 5 },
      { name: "reviewer", dispatched: false, reason_code: "made_up", reason: "x" },
      { name: "after_doing", dispatched: false, reason: "hook" },
      { name: "before_review", dispatched: false, reason: "hook" },
    ]);
    // The post is made before postStepComplete resolves, which index.ts awaits
    // before it lets the completion curl run.
    await complete();
    assert.equal(steps().length, 1);
    assert.equal(
      steps()[0].body,
      '{"claim_id":777,"events":[{"step":"complete","state":"started"},' +
        '{"step":"explorer","state":"skipped","reason_code":"ran_inline","reason":"r"},' +
        '{"step":"planner","state":"skipped","reason":"no code given"},' +
        `{"step":"reviewer","state":"skipped","reason":"x"}],${CLIENT}}`,
    );
    // Once per claim.
    await complete();
    assert.equal(steps().length, 1);
    // index.ts awaits it in the after_doing tool_call handler, after the gate
    // passed (a block returns before it) and before the handler lets the
    // completion curl run.
    const src = indexSource();
    const handler = src.slice(src.indexOf('if (hook !== "after_doing") return;'), src.indexOf('pi.on("tool_result"'));
    const gate = handler.indexOf("const result = await runHook(hook, ctx, undefined, outcome);");
    const block = handler.indexOf("block: true,");
    const post = handler.indexOf("await postStepComplete(heartbeatDeps(ctx.cwd), command, ctx.cwd, budget);");
    assert.ok(gate > 0 && block > gate, "the after_doing gate and its block");
    assert.ok(post > block, "complete started is posted only after the gate passed");
    assert.ok(post < handler.lastIndexOf("return;"), "and before the handler returns to let the curl run");
  });

  it("an inline body or a symlinked payload sends complete started alone", async () => {
    await claim();
    posts = [];
    await complete(deps(), 'curl -X PATCH "$STRIDE_API_URL/api/tasks/$TASK_ID/complete" -d \'{"workflow_steps":[]}\'');
    assert.equal(steps()[0].body, `{"claim_id":777,"events":[{"step":"complete","state":"started"}],${CLIENT}}`);
    rmSync(join(dir, ".stride", ".step-sent.42.777.complete"));
    posts = [];
    writePayload([{ name: "planner", dispatched: false }], "real.json");
    symlinkSync(join(dir, "real.json"), join(dir, "payload.json"));
    await complete();
    assert.equal(steps()[0].body, `{"claim_id":777,"events":[{"step":"complete","state":"started"}],${CLIENT}}`);
  });

  it("sends nothing for an identifier, a mismatched id or mark_reviewed", async () => {
    await claim();
    posts = [];
    await complete(deps(), "curl -X PATCH https://stride.example.com/api/tasks/W42/complete");
    await complete(deps(), "curl -X PATCH https://stride.example.com/api/tasks/43/complete");
    await complete(deps(), "curl -X PATCH https://stride.example.com/api/tasks/42/mark_reviewed");
    // mark_reviewed wins even when the same command also names a completion.
    await complete(
      deps(),
      "curl -X PATCH https://stride.example.com/api/tasks/42/mark_reviewed && echo /api/tasks/42/complete",
    );
    assert.equal(steps().length, 0);
    // A literal id that matches the cache sends.
    await complete(deps(), "curl -X PATCH https://stride.example.com/api/tasks/42/complete");
    assert.equal(steps().length, 1);
  });

  it("index.ts wires claim finished after the cache write, and each dispatch's started and finished", () => {
    const src = indexSource();
    const write = src.indexOf("if (resolved) writeEnvCache(ctx.cwd, resolved);");
    const claimPost = src.indexOf(
      "postStepClaim(heartbeatDeps(ctx.cwd), resolved.TASK_ID, resolved.TASK_CLAIM_ID)",
    );
    assert.ok(write > 0 && claimPost > write, "claim finished goes out after this claim's cache write");
    assert.ok(
      src.lastIndexOf("if (resolved?.TASK_ID && resolved.TASK_CLAIM_ID) {", claimPost) > write,
      "only when this claim's own response carried a claim id",
    );
    assert.ok(!/await postStepClaim/.test(src), "claim finished is never awaited");
    // started from the every-tool tool_call handler, ahead of the bash-only
    // after_doing gate; finished from the every-tool tool_result handler.
    const pre = src.indexOf('fireAgentStep(ctx.cwd, event, "pre");');
    assert.ok(pre > 0 && pre < src.indexOf('if (!isToolCallEventType("bash", event)) return;'));
    const post = src.indexOf('fireAgentStep(ctx.cwd, event, "post");');
    assert.ok(post > src.indexOf("const content = appendStopNotice(ctx.cwd, event.content"));
    assert.ok(!/await agentStep(Pre|Post)|await fireAgentStep/.test(src), "dispatch posts are never awaited");
  });

  it("stride-pi: no hook step is ever sent, and reason_code and reason are checked and cut to 200 code points", async () => {
    const long = "\u00e9\u{1F600}".repeat(125);
    const many = Array.from({ length: 30 }, (_, i) => ({
      name: ["explorer", "planner", "implementation", "reviewer"][i % 4],
      dispatched: false,
    }));
    assert.equal(skippedEvents({ workflow_steps: many }).split("},{").length, MAX_SKIPPED);
    assert.equal(
      skippedEvents({
        workflow_steps: [
          { name: "before_doing", dispatched: false },
          { name: "after_doing", dispatched: false },
          { name: "before_review", dispatched: false },
          { name: "after_review", dispatched: false },
          { name: "planner", dispatched: "false" },
          { name: "planner", dispatched: null },
          { name: 7, dispatched: false },
          "junk",
          { name: "planner", dispatched: false, reason: 5, reason_code: 5 },
          { name: "reviewer", dispatched: false, reason: long },
          { name: "explorer", dispatched: false, reason: "a".repeat(201) },
        ],
      }),
      '{"step":"planner","state":"skipped"},' +
        `{"step":"reviewer","state":"skipped","reason":"${"\u00e9\u{1F600}".repeat(100)}"},` +
        `{"step":"explorer","state":"skipped","reason":"${"a".repeat(200)}"}`,
    );
    assert.equal(skippedEvents(null), "");
    assert.equal(skippedEvents({ workflow_steps: "x" }), "");
    for (const code of [
      "decision_matrix_skip",
      "ran_inline",
      "hook_body_empty",
      "subsumed_by_task_spec",
      "folded_into_prior_step",
      "matrix_deviation",
    ]) {
      assert.equal(
        skippedEvents({ workflow_steps: [{ name: "planner", dispatched: false, reason_code: code }] }),
        `{"step":"planner","state":"skipped","reason_code":"${code}"}`,
      );
    }
    // Through the wiring, the hook steps never reach a request.
    await claim();
    posts = [];
    writePayload([
      { name: "after_doing", dispatched: false },
      { name: "before_review", dispatched: false },
    ]);
    await complete();
    assert.equal(steps()[0].body, `{"claim_id":777,"events":[{"step":"complete","state":"started"}],${CLIENT}}`);
    for (const hookStep of ["before_doing", "after_doing", "before_review", "after_review"]) {
      assert.equal(posts.some((p) => p.body.includes(`"step":"${hookStep}"`)), false);
    }
  });

  it("stride-pi: each mapped dispatch sends started then finished with a duration_ms, and other types, no type and no claim send nothing", async () => {
    // No claim: nothing, and no stamp.
    await dispatch(deps(), "stride-task-explorer");
    assert.equal(steps().length, 0);
    assert.equal(strideFiles().some((f) => f.startsWith(".agent-step.")), false);

    await claim();
    const cases: [string, string][] = [
      ["stride-task-explorer", "explorer"],
      ["stride:task-explorer", "explorer"],
      ["Plan", "planner"],
      ["stride-task-reviewer", "reviewer"],
      ["stride:task-reviewer", "reviewer"],
    ];
    let n = 0;
    for (const [agent, step] of cases) {
      posts = [];
      await dispatch(deps(), agent, `call_${n++}`, 1_500);
      assert.deepEqual(
        steps().map((p) => p.body),
        [
          `{"claim_id":777,"events":[{"step":"${step}","state":"started"}],${CLIENT}}`,
          `{"claim_id":777,"events":[{"step":"${step}","state":"finished","duration_ms":1500}],${CLIENT}}`,
        ],
      );
    }
    posts = [];
    for (const agent of ["stride-task-decomposer", "stride-hook-diagnostician", "plan", "bad agent", undefined]) {
      await dispatch(deps(), agent, `call_${n++}`);
    }
    // Another tool, even one whose input names a mapped agent, sends nothing.
    agentStepPre(deps(), { toolName: "bash", toolCallId: "call_b", input: { agent: "stride-task-explorer" } });
    agentStepPost(deps(), { toolName: "bash", toolCallId: "call_b", input: { agent: "stride-task-explorer" } });
    await settle();
    assert.equal(steps().length, 0);
    // A failed dispatch sends started only; its stamp waits for the next claim.
    await dispatch(deps(), "stride-task-explorer", "call_err", 10, true);
    assert.equal(steps().length, 1);
    assert.ok(strideFiles().includes(".agent-step.42.777.explorer.call_err"));
    // A dispatch with no tool call id uses the key `_` and makes no sent marker.
    posts = [];
    await dispatch(deps(), "stride-task-reviewer", undefined, 20);
    assert.deepEqual(
      steps().map((p) => p.body),
      [
        `{"claim_id":777,"events":[{"step":"reviewer","state":"started"}],${CLIENT}}`,
        `{"claim_id":777,"events":[{"step":"reviewer","state":"finished","duration_ms":20}],${CLIENT}}`,
      ],
    );
    assert.equal(strideFiles().some((f) => f.includes("-s-_") || f.includes("-f-_")), false);
  });

  it("finds the step from the stamp when the result has no agent, and sends finished without a duration after a lost tool_call", async () => {
    await claim();
    posts = [];
    agentStepPre(deps(), { toolName: DISPATCH_TOOL, toolCallId: "call_x", input: { agent: "stride-task-explorer" } });
    await settle();
    clock += 250;
    agentStepPost(deps(), { toolName: DISPATCH_TOOL, toolCallId: "call_x" });
    await settle();
    assert.equal(
      steps()[1].body,
      `{"claim_id":777,"events":[{"step":"explorer","state":"finished","duration_ms":250}],${CLIENT}}`,
    );
    // A lost tool_call: the result carries the agent, and there is no stamp.
    posts = [];
    agentStepPost(deps(), { toolName: DISPATCH_TOOL, toolCallId: "call_y", input: { agent: "stride-task-reviewer" } });
    await settle();
    assert.equal(steps()[0].body, `{"claim_id":777,"events":[{"step":"reviewer","state":"finished"}],${CLIENT}}`);
    // A clock that stepped back reads 0.
    posts = [];
    await dispatch(deps(), "stride-task-reviewer", "call_z", -10_000);
    assert.ok(steps()[1].body.includes('"duration_ms":0}'));
  });

  it("a symlinked .stride/ sends no step event and no stamp or marker is written or read through it", async () => {
    await claim();
    posts = [];
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, ".agent-step.42.777.explorer.call_l"), "1799999999000\n");
    rmSync(join(dir, ".stride"), { recursive: true, force: true });
    symlinkSync(elsewhere, join(dir, ".stride"));
    agentStepPre(deps(), { toolName: DISPATCH_TOOL, toolCallId: "call_n", input: { agent: "stride-task-explorer" } });
    agentStepPost(deps(), { toolName: DISPATCH_TOOL, toolCallId: "call_l" });
    agentStepPre(deps(), { toolName: DISPATCH_TOOL, input: { agent: "stride-task-reviewer" } });
    agentStepPost(deps(), { toolName: DISPATCH_TOOL, input: { agent: "stride-task-reviewer" } });
    await settle();
    await complete();
    assert.equal(steps().length, 0);
    assert.deepEqual(
      readdirSync(elsewhere)
        .filter((f) => f.startsWith(".agent-step.") || f.startsWith(".step-sent."))
        .sort(),
      [".agent-step.42.777.explorer.call_l"],
    );
  });

  it("stride-pi: a dispatch prompt holding a token is never read, stored or sent", async () => {
    await claim();
    posts = [];
    const read: string[] = [];
    const input = new Proxy(
      { agent: "stride-task-explorer", prompt: SECRET_PROMPT },
      {
        get(target, key, receiver) {
          read.push(String(key));
          return Reflect.get(target, key, receiver);
        },
      },
    );
    const event = { toolName: DISPATCH_TOOL, toolCallId: "call_p", input };
    agentStepPre(deps(), event);
    await settle();
    agentStepPost(deps(), { ...event, content: [{ type: "text", text: SECRET_PROMPT }], isError: false });
    await settle();
    assert.equal(read.includes("prompt"), false);
    assert.equal(steps().length, 2);
    for (const p of posts) {
      assert.equal(p.body.includes("leaked_secret_in_prompt"), false);
      assert.equal(p.body.includes("call_p"), false);
    }
    for (const f of strideFiles()) {
      try {
        assert.equal(readFileSync(join(dir, ".stride", f), "utf8").includes("leaked_secret_in_prompt"), false);
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        // a directory
      }
    }
  });

  it("stride-pi: parallel dispatches and a second review round each report once", async () => {
    await claim();
    posts = [];
    const a = { toolName: DISPATCH_TOOL, toolCallId: "call_a", input: { agent: "stride-task-explorer", prompt: "p" } };
    const b = { toolName: DISPATCH_TOOL, toolCallId: "call_b", input: { agent: "stride-task-explorer", prompt: "p" } };
    agentStepPre(deps(), a);
    agentStepPre(deps(), b);
    await settle();
    clock += 100;
    agentStepPost(deps(), b);
    clock += 100;
    agentStepPost(deps(), a);
    // A repeated result for the same call sends nothing more (its stamp is
    // gone, so only the sent marker stops it).
    agentStepPost(deps(), a);
    await settle();
    const bodies = steps().map((p) => p.body);
    assert.equal(bodies.filter((x) => x.includes('"started"')).length, 2);
    assert.equal(bodies.filter((x) => x.includes('"finished"')).length, 2);
    assert.ok(
      bodies.includes(`{"claim_id":777,"events":[{"step":"explorer","state":"finished","duration_ms":100}],${CLIENT}}`),
    );
    assert.ok(
      bodies.includes(`{"claim_id":777,"events":[{"step":"explorer","state":"finished","duration_ms":200}],${CLIENT}}`),
    );
    // A second review round (a new tool call id) reports again.
    posts = [];
    await dispatch(deps(), "stride-task-reviewer", "round_1");
    await dispatch(deps(), "stride-task-reviewer", "round_2");
    assert.equal(steps().length, 4);
  });

  it("stride-pi: each opt-out sends no step event, and a hanging or 409 server never slows or fails a tool call", async () => {
    writePayload([{ name: "planner", dispatched: false }]);
    for (const v of ["0", "false", "off", "no", "OFF"]) {
      posts = [];
      reset();
      const d = deps({ STRIDE_LIVE_REPORTING: v });
      await claim(d);
      await dispatch(d, "stride-task-explorer");
      await complete(d);
      assert.equal(posts.length, 0, v);
    }
    posts = [];
    reset();
    writeStrideMd("live_reporting: off\n\n");
    await claim();
    await dispatch(deps(), "stride-task-explorer");
    await complete();
    assert.equal(posts.length, 0);

    // A server that never answers: the claim, the dispatch and the completion
    // return at once or within the bounded limit.
    writeStrideMd();
    reset();
    hold = new Promise<void>(() => {});
    const slow = deps({}, 50);
    const t0 = Date.now();
    await claim(slow);
    await dispatch(slow, "stride-task-explorer", "call_h");
    await complete(slow);
    assert.ok(Date.now() - t0 < 1_000);
    await settle();
    assert.ok(
      readFileSync(join(dir, ".stride", "heartbeat.log"), "utf8").includes("step=complete http=000 curl_exit=28"),
    );
    hold = null;

    // A fetch that throws never rejects anything.
    reset();
    const broken = { ...deps(), fetch: (() => Promise.reject(new Error("boom"))) as typeof globalThis.fetch };
    await claim(broken);
    await complete(broken);

    // A 409 stops the pair: nothing more goes out for it.
    reset();
    posts = [];
    status = 409;
    errorCode = "claim_released";
    await claim();
    assert.ok(steps().length > 0);
    posts = [];
    await dispatch(deps(), "stride-task-explorer", "call_s");
    await complete();
    assert.equal(steps().length, 0);
    assert.ok(
      readFileSync(join(dir, ".stride", "heartbeat.log"), "utf8").includes(
        "task=42 step=claim http=409 error=claim_released stopped",
      ),
    );

    // An older server (404) is logged once; an accepted step post refreshes the heartbeat stamp.
    reset();
    status = 404;
    errorCode = "";
    await claim();
    await dispatch(deps(), "stride-task-explorer", "call_o");
    const log = readFileSync(join(dir, ".stride", "heartbeat.log"), "utf8");
    assert.equal(log.split("(logged once)").length, 2);
    reset();
    status = 200;
    await claim();
    assert.equal(readFileSync(join(dir, ".stride", ".heartbeat-last"), "utf8"), `${Math.floor(clock / 1000)}\n`);
  });

  it("stride-pi: the request bytes match the stride 1.97.0 reference", async (t) => {
    const canon = {
      workflow_steps: [
        { name: "planner", dispatched: false, reason: 'q"b\\n\nt\tc\u0001d\u007f/\u2028\u00e9' },
        { name: "explorer", dispatched: false, reason: "2026-12-17T10:00:00Z" },
      ],
    };
    const expected =
      '{"step":"planner","state":"skipped","reason":"q\\"b\\\\n\\nt\\tc\\u0001d\\u007f/\u2028\u00e9"},' +
      '{"step":"explorer","state":"skipped","reason":"2026-12-17T10:00:00Z"}';
    assert.equal(skippedEvents(canon), expected);
    const long = {
      workflow_steps: [
        { name: "planner", dispatched: false, reason: "\u00e9\u{1F600}".repeat(125) },
        { name: "explorer", dispatched: false, reason: "a".repeat(200) },
        { name: "reviewer", dispatched: false, reason: "b".repeat(201) },
      ],
    };
    // When stride's own hook and jq are present, its functions are the oracle.
    const jq = spawnSync("jq", ["--version"]);
    if (existsSync(STRIDE_HOOK) && jq.status === 0) {
      const oracle = (fn: string, ...args: string[]): string =>
        spawnSync("bash", ["-c", `. "$0" </dev/null 2>/dev/null; "$@"`, STRIDE_HOOK, fn, ...args], {
          encoding: "utf8",
        }).stdout;
      for (const fixture of [canon, long]) {
        const f = join(dir, "fixture.json");
        writeFileSync(f, JSON.stringify(fixture));
        assert.equal(skippedEvents(fixture), oracle("stride_step_skipped_events", f).replace(/\n$/, ""));
      }
      const swap = (s: string) => s.replace('"plugin":"stride"', '"plugin":"stride-pi"');
      assert.equal(
        swap(oracle("stride_heartbeat_body", "777", "", "1.30.0", '{"step":"claim","state":"finished"}')),
        `{"claim_id":777,"events":[{"step":"claim","state":"finished"}],${CLIENT}}`,
      );
      assert.equal(
        swap(oracle("stride_agent_step_events", "reviewer", "finished", "9")),
        agentStepEvent("reviewer", "finished", 9),
      );
      assert.equal(swap(oracle("stride_heartbeat_body", "777", "Claude", "1.30.0")), buildBody("777", "Claude", "1.30.0"));
    } else {
      t.diagnostic("stride/hooks/stride-hook.sh or jq not present: oracle comparison skipped");
    }
    // Through the wiring, the canon fixture's bytes reach the request unchanged.
    await claim();
    posts = [];
    writePayload(canon.workflow_steps);
    await complete();
    assert.equal(
      steps()[0].body,
      `{"claim_id":777,"events":[{"step":"complete","state":"started"},${expected}],${CLIENT}}`,
    );
    assert.equal(steps()[0].body.includes("agent_name"), false);
  });
});
