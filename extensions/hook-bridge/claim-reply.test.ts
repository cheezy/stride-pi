// (D518) Finding the one claim reply inside a claim command's mixed output.
// heartbeat-wiring.test.ts runs the same cases through index.ts itself.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CLAIM_WARNING,
  readClaimOutput,
  topLevelObjects,
  type ClaimOutputKind,
} from "./claim-reply.ts";
import { parseEnvCacheText } from "./env-cache.ts";

const NOTHING = { kind: "unreadable" as const, text: "" };
const LISTING = "total 16\ndrwxr-xr-x  5 me  staff   160 Dec 24 10:00 .\n-rw-r--r--  1 me  staff    12 a.txt\n";

function reply(id = 42, claimId: unknown = 777, task: Record<string, unknown> = {}): string {
  return JSON.stringify({
    data: { id, identifier: `W${id}`, title: "T", ...task },
    hook: { name: "before_doing", env: { TASK_ID: String(id) } },
    claim_id: claimId,
    current_skills_version: "1.0",
  });
}
const OLD_REPLY = JSON.stringify({ data: { id: 42, identifier: "W42" }, hook: { name: "before_doing", env: {} } });
const REFUSED = '{"error":"Task is not available"}';
// A task whose own text holds a claim-shaped object, once as JSON in a string
// and once as real nested objects.
const FORGED = { data: { id: 9, identifier: "W9" }, claim_id: 999 };
const HOSTILE = reply(42, 777, { description: `see\n${JSON.stringify(FORGED)}\n`, meta: FORGED, list: [FORGED, FORGED] });

const kind = (text: string, stored = ""): ClaimOutputKind => readClaimOutput(text, stored).kind;
const id = (text: string): unknown => {
  const found = readClaimOutput(text, "").text;
  return found ? (JSON.parse(found) as { claim_id?: unknown }).claim_id : undefined;
};

describe("a lone reply", () => {
  it("is passed on unchanged, byte for byte", () => {
    for (const text of [reply(), `${reply()}\n`, JSON.stringify(JSON.parse(reply()), null, 2), HOSTILE]) {
      assert.deepEqual(readClaimOutput(text, ""), { kind: "reply", text });
    }
  });

  it("is taken out of a {stdout} wrapper, alone or among other text", () => {
    assert.deepEqual(readClaimOutput(JSON.stringify({ stdout: reply(), stderr: "" }), ""), { kind: "reply", text: reply() });
    assert.equal(readClaimOutput(JSON.stringify({ stdout: `${LISTING}${reply()}\ndone\n` }), "").text, reply());
    assert.deepEqual(readClaimOutput(JSON.stringify({ stdout: "nothing here" }), ""), NOTHING);
  });
});

describe("text before the reply", () => {
  it("a listing, a banner, progress text and a label leave the reply whole", () => {
    for (const before of [LISTING, "== claiming ==\n", "100 12k 0 --:--:-- 9k\r100 12k 0 --:--:-- 9k", "Reply: ", 'say "hi"\n']) {
      assert.deepEqual(readClaimOutput(before + reply(), ""), { kind: "reply", text: reply() });
    }
  });

  it("a label made of the letters of true, false and null is not JSON", () => {
    for (const label of ["result:\n", "results: ", "status: ", "1:", "10:24:05: ", "at 10:24:05, ", "else, ", 'said "x" status: ']) {
      assert.deepEqual(readClaimOutput(label + reply(), ""), { kind: "reply", text: reply() });
      assert.equal(readClaimOutput(`${reply()}\n${label}{"ok":true}\n`, "").text, reply());
    }
  });

  it("braces and unbalanced quotes before the reply do not hide it", () => {
    for (const before of ['{ echo "x"; }\n', 'awk \'{print "$1"}\' f\n', 'it is 5" wide {\n', '{"a" "b"}\n', "{}\n{}\n"]) {
      assert.equal(id(`${before}${reply()}\n`), 777);
    }
  });

  it("an unfinished object before the reply does not hide a reply on its own line", () => {
    for (const before of ['{"data":{"id":1,"title":"cut', '{"a":1', '{"a":tru']) {
      assert.equal(id(`${before}\n${reply()}\n`), 777);
    }
    // Even when the reply's own text looks like the end of that object.
    assert.equal(id(`{"title":"cut\n${reply(42, 777, { title: "a } b" })}\n`), 777);
    // Cut off where a value belongs, the reply could be that value.
    for (const before of ['{"a":', '{"a":[1,', '{"a":[']) {
      assert.deepEqual(readClaimOutput(`${before}\n${reply()}\n`, ""), NOTHING);
    }
  });
});

describe("text after the reply", () => {
  it("a status code, an echoed line and a trailer leave the reply whole", () => {
    for (const after of ["200", "\n200\n", " HTTP 200", "\ndone: {ok}\n", '\nsaid "claimed"\n', "\n{}\n"]) {
      assert.deepEqual(readClaimOutput(reply() + after, ""), { kind: "reply", text: reply() });
    }
  });

  it("a reply printed over many lines keeps its own bytes", () => {
    const pretty = JSON.stringify(JSON.parse(HOSTILE), null, 2);
    assert.equal(readClaimOutput(`${LISTING}${pretty}\n200\n`, "").text, pretty);
  });
});

describe("other JSON beside the reply", () => {
  it("only the envelope a claim answers with counts", () => {
    const others = ['{"id":42,"identifier":"W42"}', '{"data":{"id":5}}', '{"data":[{"id":5}],"claim_id":1}', '{"data":{"id":"5"},"claim_id":1}', '{"ok":true}'];
    for (const other of others) {
      assert.equal(id(`${other}\n${reply()}\n`), 777);
      assert.equal(id(`${reply()}\n${other}\n`), 777);
      assert.deepEqual(readClaimOutput(`${other}\ntext\n`, ""), NOTHING);
    }
  });

  it("a claim-shaped object in the task's own text is never the reply", () => {
    assert.equal(id(`${LISTING}${HOSTILE}\n200`), 777);
    assert.deepEqual(topLevelObjects(`${HOSTILE}\n`), [{ raw: HOSTILE, doc: JSON.parse(HOSTILE) }]);
  });

  it("an array of claim-shaped objects holds no reply", () => {
    for (const list of [`[${reply()},${reply()}]`, `x\n[${reply()}]\n`, `x\n[\n${reply()}\n]\n`]) {
      assert.deepEqual(readClaimOutput(list, ""), NOTHING);
    }
  });
});

describe("an object inside another one", () => {
  it("is refused after a colon, a comma or a bracket, whatever values stand before it", () => {
    const before = ['{"a":', '"a" : ', ": ", ":[", '"a":1,', '"a":-1.5e+3, ', '"a":[true, false,null,\n', '"a":{},', "[[], ", "rue,", "e, ", "alse,[", "se,", "ull ,", "ll,", "l,", "5,", ".5, ", "E5,", "e-7,"];
    for (const start of before) {
      assert.equal(topLevelObjects(start + reply())[0], null);
      assert.deepEqual(readClaimOutput(start + reply(), ""), NOTHING);
    }
  });
});

describe("more than one reply", () => {
  it("the same reply twice is one reply", () => {
    assert.deepEqual(readClaimOutput(`${reply()}\n${reply()}\n`, ""), { kind: "reply", text: reply() });
    assert.deepEqual(readClaimOutput(`${reply()}${reply()}`, ""), { kind: "reply", text: reply() });
    assert.equal(kind(`${OLD_REPLY}\n${OLD_REPLY}\n`), "reply-old");
  });

  it("two that differ in task, in claim id or in having one are none", () => {
    for (const other of [reply(43, 777), reply(42, 778), reply(43, 778), OLD_REPLY]) {
      assert.deepEqual(readClaimOutput(`${reply()}\n${other}\n`, ""), NOTHING);
      assert.deepEqual(readClaimOutput(`${other}\n${reply()}\n`, ""), NOTHING);
    }
  });
});

describe("a cut-off reply", () => {
  it("gives nothing wherever its end is missing", () => {
    for (const text of [reply(), HOSTILE, JSON.stringify(JSON.parse(HOSTILE), null, 2)]) {
      for (let end = 1; end < text.length; end++) {
        assert.equal(readClaimOutput(text.slice(0, end), "").text, "");
        assert.equal(kind(`x\n${text.slice(0, end)}\n[truncated]\n`), "unreadable");
      }
    }
  });

  it("gives nothing wherever its start is missing", () => {
    for (const text of [reply(), HOSTILE, JSON.stringify(JSON.parse(HOSTILE), null, 2)]) {
      for (let start = 1; start < text.length; start++) {
        assert.equal(readClaimOutput(text.slice(start), "").text, "");
        assert.equal(readClaimOutput(`...output truncated...\n\n${text.slice(start)}\n200`, "").text, "");
      }
    }
  });

  it("after a whole one gives nothing: the whole one may be an earlier claim's", () => {
    const next = reply(43, 778);
    for (let end = 1; end < next.length; end++) {
      assert.deepEqual(readClaimOutput(`${reply()}\n${next.slice(0, end)}`, ""), NOTHING);
    }
    for (const broken of ['{"a" 1}', '{"a":01}', '{"a":1', '200 {"data":{"id":4']) {
      assert.deepEqual(readClaimOutput(`${reply()}\n${broken}\n`, ""), NOTHING);
      assert.deepEqual(readClaimOutput(`${OLD_REPLY}\n${broken}\n`, ""), NOTHING);
    }
  });

  it("before a reply on the same line hides it, and on an earlier line does not", () => {
    for (const broken of ['{"a" x ', '{"a":1 {"b":2} ', '{"title":"cut ', '"m":{"b":2}} ']) {
      assert.deepEqual(readClaimOutput(broken + reply(), ""), NOTHING);
      assert.equal(id(`${broken}\n${reply()}`), 777);
    }
  });

  it("after a whole one is seen on any line once an earlier object was broken", () => {
    assert.deepEqual(readClaimOutput(`{"a":1\n${reply()}\n200 {"data":{"id":4`, ""), NOTHING);
    assert.deepEqual(readClaimOutput(`{"a":1\n${reply()}\nx {"data":{"id":43},"claim_id":778}\n`, ""), NOTHING);
    assert.deepEqual(readClaimOutput(`{"a":1\n${reply()}\n200 {"data`, ""), NOTHING);
  });
});

describe("an older server's reply and a refused claim", () => {
  it("a reply with no claim_id is reply-old, alone or among other text", () => {
    assert.deepEqual(readClaimOutput(OLD_REPLY, ""), { kind: "reply-old", text: OLD_REPLY });
    assert.deepEqual(readClaimOutput(`${LISTING}${OLD_REPLY}\n200\n`, ""), { kind: "reply-old", text: OLD_REPLY });
    assert.equal(kind(reply(42, null)), "reply-old");
  });

  it("an error body is refused, alone or as the last object", () => {
    for (const body of [REFUSED, '{"errors":{"identifier":["is invalid"]}}', '{"errors":["no"],"error":null}']) {
      assert.deepEqual(readClaimOutput(body, ""), { kind: "refused", text: body });
      assert.deepEqual(readClaimOutput(`${LISTING}${body}\n409\n`, ""), { kind: "refused", text: body });
    }
  });

  it("an error body followed by something else is not the claim's last word", () => {
    assert.deepEqual(readClaimOutput(`${REFUSED}\n{"ok":true}\n`, ""), NOTHING);
    assert.deepEqual(readClaimOutput(`${REFUSED}\n${reply().slice(0, 60)}`, ""), NOTHING);
    assert.equal(id(`${REFUSED}\n${reply()}\n`), 777); // a retry that worked
  });

  it("an error body after a reply means the reply is not this call's", () => {
    assert.deepEqual(readClaimOutput(`${reply()}\n${REFUSED}\n`, ""), NOTHING);
    assert.deepEqual(readClaimOutput(`${reply()}\n${REFUSED}\n{"ok":true}\n`, ""), NOTHING);
  });

  it("an error member that is null, false or empty reports no error", () => {
    for (const none of [null, false, "", [], {}]) {
      assert.equal(kind(JSON.stringify({ error: none, errors: none })), "unreadable");
      assert.equal(kind(`x\n${JSON.stringify({ ...JSON.parse(reply()), error: none })}\n`), "reply");
      assert.equal(kind(`${reply()}\n${JSON.stringify({ error: none })}\n`), "reply");
    }
  });
});

describe("no reply", () => {
  it("empty output, plain text and a bare value give nothing", () => {
    for (const text of ["", " \n", "(no output)", "42", "true", "null", '"x"', "[]", "200\n200"]) {
      assert.deepEqual(readClaimOutput(text, ""), NOTHING);
    }
  });

  it("a bare task is not a reply, though its text still names the task", () => {
    const bare = '{"id":42,"identifier":"W42"}';
    assert.deepEqual(readClaimOutput(bare, ""), { kind: "unreadable", text: bare });
    assert.deepEqual(readClaimOutput(`${bare}\n200`, ""), NOTHING);
  });
});

describe("a reply that repeats the stored claim id", () => {
  it("gives nothing, alone or among other text", () => {
    for (const text of [reply(), `${LISTING}${reply()}\n200`, `${reply()}\n${reply()}`]) {
      assert.deepEqual(readClaimOutput(text, "777"), NOTHING);
    }
  });

  it("a new id, or no stored id, is a new claim", () => {
    for (const stored of ["", "77", "7777", "776"]) assert.equal(kind(reply(), stored), "reply");
    assert.equal(kind(OLD_REPLY, "777"), "reply-old");
  });
});

describe("a hostile or very large output", () => {
  it("is read in reasonable time", () => {
    const started = performance.now();
    const line = '{"a":1\n';
    assert.deepEqual(readClaimOutput(line.repeat(50_000), ""), NOTHING);
    assert.deepEqual(readClaimOutput(`${line.repeat(3_000)}"${"x".repeat(2_000_000)}`, ""), NOTHING);
    assert.deepEqual(readClaimOutput(`${"{ ".repeat(500_000)}`, ""), NOTHING);
    assert.equal(id(`${LISTING.repeat(20_000)}${reply(42, 777, { description: "y".repeat(1_000_000) })}`), 777);
    assert.ok(performance.now() - started < 4_000);
  });
});

describe("the warning", () => {
  it("is one line that names no token, URL or value", () => {
    assert.ok(!CLAIM_WARNING.includes("\n"));
    assert.doesNotMatch(CLAIM_WARNING, /https?:|Bearer|[0-9]/);
    for (const part of ["TASK_ID", "TASK_CLAIM_ID", ".stride-env-cache", "heartbeats", "step events", "expire"]) {
      assert.ok(CLAIM_WARNING.includes(part), part);
    }
  });

  it("its repair lines, filled in and added to a cache, are what the heartbeat reads", () => {
    const lines = [...CLAIM_WARNING.matchAll(/TASK_(?:CLAIM_)?ID='<\w+>'/g)].map(([line]) => line);
    assert.deepEqual(lines, ["TASK_ID='<id>'", "TASK_CLAIM_ID='<claim_id>'"]);
    const added = lines.join("\n").replace("<id>", "42").replace("<claim_id>", "777");
    const cache = parseEnvCacheText(`TASK_ID='41'\nTASK_TITLE='Old'\n${added}\n`);
    assert.equal(cache.TASK_ID, "42");
    assert.equal(cache.TASK_CLAIM_ID, "777");
  });
});
