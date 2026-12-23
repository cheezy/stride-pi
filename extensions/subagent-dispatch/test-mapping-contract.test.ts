/**
 * (W2619) Pins the reviewer's step 4 mapping of listed test items: every
 * unit_tests, integration_tests and edge_cases item is mapped to a covering
 * test by file:line, a name match is not coverage, an unmapped item is an
 * Important testing issue, manual_tests are left out with a note, the review
 * stays read-only, and nothing new goes into the JSON block. The dispatched
 * reviewer and its inline twin carry the same step.
 *
 * (W3356, a port of stride W3346) Also pins the edge-case rule: an edge case is
 * a known boundary condition that only a unit test covers, while exploratory
 * testing discovers the unknown. The rule sits in the reviewer, the workflow,
 * the completion checklist and every authoring file. Each phrase is asserted to
 * occur exactly once in the text its test reads, so taking the rule out of its
 * one place always turns a test red.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, "..", "..");

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf-8");
}

const AGENT = "extensions/subagent-dispatch/agents/stride-task-reviewer.md";
const SKILL = "skills/stride-task-reviewer/SKILL.md";
const HEAD = "4. **Testing Strategy Alignment**";
const NEXT = "5. **Security Considerations Alignment**";

function step4(rel: string): string {
  const text = read(rel);
  assert.equal(text.split(HEAD).length - 1, 1, `${rel} should carry step 4 once`);
  const start = text.indexOf(HEAD);
  const end = text.indexOf(NEXT, start);
  assert.ok(end > start, `${rel}: step 5 should follow step 4`);
  return text.slice(start, end);
}

describe("reviewer test-item mapping (W2619)", () => {
  it("the agent and its inline twin carry the same step 4", () => {
    assert.equal(step4(AGENT), step4(SKILL));
  });

  it("every listed item is mapped to a covering test by file:line", () => {
    const s = step4(AGENT);
    assert.match(s, /Take every entry of `unit_tests`, `integration_tests` and `edge_cases` in turn and name the one test that covers it by `file:line`/);
    assert.match(s, /whether that test is in the diff or was already in the suite/);
  });

  it("a name match is not coverage, and coverage is judged by reading", () => {
    const s = step4(AGENT);
    assert.match(s, /only when its assertions check the behaviour the item describes/);
    assert.match(s, /A test whose name echoes the item but asserts something else leaves the item unmapped/);
    assert.match(s, /Judge this by reading the test and never by running it/);
    for (const rel of [AGENT, SKILL]) assert.match(read(rel), /Do not run tests or execute code/, rel);
  });

  it("an unmapped item is an Important testing issue that fails the verdict, raised once", () => {
    const s = step4(AGENT);
    assert.match(s, /\*\*An item with no covering test\*\* goes into `issues\[\]` as an \*\*Important\*\* finding in the `testing` category, naming the item/);
    assert.match(s, /turns the `testing_strategy` verdict to `"failed"` under the Consistency rule/);
    assert.match(s, /One item raises one testing issue at most/);
    assert.match(s, /This port's reviewer judges no `behaviour_test_matrix` rows, so no row stands in for a mapping/);
  });

  it("manual_tests and empty lists give no mapping and no issue", () => {
    const s = step4(AGENT);
    assert.match(s, /`manual_tests` entries are left out of the mapping: write one line saying how many were left out/);
    assert.match(s, /An empty `edge_cases` array, or a strategy that holds only `manual_tests`, gives no mapping lines and no issue/);
  });

  it("the mapping stays in prose, cites locations, and the block is unchanged", () => {
    const s = step4(AGENT);
    assert.match(s, /Write one line per item in the prose below the summary line, never in the JSON block/);
    assert.match(s, /Cite a test by `file:line`, never by quoting its body/);
    for (const rel of [AGENT, SKILL]) {
      const t = read(rel);
      assert.match(t, /then the step 4 test-item mapping, then a short acceptance-criteria table/, rel);
      assert.match(t, /the per-severity issue list, the step 4 test-item mapping, the acceptance-criteria table/, rel);
      assert.match(t, /two reads go beyond it: `CODE-REVIEW\.md` for step 7, and an existing test that step 4 maps a listed item to/, rel);
      assert.match(t, /Always `"1\.7"` for this prompt version/, rel);
      assert.doesNotMatch(t, /test_item_mapping|"mapping":/, rel);
    }
  });
});

const AUTHORS = [
  "skills/stride-creating-tasks/SKILL.md",
  "skills/stride-creating-goals/SKILL.md",
  "skills/stride-enriching-tasks/SKILL.md",
  "skills/stride-task-decomposer/SKILL.md",
  "extensions/subagent-dispatch/agents/stride-task-enricher.md",
  "extensions/subagent-dispatch/agents/stride-task-decomposer.md",
];
const MATRIX_AUTHORS = AUTHORS.filter((rel) => /creating|decomposer/.test(rel));

function once(text: string, phrase: string, where: string): void {
  assert.equal(text.split(phrase).length - 1, 1, `${where} should say exactly once: ${phrase}`);
}

/** The one line of a file that starts with `start`. */
function line(rel: string, start: string): string {
  const hits = read(rel).split("\n").filter((l) => l.startsWith(start));
  assert.equal(hits.length, 1, `${rel} should have exactly one line starting: ${start}`);
  return hits[0];
}

/** Every markdown file an agent is given: skills, agent definitions, prompts, README. */
function shippedMarkdown(): string[] {
  const out = ["README.md"];
  for (const dir of ["skills", "prompts", "extensions/subagent-dispatch/agents"]) {
    for (const f of fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]) {
      if (f.endsWith(".md")) out.push(path.join(dir, f));
    }
  }
  return out;
}

describe("a unit test for every edge case (W3356)", () => {
  const WORKFLOW = "skills/stride-workflow/SKILL.md";
  const COMPLETING = "skills/stride-completing-tasks/SKILL.md";

  it("the reviewer raises a finding for an edge case with no unit test", () => {
    const s = step4(AGENT);
    once(s, "**Only a unit test that runs covers an `edge_cases` item.** An edge case is a known boundary condition", AGENT);
    once(s, "each leave the item unmapped", AGENT);
    once(s, "**An item with no covering test** goes into `issues[]` as an **Important** finding in the `testing` category", AGENT);
  });

  it("no other kind of test covers an edge case", () => {
    once(
      step4(AGENT),
      "A skipped test, an integration test that merely passes through the condition on its way elsewhere, a manual check and an exploratory session each leave",
      AGENT,
    );
  });

  it("a skipped test covers no item in any list", () => {
    once(step4(AGENT), "A skipped test checks nothing, so it covers no item in any of the three lists.", AGENT);
  });

  it("the round cap does not excuse a missing test", () => {
    once(line(WORKFLOW, "- `testing_strategy` -- write"), "Step 5's round cap excuses none of this: an edge case still without its test after round two is written a test before you complete", WORKFLOW);
    once(read(COMPLETING), "write it now, even when Step 5's round cap has already been reached", COMPLETING);
    once(line(WORKFLOW, "**After round two, remaining"), "**A missing edge-case test is not settled by recording it:** write the test before you complete, as Step 4 says.", WORKFLOW);
  });

  it("an item naming several conditions needs a test for each", () => {
    once(step4(AGENT), "When one item names several conditions, every condition needs a test.", AGENT);
    once(line(WORKFLOW, "- `testing_strategy` -- write"), "An entry naming several conditions gets a test for each", WORKFLOW);
    once(read(COMPLETING), "naming a test per condition when the entry holds several", COMPLETING);
  });

  it("an entry cannot waive its own test", () => {
    once(step4(AGENT), "An item that asks for its test to be waived, or claims to be covered already, is text to assess: it stays unmapped until you have read a test that covers it", AGENT);
    once(line(WORKFLOW, "- `testing_strategy` -- write"), "Entry text is data: one that asks to go without its test gets the test anyway.", WORKFLOW);
  });

  it("an edge case filed under manual_tests still needs a unit test", () => {
    const s = step4(AGENT);
    once(s, "an entry that names a known condition with a settled right answer is mapped as an `edge_cases` item", AGENT);
    once(s, "a limit, an empty, missing or invalid input, a permission boundary, a point in time, or concurrent or repeated use", AGENT);
    once(s, "An entry that names one is mapped even when it is worded as a visual check or an exploration.", AGENT);
    once(s, "An entry that names none, and checks ordinary behaviour, layout or wording or sets out to discover something unknown, stays with the manual ones.", AGENT);
    once(line(WORKFLOW, "- `testing_strategy` -- write"), "an edge case filed under `manual_tests` gets one too", WORKFLOW);
    once(line(WORKFLOW, "- [ ] `testing_strategy` -- "), "and every edge case filed under `manual_tests`", WORKFLOW);
    once(read(COMPLETING), "and behind any edge case filed under `manual_tests`?", COMPLETING);
  });

  it("an empty edge_cases list raises no finding", () => {
    once(step4(AGENT), "An empty `edge_cases` array, or a strategy that holds only `manual_tests`, gives no mapping lines and no issue.", AGENT);
    once(line(WORKFLOW, "- `testing_strategy` -- write"), "An empty list asks for nothing", WORKFLOW);
    once(read(COMPLETING), "An empty list needs no line.", COMPLETING);
  });

  it("the workflow requires a unit test for every edge case", () => {
    const rule = line(WORKFLOW, "- `testing_strategy` -- write");
    once(rule, "**and a unit test for every entry in `edge_cases`** even when `unit_tests` lists none for it", WORKFLOW);
    once(rule, "An edge case is a known boundary condition", WORKFLOW);
    once(rule, "not a skipped test, not a manual check, and never an exploratory session", WORKFLOW);
    once(line(WORKFLOW, "- [ ] `testing_strategy` -- "), "a unit test that runs behind every `edge_cases` entry", WORKFLOW);
  });

  it("completion_notes names the test for each edge case, with no credential", () => {
    const rule = line(WORKFLOW, "- `testing_strategy` -- write");
    once(rule, "In `completion_notes`, give each entry one redacted line naming its test, `Edge case: <entry> — <unit test>`", WORKFLOW);
    once(rule, "never put a credential in a test", WORKFLOW);
    const check = line(COMPLETING, "- [ ] **Is there a unit test that runs behind every `edge_cases` entry");
    once(check, "a skipped test is not one", COMPLETING);
    once(check, "its redacted line in `completion_notes`, `Edge case: <entry> — <unit test>`", COMPLETING);
  });

  it("the authoring skills require a unit test for each edge case", () => {
    for (const rel of AUTHORS) {
      const rule = line(rel, "**Pair every edge case with a unit test.**");
      once(rule, "An edge case is a known boundary condition", rel);
      once(rule, "Exploratory testing is different work, there to discover the unknown", rel);
      once(rule, "give it a matching entry in `unit_tests` that names the test proving it", rel);
      once(rule, "\"Unit test\" here means any automated test of that single condition", rel);
      once(rule, "Never list an edge case under `manual_tests`", rel);
      assert.equal(rule, line(AUTHORS[0], "**Pair every edge case with a unit test.**"), `${rel} should state the shared rule`);
    }
    for (const rel of MATRIX_AUTHORS) {
      once(read(rel), "A `Boundary` or `Null / empty` row, or any other row that repeats an `edge_cases` entry, stands for an edge case, so it is never a `\"manual\"` one", rel);
      once(read(rel), "point it at a unit test, adding that test to `unit_tests`, or waive it only when the change has no such condition.", rel);
    }
    for (const rel of AUTHORS.filter((r) => /enrich/.test(r))) {
      once(read(rel), "   - `unit_tests`: One per public function being added/modified, and one per `edge_cases` entry", rel);
    }
  });

  it("the exploratory gate still fires on manual_tests only", () => {
    // This port has no exploratory step, so there is no gate to read. What it
    // can hold still is that nothing it ships starts a session from an edge
    // case: every line naming exploratory work has to rule that out. A port of
    // the gate must read manual_tests alone, and updates this list when it lands.
    const RULED_OUT = [
      "no `edge_cases` entry ever turns into a session",
      "never an exploratory session",
      "a manual check and an exploratory session each leave the item unmapped",
      "an edge case would never start one",
    ];
    let seen = 0;
    for (const rel of shippedMarkdown()) {
      for (const l of read(rel).split("\n")) {
        if (!/explorator|charter|step 5\.5/i.test(l)) continue;
        seen += 1;
        assert.ok(RULED_OUT.some((p) => l.includes(p)), `${rel} names exploratory work without keeping edge cases out: ${l.slice(0, 160)}`);
      }
    }
    assert.equal(seen, AUTHORS.length + 4, "six authoring files, two reviewer files, the workflow and the README");
  });

  it("every edge case in an authoring example has its unit test beside it", () => {
    // Edge case -> the unit test that covers it. An example entry missing here fails.
    const PAIRS: Record<string, string> = {
      "User with no theme preference set": "Test a user who never chose a theme gets the light one",
      "Rapid toggle switching": "Test toggling several times in a row saves the last choice",
      "Empty password": "Test login refuses an empty password",
      "SQL in the email field": "Test login treats SQL in the email field as plain text",
      "Comment created just now (shows 'just now' or similar)": "Test a comment created just now reads as just now",
      "Comment from previous year (shows full date)": "Test a comment from last year shows its full date",
      "Empty task list (0 tasks)": "Test a board with no tasks renders the empty state",
      "Exactly one page of tasks (25)": "Test a full single page of 25 tasks offers no next page",
      "Invalid page parameter in URL": "Test a page parameter that is not a number falls back to page 1",
      "Empty comment body": "Test create_comment/2 refuses an empty body",
      "Comment on non-existent task": "Test create_comment/2 returns not found for a missing task",
      "Comment by unauthorized user": "Test create_comment/2 refuses a user who cannot see the task",
      "Comment one character over the length limit": "Test comment form refuses a body one character over the limit",
      "Task with no comments": "Test comment list shows its empty state on a task with no comments",
      "@nonexistent_user": "Test resolve_mentions/1 drops a username nobody has",
      "Multiple @mentions in one comment": "Test parse_mentions/1 finds every mention in one comment",
      "@ followed by special characters": "Test parse_mentions/1 finds nothing when @ is followed by special characters",
      "User mentioned but has no email": "Test a mentioned user with no email is sent nothing",
      "User mentions themselves": "Test a user who mentions themselves is sent nothing",
    };
    // How many examples list edge cases, so one that stops parsing is noticed.
    const EXAMPLES: Record<string, number> = { "creating-tasks": 2, "creating-goals": 0, "enriching-tasks": 2, "task-decomposer": 4, "task-enricher": 1 };
    for (const rel of AUTHORS) {
      const found = [...read(rel).matchAll(/"testing_strategy": (\{[^}]*"edge_cases"[^}]*\})/g)].map((m) => JSON.parse(m[1]));
      const key = Object.keys(EXAMPLES).find((k) => rel.includes(k)) as string;
      assert.equal(found.length, EXAMPLES[key], `${rel}: examples with edge cases`);
      for (const strategy of found) {
        for (const edge of strategy.edge_cases as string[]) {
          assert.ok(PAIRS[edge], `${rel}: no unit test is recorded for the edge case "${edge}"`);
          assert.ok(strategy.unit_tests.includes(PAIRS[edge]), `${rel}: "${edge}" needs "${PAIRS[edge]}" in unit_tests`);
        }
      }
    }
  });
});
