// (W3266) Integration tests for how the session signal is wired into the
// bridge, one per row of the task's behaviour test matrix. index.ts imports
// the Pi runtime, so — as in heartbeat-wiring.test.ts — each handler is rebuilt
// here from the same Pi-free helpers index.ts calls, in the same order:
//
//   tool_call      noteSessionKey(cwd, () => sessionManager.getSessionId()),
//                  then maybeLiveReport (never awaited)
//   tool_result    appendStopNotice, then maybeLiveReport (never awaited)
//   /complete      provenCompletionData -> recordCompletedClaim
//   hook section   runHookCommands, maybeLiveReport between commands with the
//                  activity after_review / after_goal and no other
//
// Every request goes to a recording fake fetch; nothing reaches a network.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { HEARTBEAT_UA, appendStopNotice, type HeartbeatDeps } from "./heartbeat.ts";
import { provenCompletionData } from "./loop-state.ts";
import { runHookCommands } from "./hook-runner.ts";
import {
  SIGNAL_STAMP,
  maybeLiveReport,
  noteSessionKey,
  recordCompletedClaim,
  sectionActivity,
  type SignalActivity,
} from "./session-signal.ts";
import { SUBAGENT_ENV, childEnv } from "../subagent-dispatch/child-env.ts";

const NOW_SEC = 1_800_000_000;
const TOKEN = "stride_test_tok";
const SID = "0193b2c4-7d1e-7a2b-9c3d-4e5f60718293";
const KEY = createHash("sha256").update(SID).digest("hex");
const SIGNAL_URL = "https://stride.example.com/api/agent_sessions/signal";
const ACTIVITY_URL = "https://stride.example.com/api/tasks/42/activity";

interface Recorded {
  url: string;
  init: RequestInit;
}

let root = "";
let nowSec = NOW_SEC;
let env: Record<string, string | undefined> = {};
let calls: Recorded[] = [];
let posts: Promise<void>[] = [];
let reply: (url: string) => Response | Promise<Response> = () =>
  new Response('{"directive":null}', { status: 202 });

function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  calls.push({ url: String(url), init: init ?? {} });
  return Promise.resolve(reply(String(url)));
}

function deps(over: Partial<HeartbeatDeps> = {}): HeartbeatDeps {
  return {
    root,
    env,
    now: () => nowSec * 1000,
    fetch: fakeFetch as typeof globalThis.fetch,
    pluginVersion: "1.28.0",
    ...over,
  };
}

/** index.ts's fireHeartbeat: never awaited, never throws. */
function fire(over: Partial<HeartbeatDeps> = {}, activity?: SignalActivity): boolean {
  const p = maybeLiveReport(deps(over), activity);
  if (p) posts.push(p);
  return p !== null;
}

/** The first tool_call handler. Returns how long it took, in ms. */
function toolCall(readId: () => unknown = () => SID, over: Partial<HeartbeatDeps> = {}): number {
  const started = Date.now();
  noteSessionKey(root, readId, env);
  fire(over);
  return Date.now() - started;
}

/** The last tool_result handler: the stop notice, then the heartbeat. */
function toolResult(): unknown {
  const content = appendStopNotice(root, [{ type: "text", text: "ok" }], false);
  fire();
  return content;
}

/** The before_review branch: a /complete response's proven completion. */
function completion(output: string): void {
  recordCompletedClaim(root, provenCompletionData({ ownCandidates: [output] }));
}

async function settle(): Promise<void> {
  await Promise.all(posts);
  posts = [];
}

function writeCache(fields: Record<string, string>): void {
  const text = Object.entries(fields)
    .map(([k, v]) => `${k}='${v}'\n`)
    .join("");
  writeFileSync(join(root, ".stride-env-cache"), text);
}

function signals(): Recorded[] {
  return calls.filter((c) => c.url === SIGNAL_URL);
}

function logText(): string {
  try {
    return readFileSync(join(root, ".stride", "heartbeat.log"), "utf8");
  } catch {
    return "";
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "stride-pi-signal-wiring-"));
  writeFileSync(join(root, ".stride.md"), "## after_goal\n\n```bash\ntrue\n```\n");
  writeFileSync(
    join(root, ".stride_auth.md"),
    `- **API URL:** \`https://stride.example.com\`\n- **API Token:** \`${TOKEN}\`\n`,
  );
  nowSec = NOW_SEC;
  env = {};
  calls = [];
  posts = [];
  reply = () => new Response('{"directive":null}', { status: 202 });
});

afterEach(async () => {
  await settle();
  rmSync(root, { recursive: true, force: true });
});

describe("the session signal, wired into the bridge", () => {
  it("stride-pi: a session signal goes out once a minute while no task is claimed, with the porting guide's body", async () => {
    writeCache({ AGENT_NAME: "Claude Opus 5.5" });
    toolCall();
    toolResult();
    toolCall();
    await settle();
    assert.equal(signals().length, 1);
    assert.equal(calls.length, 1);
    assert.equal(
      signals()[0].init.body,
      `{"session_key":"${KEY}","agent_name":"Claude Opus 5.5",` +
        `"client":{"plugin":"stride-pi","version":"1.28.0"}}`,
    );
    nowSec += 60;
    toolCall();
    await settle();
    assert.equal(signals().length, 1);
    nowSec += 1;
    toolCall();
    await settle();
    assert.equal(signals().length, 2);
  });

  it("stride-pi: no session signal while a task is claimed", async () => {
    writeCache({ TASK_ID: "42", TASK_CLAIM_ID: "777", AGENT_NAME: "Claude Opus 5.5" });
    toolCall();
    toolResult();
    await settle();
    assert.deepEqual(calls.map((c) => c.url), [ACTIVITY_URL]);
    assert.equal(existsSync(join(root, ".stride", SIGNAL_STAMP)), false);
  });

  it("stride-pi: a hanging or 404 server never slows or fails the tool call", async () => {
    const hanging = ((_u: unknown, init?: RequestInit) =>
      new Promise((_r, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof globalThis.fetch;
    // The handler returns before the hanging post settles; the post is cut off.
    const took = toolCall(() => SID, { fetch: hanging, timeoutMs: 100 });
    assert.ok(took < 50, `tool_call took ${took}ms`);
    await settle();
    assert.ok(logText().includes("signal http=000 curl_exit=28"));

    // An older server with no signal route: logged once, never thrown.
    reply = () => new Response('{"error":"not_found"}', { status: 404 });
    for (let i = 0; i < 3; i++) {
      nowSec += 61;
      toolCall();
      await settle();
    }
    assert.equal(logText().match(/signal http=404/g)?.length, 1);

    // A session manager that throws never fails the tool call either.
    assert.doesNotThrow(() =>
      toolCall(() => {
        throw new Error("no session");
      }),
    );
  });

  it("stride-pi: each opt-out sends no session signal", async () => {
    for (const v of ["0", "false", "off", "no"]) {
      env = { STRIDE_LIVE_REPORTING: v };
      toolCall();
    }
    env = {};
    writeFileSync(join(root, ".stride.md"), "live_reporting: off\n\n## after_goal\n");
    toolCall();
    await settle();
    assert.equal(calls.length, 0);
    assert.equal(existsSync(join(root, ".stride", SIGNAL_STAMP)), false);
  });

  it("stride-pi: a completed task kept for after_goal sends a session signal and no stop message", async () => {
    writeCache({ TASK_ID: "42", TASK_CLAIM_ID: "777", AGENT_NAME: "Claude Opus 5.5" });
    // Any heartbeat for the finished task would get a 409 and a stop notice.
    reply = (url) =>
      url === ACTIVITY_URL
        ? new Response('{"error":"claim_released"}', { status: 409 })
        : new Response('{"directive":null}', { status: 202 });
    noteSessionKey(root, () => SID, env);

    // A 422 proves nothing: the claim still stands.
    completion('{"error":"validation_failed"}');
    assert.equal(existsSync(join(root, ".stride", ".heartbeat-completed")), false);

    completion(JSON.stringify({ data: { id: 42, identifier: "W42", needs_review: false } }));
    assert.equal(readFileSync(join(root, ".stride", ".heartbeat-completed"), "utf8"), "42:777\n");

    // The after_goal section runs with the cache kept; it names its activity.
    const result = await runHookCommands(
      "after_goal",
      ["true", "true"],
      root,
      { PATH: process.env.PATH },
      undefined,
      30_000,
      () => fire({}, sectionActivity("after_goal")),
    );
    assert.equal(result.success, true);
    await settle();
    assert.equal(toolResult(), null);
    await settle();
    assert.deepEqual(calls.map((c) => c.url), [SIGNAL_URL]);
    assert.ok(String(calls[0].init.body).includes('"activity":"after_goal"'));
    assert.equal(existsSync(join(root, ".stride", ".heartbeat-notice")), false);
    assert.equal(existsSync(join(root, ".stride", ".heartbeat-stopped")), false);

    // The next claim writes a new claim id, and the heartbeat comes back.
    writeCache({ TASK_ID: "42", TASK_CLAIM_ID: "778" });
    reply = () => new Response('{"directive":null}', { status: 200 });
    nowSec += 61;
    toolCall();
    await settle();
    assert.equal(calls.at(-1)?.url, ACTIVITY_URL);
  });

  it("stride-pi: the session key is the SHA-256 of the session id and the raw id is never sent", async () => {
    writeCache({ AGENT_NAME: "Claude Opus 5.5" });
    reply = () => new Response('{"error":"rate_limited"}', { status: 429 });
    toolCall();
    await settle();
    assert.equal(readFileSync(join(root, ".stride", ".session-key"), "utf8"), `${KEY}\n`);
    assert.equal(signals().length, 1);
    assert.equal(JSON.stringify(calls).includes(SID), false);
    for (const name of readdirSync(join(root, ".stride"))) {
      assert.equal(readFileSync(join(root, ".stride", name), "utf8").includes(SID), false);
    }

    // A dispatched subagent runs with STRIDE_PI_SUBAGENT=1 and keeps its
    // parent's key, so it never becomes a session of its own.
    const child = childEnv({ PATH: "/bin" }, "/tmp/agent");
    assert.equal(child[SUBAGENT_ENV], "1");
    assert.equal(child.PI_CODING_AGENT_DIR, "/tmp/agent");
    env = child;
    toolCall(() => "0193b2c4-0000-7000-8000-00000000c41d");
    assert.equal(readFileSync(join(root, ".stride", ".session-key"), "utf8"), `${KEY}\n`);
  });

  it("stride-pi: the request bytes match the stride reference", async () => {
    writeCache({ AGENT_NAME: "Claude Opus 5.5" });
    mkdirSync(join(root, ".stride"), { recursive: true });
    noteSessionKey(root, () => SID, env);
    await runHookCommands(
      "after_review",
      ["true", "true"],
      root,
      { PATH: process.env.PATH },
      undefined,
      30_000,
      () => fire({}, sectionActivity("after_review")),
    );
    await settle();
    assert.equal(calls.length, 1);
    const { url, init } = calls[0];
    assert.equal(url, SIGNAL_URL);
    assert.equal(init.method, "POST");
    assert.deepEqual(init.headers, {
      "Content-Type": "application/json",
      "User-Agent": HEARTBEAT_UA,
      Authorization: `Bearer ${TOKEN}`,
    });
    assert.equal(
      init.body,
      `{"session_key":"${KEY}","agent_name":"Claude Opus 5.5","activity":"after_review",` +
        `"client":{"plugin":"stride-pi","version":"1.28.0"}}`,
    );
    // The same order and the same route as stride_session_signal_body, when
    // the stride checkout sits beside this one.
    const ref = fileURLToPath(new URL("../../../stride/hooks/stride-hook.sh", import.meta.url));
    if (!existsSync(ref)) return;
    const full = readFileSync(ref, "utf8");
    const start = full.indexOf("stride_session_signal_body() {");
    assert.ok(start >= 0, "stride-hook.sh has stride_session_signal_body");
    const sh = full.slice(start, full.indexOf("\n}\n", start));
    const order = [
      '\\"session_key\\":\\"$_key\\"',
      '\\"agent_name\\":\\"$_agent\\"',
      '\\"activity\\":\\"$_activity\\"',
      '\\"client\\":{\\"plugin\\":\\"stride\\",\\"version\\":\\"$_ver\\"}',
    ].map((f) => sh.indexOf(f));
    assert.ok(order.every((i) => i >= 0), "every body fragment is in stride-hook.sh");
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.ok(full.includes('"$_url/api/agent_sessions/signal"'));
  });

  it("a tool event never names an activity; only after_review and after_goal sections do", async () => {
    writeCache({ AGENT_NAME: "Claude Opus 5.5" });
    env = { HOOK_NAME: "after_goal" };
    toolCall();
    await settle();
    assert.equal(String(calls[0].init.body).includes("activity"), false);
    for (const hook of ["before_review", "after_review"] as const) {
      nowSec += 61;
      const activity = sectionActivity(hook);
      await runHookCommands(hook, ["true", "true"], root, { PATH: process.env.PATH }, undefined, 30_000, () =>
        fire({}, activity),
      );
      await settle();
    }
    assert.equal(String(calls[1].init.body).includes("activity"), false);
    assert.ok(String(calls[2].init.body).includes('"activity":"after_review"'));
    for (const hook of ["before_doing", "after_doing", "before_review", "heartbeat", "AFTER_GOAL"]) {
      assert.equal(sectionActivity(hook), undefined);
    }
  });
});
