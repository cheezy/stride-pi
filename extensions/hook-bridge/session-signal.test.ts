// (W3266) Unit tests for the session signal between tasks, the port of stride
// W3261. Every request goes to a recording fake fetch; nothing here reaches a
// network. The expected bytes are stride's own (the session-signal part of
// stride/docs/porting-live-reporting.md and stride_session_signal_body in
// stride-hook.sh), with only the plugin name and version swapped.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEARTBEAT_PLUGIN, HEARTBEAT_UA, type HeartbeatDeps } from "./heartbeat.ts";
import {
  SESSION_KEY,
  SIGNAL_404,
  SIGNAL_STAMP,
  buildSignalBody,
  maybeLiveReport,
  readSessionKey,
  recordCompletedClaim,
  sessionIdOk,
  SUBAGENT_ENV,
  noteSessionKey,
  sessionKeyFor,
  writeSessionKey,
  type SignalActivity,
} from "./session-signal.ts";
import { strideDirUsable } from "./state-file.ts";
import { provenCompletionData } from "./loop-state.ts";

const TOKEN = "stride_test_tok.ABC~+/=-";
const NOW_SEC = 1_800_000_000;
// A Pi session id is a UUID (ctx.sessionManager.getSessionId()).
const SID = "0193b2c4-7d1e-7a2b-9c3d-4e5f60718293";
const KEY = createHash("sha256").update(SID).digest("hex");

interface Recorded {
  url: string;
  init: RequestInit;
}

let root = "";
let calls: Recorded[] = [];
let reply: () => Response | Promise<Response> = () =>
  new Response('{"directive":null}', { status: 202 });

function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  calls.push({ url: String(url), init: init ?? {} });
  return Promise.resolve(reply());
}

function deps(over: Partial<HeartbeatDeps> = {}): HeartbeatDeps {
  return {
    root,
    env: {},
    now: () => NOW_SEC * 1000,
    fetch: fakeFetch as typeof globalThis.fetch,
    pluginVersion: "1.28.0",
    ...over,
  };
}

function writeCache(fields: Record<string, string>): void {
  const text = Object.entries(fields)
    .map(([k, v]) => `${k}='${v}'\n`)
    .join("");
  writeFileSync(join(root, ".stride-env-cache"), text);
}

function writeAuth(url = "https://stride.example.com", token = TOKEN): void {
  writeFileSync(
    join(root, ".stride_auth.md"),
    `# Stride\n\n- **API URL:** \`${url}\`\n- **API Token:** \`${token}\`\n`,
  );
}

function stateFile(name: string): string {
  return join(root, ".stride", name);
}

function signalStampAgo(seconds: number): void {
  mkdirSync(join(root, ".stride"), { recursive: true });
  writeFileSync(stateFile(SIGNAL_STAMP), `${NOW_SEC - seconds}\n`);
}

function logText(): string {
  try {
    return readFileSync(stateFile("heartbeat.log"), "utf8");
  } catch {
    return "";
  }
}

async function report(
  over: Partial<HeartbeatDeps> = {},
  activity?: SignalActivity,
): Promise<boolean> {
  const p = maybeLiveReport(deps(over), activity);
  if (p) await p;
  return p !== null;
}

function signalCalls(): Recorded[] {
  return calls.filter((c) => c.url.endsWith("/api/agent_sessions/signal"));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "stride-pi-signal-"));
  writeFileSync(join(root, ".stride.md"), "## before_doing\n\n```bash\necho hi\n```\n");
  writeAuth();
  writeSessionKey(root, SID);
  calls = [];
  reply = () => new Response('{"directive":null}', { status: 202 });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the session key", () => {
  it("is the lowercase SHA-256 hex of the session id", () => {
    assert.equal(sessionKeyFor("abc"), 
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.equal(readFileSync(stateFile(SESSION_KEY), "utf8"), `${KEY}\n`);
    assert.equal(readSessionKey(root), KEY);
  });

  it("an unsafe id gives no key and writes nothing", () => {
    for (const bad of ["", "a b", "ses/x", "x".repeat(65), "é", 42, null, undefined]) {
      assert.equal(sessionIdOk(bad), false);
      assert.equal(sessionKeyFor(bad), null);
    }
    assert.equal(sessionIdOk("A-z_0.9:x"), true);
    assert.equal(sessionIdOk("x".repeat(64)), true);
    rmSync(join(root, ".stride"), { recursive: true, force: true });
    writeSessionKey(root, "a b");
    assert.equal(existsSync(join(root, ".stride")), false);
  });

  it("a stored key is accepted only as 64 lowercase hex", () => {
    for (const bad of [KEY.toUpperCase(), KEY.slice(1), `${KEY}0`, "junk", ""]) {
      writeFileSync(stateFile(SESSION_KEY), `${bad}\n`);
      assert.equal(readSessionKey(root), null);
    }
    writeFileSync(stateFile(SESSION_KEY), `${KEY}\r\n`);
    assert.equal(readSessionKey(root), KEY);
  });

  it("is written only in a project that has .stride.md", () => {
    const bare = mkdtempSync(join(tmpdir(), "stride-pi-signal-bare-"));
    try {
      writeSessionKey(bare, SID);
      assert.equal(existsSync(join(bare, ".stride")), false);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("is never written through a symlinked .stride/ or key file", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "stride-pi-signal-else-"));
    try {
      rmSync(stateFile(SESSION_KEY));
      symlinkSync(join(elsewhere, "target"), stateFile(SESSION_KEY));
      writeSessionKey(root, SID);
      assert.equal(lstatSync(stateFile(SESSION_KEY)).isSymbolicLink(), true);
      assert.equal(existsSync(join(elsewhere, "target")), false);

      rmSync(join(root, ".stride"), { recursive: true, force: true });
      symlinkSync(elsewhere, join(root, ".stride"));
      writeSessionKey(root, SID);
      assert.deepEqual(readdirSync(elsewhere), []);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("an unchanged key is not rewritten", () => {
    const before = statSync(stateFile(SESSION_KEY)).ino;
    writeSessionKey(root, SID);
    assert.equal(statSync(stateFile(SESSION_KEY)).ino, before);
    writeSessionKey(root, "ses_other");
    assert.equal(readSessionKey(root), sessionKeyFor("ses_other"));
  });
});

describe("the signal body", () => {
  it("is stride's bytes in stride's key order, with this port's plugin and version", () => {
    assert.equal(buildSignalBody(KEY, "", undefined, null), `{"session_key":"${KEY}"}`);
    assert.equal(buildSignalBody(KEY, "Claude Opus 5.5", "after_goal", "1.28.0"), 
      `{"session_key":"${KEY}","agent_name":"Claude Opus 5.5","activity":"after_goal",` +
        `"client":{"plugin":"stride-pi","version":"1.28.0"}}`,
    );
    assert.equal(buildSignalBody(KEY, "", "after_review", null), 
      `{"session_key":"${KEY}","activity":"after_review"}`,
    );
    assert.equal(HEARTBEAT_PLUGIN, "stride-pi");
  });

  it("names no activity other than after_review or after_goal", () => {
    for (const a of ["before_review", "after_doing", "heartbeat", "", "AFTER_GOAL"]) {
      assert.equal(buildSignalBody(KEY, "", a, null), `{"session_key":"${KEY}"}`);
    }
  });

  it("leaves agent_name and client out, never escaped, outside their charsets", () => {
    for (const agent of ['a"b', "a\\b", "x\ny", "x".repeat(256), "é"]) {
      assert.equal(buildSignalBody(KEY, agent, undefined, null), `{"session_key":"${KEY}"}`);
    }
    for (const v of ["", "1.0 beta", '1"0', "1".repeat(41)]) {
      assert.equal(buildSignalBody(KEY, "", undefined, v), `{"session_key":"${KEY}"}`);
    }
  });

  it("matches stride_session_signal_body when the stride checkout is beside this one", () => {
    const ref = fileURLToPath(new URL("../../../stride/hooks/stride-hook.sh", import.meta.url));
    if (!existsSync(ref)) return; // the reference checkout is optional
    const sh = readFileSync(ref, "utf8");
    for (const fragment of [
      '_body="{\\"session_key\\":\\"$_key\\""',
      '_body="$_body,\\"agent_name\\":\\"$_agent\\""',
      '_body="$_body,\\"activity\\":\\"$_activity\\""',
      '_body="$_body,\\"client\\":{\\"plugin\\":\\"stride\\",\\"version\\":\\"$_ver\\"}"',
      '"$_url/api/agent_sessions/signal"',
    ]) {
      assert.equal(sh.includes(fragment), true);
    }
  });
});

describe("maybeLiveReport with no claim", () => {
  it("posts one signal with the exact request, then none within 60 seconds", async () => {
    assert.equal(await report(), true);
    assert.equal(calls.length, 1);
    const { url, init } = calls[0];
    assert.equal(url, "https://stride.example.com/api/agent_sessions/signal");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.deepEqual(init.headers, {
      "Content-Type": "application/json",
      "User-Agent": HEARTBEAT_UA,
      Authorization: `Bearer ${TOKEN}`,
    });
    assert.equal(init.body, 
      `{"session_key":"${KEY}","client":{"plugin":"stride-pi","version":"1.28.0"}}`,
    );
    assert.equal(readFileSync(stateFile(SIGNAL_STAMP), "utf8"), `${NOW_SEC}\n`);
    assert.equal(await report(), false);
    signalStampAgo(60);
    assert.equal(await report(), false);
    signalStampAgo(61);
    assert.equal(await report(), true);
    assert.equal(calls.length, 2);
  });

  it("a junk or future stamp is due", async () => {
    for (const stamp of ["junk", `${NOW_SEC + 100}`]) {
      writeFileSync(stateFile(SIGNAL_STAMP), `${stamp}\n`);
      assert.equal(await report(), true);
    }
  });

  it("sends the cache's agent name with no claim, and the activity it is given", async () => {
    writeCache({ AGENT_NAME: "Claude Opus 5.5" });
    assert.equal(await report({}, "after_goal"), true);
    assert.equal(calls[0].init.body, 
      `{"session_key":"${KEY}","agent_name":"Claude Opus 5.5","activity":"after_goal",` +
        `"client":{"plugin":"stride-pi","version":"1.28.0"}}`,
    );
  });

  it("the raw session id is never sent or stored", async () => {
    writeCache({ AGENT_NAME: "Claude Opus 5.5" });
    reply = () => new Response('{"error":"rate_limited"}', { status: 429 });
    assert.equal(await report(), true);
    const sent = JSON.stringify(calls);
    assert.equal(sent.includes(SID), false);
    for (const name of readdirSync(join(root, ".stride"))) {
      assert.equal(readFileSync(stateFile(name), "utf8").includes(SID), false);
    }
  });

  it("sends nothing with no key", async () => {
    rmSync(stateFile(SESSION_KEY));
    assert.equal(await report(), false);
    assert.equal(existsSync(stateFile(SIGNAL_STAMP)), false);
  });

  it("sends nothing and stamps nothing when the stamp cannot be written", async () => {
    mkdirSync(stateFile(SIGNAL_STAMP));
    assert.equal(await report(), false);
    assert.equal(calls.length, 0);
  });
});

describe("maybeLiveReport with a claim", () => {
  it("sends only the heartbeat while a task is claimed", async () => {
    writeCache({ TASK_ID: "42", TASK_CLAIM_ID: "777" });
    assert.equal(await report(), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://stride.example.com/api/tasks/42/activity");
    assert.equal(signalCalls().length, 0);
    assert.equal(existsSync(stateFile(SIGNAL_STAMP)), false);
  });

  it("a stopped or completed pair is no claim, so the signal goes out instead", async () => {
    for (const marker of [".heartbeat-stopped", ".heartbeat-completed"]) {
      rmSync(join(root, ".stride", SIGNAL_STAMP), { force: true });
      rmSync(join(root, ".stride", ".heartbeat-stopped"), { force: true });
      rmSync(join(root, ".stride", ".heartbeat-completed"), { force: true });
      calls = [];
      writeCache({ TASK_ID: "42", TASK_CLAIM_ID: "777" });
      writeFileSync(stateFile(marker), "42:777\n");
      assert.equal(await report(), true);
      assert.deepEqual(calls.map((c) => c.url), [
        "https://stride.example.com/api/agent_sessions/signal",
      ]);
    }
  });

  it("a marker for another pair leaves the claim in place", async () => {
    writeCache({ TASK_ID: "43", TASK_CLAIM_ID: "888" });
    writeFileSync(stateFile(".heartbeat-completed"), "42:777\n");
    assert.equal(await report(), true);
    assert.equal(calls[0].url, "https://stride.example.com/api/tasks/43/activity");
  });
});

describe("recordCompletedClaim", () => {
  it("records the cache pair only when data.id names the cache's task", () => {
    writeCache({ TASK_ID: "42", TASK_CLAIM_ID: "777" });
    recordCompletedClaim(root, { id: 41 });
    recordCompletedClaim(root, { id: "x42" });
    recordCompletedClaim(root, null);
    assert.equal(existsSync(stateFile(".heartbeat-completed")), false);
    recordCompletedClaim(root, { id: 42, identifier: "W42" });
    assert.equal(readFileSync(stateFile(".heartbeat-completed"), "utf8"), "42:777\n");
  });

  it("records nothing with no claim id in the cache", () => {
    writeCache({ TASK_ID: "42" });
    recordCompletedClaim(root, { id: 42 });
    assert.equal(existsSync(stateFile(".heartbeat-completed")), false);
  });
});

describe("opt-outs", () => {
  it("STRIDE_LIVE_REPORTING=0, false, off or no sends and stamps nothing", async () => {
    for (const v of ["0", "false", "off", "no", "OFF"]) {
      assert.equal(await report({ env: { STRIDE_LIVE_REPORTING: v } }), false);
    }
    assert.equal(calls.length, 0);
    assert.equal(existsSync(stateFile(SIGNAL_STAMP)), false);
  });

  it("live_reporting: off in .stride.md sends nothing, but not inside a fence", async () => {
    writeFileSync(join(root, ".stride.md"), "live_reporting: off\n## before_doing\n");
    assert.equal(await report(), false);
    assert.equal(existsSync(stateFile(SIGNAL_STAMP)), false);
    writeFileSync(join(root, ".stride.md"), "## before_doing\n\n```bash\nlive_reporting: off\n```\n");
    assert.equal(await report(), true);
  });

  it("no .stride_auth.md, a non-loopback http URL or no .stride.md sends nothing", async () => {
    rmSync(join(root, ".stride_auth.md"));
    assert.equal(await report(), false);
    writeAuth("http://example.com");
    assert.equal(await report(), false);
    writeAuth("http://127.0.0.1:4000");
    rmSync(join(root, ".stride.md"));
    assert.equal(await report(), false);
    assert.equal(calls.length, 0);
    assert.equal(existsSync(stateFile(SIGNAL_STAMP)), false);
  });
});

describe("failures", () => {
  it("a hanging server is cut off at the limit and logged as a timeout", async () => {
    const hanging = ((_u: unknown, init?: RequestInit) =>
      new Promise((_r, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof globalThis.fetch;
    const started = Date.now();
    assert.equal(await report({ fetch: hanging, timeoutMs: 50 }), true);
    assert.ok(Date.now() - started < 1000);
    assert.ok(logText().includes("signal http=000 curl_exit=28"));
  });

  it("a 404 is logged once, and a 2xx clears that", async () => {
    reply = () => new Response('{"error":"not_found"}', { status: 404 });
    await report();
    signalStampAgo(61);
    await report();
    assert.equal(logText().match(/signal http=404 error=not_found \(logged once\)/g)?.length, 1);
    reply = () => new Response('{"directive":null}', { status: 202 });
    signalStampAgo(61);
    await report();
    assert.equal(existsSync(stateFile(SIGNAL_404)), false);
  });

  it("429, 401, 403, 422 and 409 are logged every time and never stop anything", async () => {
    for (const [status, err] of [
      [429, "too_many_sessions"],
      [401, "unauthorized"],
      [403, "forbidden"],
      [422, "invalid"],
      [409, "claim_released"],
    ] as const) {
      reply = () => new Response(`{"error":"${err}"}`, { status });
      signalStampAgo(61);
      await report();
      assert.ok(logText().includes(`signal http=${status} curl_exit=0 error=${err}`));
    }
    assert.equal(existsSync(stateFile(".heartbeat-stopped")), false);
    assert.equal(existsSync(stateFile(".heartbeat-notice")), false);
  });

  it("a non-null directive is logged as ignored; a null one logs nothing", async () => {
    await report();
    assert.equal(logText(), "");
    reply = () => new Response('{"directive":{"x":1}}', { status: 202 });
    signalStampAgo(61);
    await report();
    assert.ok(logText().includes("signal http=202 directive_ignored"));
  });

  it("a fetch that throws at once never throws out", async () => {
    const throwing = (() => {
      throw new Error("boom");
    }) as typeof globalThis.fetch;
    assert.equal(await report({ fetch: throwing }), true);
    assert.ok(logText().includes("signal http=000 curl_exit=7"));
  });
});

describe("the docs match the porting guide", () => {
  const read = (rel: string): string =>
    readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

  it("README, SECURITY and CHANGELOG describe the session signal as the guide does", () => {
    const readme = read("../../README.md");
    const section = readme.slice(readme.indexOf("### The session signal between tasks"));
    assert.equal(readme.includes("### The session signal between tasks"), true);
    for (const fact of [
      "POST /api/agent_sessions/signal",
      '{"session_key":"<64 hex>","agent_name":"<agent>","activity":"after_goal","client":{"plugin":"stride-pi","version":"<v>"}}',
      "SHA-256",
      "raw id is never sent or stored",
      "`STRIDE_LIVE_REPORTING`",
      "`live_reporting: off`",
      ".stride/.heartbeat-completed",
      "at most once a minute",
      "2-second limit",
    ]) {
      assert.equal(section.includes(fact), true);
    }
    const security = read("../../SECURITY.md");
    assert.equal(security.includes("## The session signal"), true);
    assert.equal(security.includes("Only the SHA-256 of the session id leaves the machine"), true);
    const changelog = read("../../CHANGELOG.md");
    assert.equal(changelog.includes("the session signal between tasks (W3266, a port of stride W3261)"), true);
  });

  it("the guide names the same route, key field and hash when the stride checkout is beside this one", () => {
    const guide = fileURLToPath(
      new URL("../../../stride/docs/porting-live-reporting.md", import.meta.url),
    );
    if (!existsSync(guide)) return; // the reference checkout is optional
    const text = readFileSync(guide, "utf8");
    assert.equal(text.includes("/api/agent_sessions/signal"), true);
    assert.equal(text.includes("session_key"), true);
    assert.equal(text.includes("SHA-256"), true);
  });
});

describe("noteSessionKey (the Pi session id)", () => {
  it("stores the key of the id the session manager returns", () => {
    rmSync(join(root, ".stride"), { recursive: true, force: true });
    noteSessionKey(root, () => SID, {});
    assert.equal(readSessionKey(root), KEY);
  });

  it("a dispatched subagent stores no key of its own and keeps its parent's", () => {
    noteSessionKey(root, () => "0193b2c4-0000-7000-8000-000000000001", { [SUBAGENT_ENV]: "1" });
    assert.equal(readSessionKey(root), KEY);
    assert.equal(SUBAGENT_ENV, "STRIDE_PI_SUBAGENT");
  });

  it("a throwing session manager, or one with no id, writes nothing and never throws", () => {
    rmSync(join(root, ".stride"), { recursive: true, force: true });
    noteSessionKey(root, () => {
      throw new Error("no session");
    }, {});
    noteSessionKey(root, () => undefined, {});
    noteSessionKey(root, () => "", {});
    assert.equal(existsSync(join(root, ".stride")), false);
  });
});

describe("a symlinked .stride/", () => {
  it("sends no signal and writes nothing through the link", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "stride-pi-signal-link-"));
    try {
      writeFileSync(join(elsewhere, SESSION_KEY), `${KEY}\n`);
      rmSync(join(root, ".stride"), { recursive: true, force: true });
      symlinkSync(elsewhere, join(root, ".stride"));
      assert.equal(strideDirUsable(root), false);
      assert.equal(await report(), false);
      assert.equal(calls.length, 0);
      writeCache({ TASK_ID: "42", TASK_CLAIM_ID: "777" });
      recordCompletedClaim(root, { id: 42 });
      assert.deepEqual(readdirSync(elsewhere).sort(), [SESSION_KEY]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe("provenCompletionData", () => {
  const done = JSON.stringify({ data: { id: 42, identifier: "W42", needs_review: false } });

  it("returns .data of this call's own successful completion", () => {
    assert.deepEqual(provenCompletionData({ ownCandidates: [done] }), {
      id: 42,
      identifier: "W42",
      needs_review: false,
    });
    const wrapped = JSON.stringify({ stdout: done });
    assert.equal(provenCompletionData({ ownCandidates: [wrapped] })?.id, 42);
  });

  it("a 422, a truncated body or a claim payload proves nothing", () => {
    for (const raw of [
      '{"error":"validation_failed"}',
      done.slice(0, 20),
      JSON.stringify({ data: { id: 42, identifier: "W42", status: "in_progress" } }),
    ]) {
      assert.equal(provenCompletionData({ ownCandidates: [raw] }), null);
    }
  });
});
