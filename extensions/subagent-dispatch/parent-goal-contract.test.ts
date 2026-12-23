/**
 * (W3318, a port of stride W3313) Pins how a task joins an existing goal:
 * stride-creating-tasks holds the parent_goal contract, the other skills point
 * to it, and the limits it does not lift (no reparenting, no DELETE) are still
 * stated. Each pinned phrase must occur exactly once in the text its test
 * reads, so a rule that is dropped or moved turns a test red. Text only:
 * whether the server or an agent follows it is not covered here.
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

/** The part of a file from the heading `start` up to the next `end`. */
function slice(rel: string, start: string, end: string): string {
  const text = read(rel);
  assert.equal(text.split(start).length - 1, 1, `${rel} should carry once: ${start}`);
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, `${rel}: nothing ends the section ${start}`);
  return text.slice(from, to);
}

function once(text: string, phrase: string): void {
  assert.equal(text.split(phrase).length - 1, 1, `expected exactly once: ${phrase}`);
}

const TASKS = "skills/stride-creating-tasks/SKILL.md";
const GOALS = "skills/stride-creating-goals/SKILL.md";
const ENRICHING = "skills/stride-enriching-tasks/SKILL.md";
const SUBAGENT = "skills/stride-subagent-workflow/SKILL.md";
const WORKFLOW = "skills/stride-workflow/SKILL.md";
const DECOMPOSERS = [
  "skills/stride-task-decomposer/SKILL.md",
  "extensions/subagent-dispatch/agents/stride-task-decomposer.md",
];

const contract = () => slice(TASKS, "## Adding a Task to an Existing Goal: `parent_goal`", "\n## ");
const limits = () => slice(WORKFLOW, "## API Notes & Limitations", "\n## ");
const branchA = () => slice(WORKFLOW, "### Branch A: Goal / Large Undecomposed Task", "\n### ");
const phase0 = () => slice(SUBAGENT, "## Phase 0: Decomposition", "\n## ");

describe("stride-creating-tasks holds the parent_goal contract (W3318)", () => {
  const RULES: Array<[string, string]> = [
    ["the identifier is sent, resolved on the token's board, and never parent_id", "**Send the identifier, never a database id, and never send `parent_id`.** The server resolves the identifier to a goal on the board your token belongs to."],
    ["only an open goal on the same board", "**The goal must be open and on the same board:** not archived, not Done, and not waiting for its `after_goal` result."],
    ["work and defect only, never on a goal create", "**`work` and `defect` tasks only.** Never send it when creating a goal"],
    ["the batch endpoint ignores it", "`POST /api/tasks/batch` ignores it everywhere."],
    ["it moves no existing task", "**Creation only.** It cannot move an existing task: `PATCH /api/tasks/:id` answers `422`"],
    ["moving an existing task stays a human's job", "To move an existing task to another goal, ask a human to do it in the board UI"],
    ["the assignee is not inherited", "**The goal's assignee is not inherited.**"],
    ["dependent new tasks use the returned identifiers", "send them in dependency order and use the identifier each response returns."],
    ["a refused value creates nothing", "returns `422` under `errors.parent_goal`, and nothing is created."],
    ["the field is not dropped to make the request pass", "Do not drop the field to make the request pass"],
    ["an older server's silent null is checked for", "**Check `parent_id` in the `201` response.**"],
    ["the example uses this port's agent name", '"agent_name": "Pi",'],
  ];

  for (const [name, rule] of RULES) {
    it(name, () => once(contract(), rule));
  }

  it("the 422 table has its seven cases", () => {
    assert.equal(contract().match(/^\| (Is|Matches|Names|Comes) /gm)?.length, 7);
  });

  it("the field table names parent_goal", () => {
    once(read(TASKS), "| `parent_goal` | string | Identifier of an open goal on this board");
  });

  it("the checklist and the dependency rule limit indices to one goal create", () => {
    once(read(TASKS), "or indices for tasks nested in the same goal create");
    once(read(TASKS), "**Rule: Use indices only between tasks nested in the same goal create, identifiers everywhere else**");
  });
});

describe("the other skills point to parent_goal (W3318)", () => {
  it("creating-goals asks first whether the goal exists", () => {
    const text = read(GOALS);
    once(text, "`POST /api/tasks` per task with `parent_goal` set to the goal's identifier, not a new goal");
    once(text, "it ignores `parent_goal`");
    once(text, "Does the goal already exist? Then stop here");
    once(text, "|- Goal already exists? -> POST /api/tasks per task with parent_goal, NOT a new goal");
  });

  it("creating-goals limits indices to one goal create", () => {
    const text = read(GOALS);
    once(text, "When creating tasks nested in the SAME goal create, use array indices");
    once(text, "A task added later with `parent_goal` uses identifiers instead");
    once(text, "|- Within one goal create -> Use indices [0, 1, 2]");
  });

  it("an enriched task gets the field before it is sent", () => {
    once(read(ENRICHING), "add `parent_goal` with the goal's identifier to the enriched fields before you send them");
  });

  it("decomposing an existing goal, or a task that has one, fills that goal", () => {
    once(phase0(), "send one `POST /api/tasks` per child with `parent_goal` set to the goal's identifier, in dependency order, replacing each array index in `dependencies` with the identifier the earlier response returned");
    once(phase0(), "A claimed task with a `parent_id` already has a goal, and its children join that goal");
    once(branchA(), "Existing goal (or the task's own): one `parent_goal` create per child (`stride-creating-tasks`), never a goal object, which makes a second goal");
  });

  it("the callers say whether the goal exists, and create the children themselves", () => {
    once(phase0(), "- Whether the goal already exists (a claimed goal, or a claimed task with a `parent_id`)");
    once(branchA(), "and whether the goal already exists; it returns the child tasks and creates nothing");
    once(read(WORKFLOW), "Decompose (agent or manual) --> Create the children (Branch A) --> Claim first child");
  });

  it("Phase 0 does not skip a goal of any size, or a large work or defect task", () => {
    once(phase0(), "without a 25+ hour estimate, unless the type is `goal`");
    once(phase0(), "(already at implementation level), unless it is `large` with no child tasks or has a 25+ hour estimate");
  });

  for (const rel of DECOMPOSERS) {
    it(`the decomposer keeps an existing goal whole and suggests no sub-goals: ${rel}`, () => {
      const text = read(rel);
      once(text, "The caller creates only the tasks, one at a time with `parent_goal`, and never sends the goal object");
      once(text, "the tasks one at a time when the goal already exists (Step 6)");
      once(text, "create separate goals; a goal cannot contain another goal");
      once(text, "tasks that belong to a goal that already exists all stay in it");
    });

    it(`the decomposer names a task already in the goal by identifier: ${rel}`, () => {
      const text = read(rel);
      once(text, "Array indices [0, 1, 2] for tasks in this output, existing identifiers for any other task");
      once(text, "including one already in the existing goal, using its identifier");
    });
  }
});

/** Every markdown file that gives an agent instructions, plus the docs. */
function markdown(): string[] {
  const out = ["README.md", "AGENTS.md"];
  for (const dir of ["skills", "prompts", "docs", "extensions/subagent-dispatch/agents"]) {
    for (const f of fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]) {
      if (f.endsWith(".md")) out.push(path.join(dir, f));
    }
  }
  return out;
}

describe("the limitations line and creating-tasks agree (W3318)", () => {
  it("the workflow allows joining a goal at creation only", () => {
    once(limits(), "**Tasks cannot be reparented, and there is no DELETE endpoint.**");
    once(limits(), "A new task can join an open goal at creation: send `parent_goal` (`stride-creating-tasks`), never `parent_id`.");
    once(limits(), "To move an existing task between goals or remove it, ask a human to do it in the board UI.");
  });

  const OLD = [
    "`parent_id` is creation-only",
    "cannot be added to an existing goal",
    "cannot add a task to an existing goal",
    "cannot attach a task to an existing goal",
    "create sub-goals",
    "Use indices for NEW tasks",
  ];

  for (const phrase of OLD) {
    it(`the old text is gone: ${phrase}`, () => {
      const found = markdown().filter((rel) => read(rel).toLowerCase().includes(phrase.toLowerCase()));
      assert.deepEqual(found, []);
    });
  }

  it("no example sends a parent_id key", () => {
    assert.deepEqual(markdown().filter((rel) => /"parent_id"\s*:/.test(read(rel))), []);
  });
});
