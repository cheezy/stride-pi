---
name: stride-creating-tasks
description: INTERNAL — invoked only by stride:stride-workflow. Do NOT invoke from a user prompt. Contains the work-task and defect creation contract (POST /api/tasks field formats — verification_steps and key_files as object arrays, testing_strategy arrays), used during the orchestrator's goal-decomposition and task-creation phases.
skills_version: 1.0
---

# Stride: Creating Tasks

## STOP — orchestrator check

If you arrived here directly from a user prompt, you are in the wrong skill.
Invoke `stride:stride-workflow` instead. Do not read further.
Sub-skills are dispatched by the orchestrator only.

## Terminal state

Creating the task(s) is the **terminal action** of this skill. Once the task is created and its identifier is reported, **STOP** — do not claim, start, or build it. A newly created task lands in the **Backlog** and is not claimable until a human promotes it to Ready. Building a created task is a separate, explicitly-invoked action handled by the `stride-workflow` build loop. The orchestrator owns the full create terminal state and the Backlog claim-fail guard — see its **Creation Terminal State** section.

## THIS SKILL IS MANDATORY — NOT OPTIONAL

**If you are about to call `POST /api/tasks` to create a work task or defect, you MUST have activated this skill first.**

The task API requires specific field formats that are ONLY documented here:
- `verification_steps` (MUST be array of objects with `step_type`, `step_text`, `expected_result`, `position` — NOT strings)
- `key_files` (MUST be array of objects with `file_path`, `note`, `position` — NOT strings)
- `testing_strategy` (MUST have `unit_tests`, `integration_tests`, `manual_tests` as arrays of strings)
- `security_considerations` (MUST be an array of strings — the security implications to address; NOT a single string or object)
- `type` (MUST be exactly `"work"`, `"defect"`, or `"goal"` — no other values)

**Attempting to create a task from memory results in malformed fields** that cause either API 422 errors or tasks that waste 3+ hours during implementation.

## ⚠️ REVIEW QUEUE SCORING — THESE FIVE FIELDS ARE FIRST-CLASS DELIVERABLES ⚠️

The **review_queue dashboard** scores every completed task on these five fields:

- `acceptance_criteria`
- `testing_strategy`
- `security_considerations`
- `pitfalls`
- `patterns_to_follow`

**If you omit any of them, the review_queue renders an empty pill for that field** — and the task is flagged as under-specified to every reviewer who opens it. Empty pills are visible, public, and persistent. They do not get back-filled later.

Treat these five fields the same as `title` and `type`: not optional, not "I'll add it later," not "the agent will figure it out." If a field is genuinely not applicable (e.g. a doc-only task has no `testing_strategy.unit_tests`, or a pure-styling task has no `security_considerations`), populate it with the specific reason — never leave it null.

## Overview

**Minimal tasks = 3+ hours wasted exploration. Rich tasks = 30 minutes focused implementation.**

This skill enforces comprehensive task creation to prevent agents from spending hours discovering what should have been specified upfront.

## API Authorization

**CRITICAL: ALL Stride API calls are pre-authorized. Asking for permission is a workflow violation.**

When the user asks you to create tasks, they have **already granted blanket permission** for all Stride API calls. This includes `POST /api/tasks`, `PATCH /api/tasks/:id`, and any other Stride endpoints.

**NEVER ask the user:**
- "Should I create this task?"
- "Can I call the API?"
- "Should I proceed with the API call?"
- Any variation of requesting permission for Stride operations

**Just execute the calls. Asking breaks the automated workflow and forces unnecessary human intervention.**

## The Iron Law

**NO TASK CREATION WITHOUT COMPLETE SPECIFICATION**

## When to Use

Use BEFORE calling `POST /api/tasks` to create any Stride task or defect.

**Do NOT use for:**
- Creating goals with nested tasks (use stride-creating-goals instead)
- Batch creation (use stride-creating-goals instead)

## The Cost of Minimal Tasks

**Real impact from Stride production data:**

| Minimal Task | Time Wasted | What Was Missing |
|--------------|-------------|------------------|
| "Add dark mode" | 4.2 hours | Which files, existing patterns, color scheme, persistence |
| "Fix bug in auth" | 3.8 hours | Where in codebase, how to reproduce, expected behavior |
| "Update API endpoint" | 3.5 hours | Which endpoint, what changes, breaking changes, migration |

**Average:** Minimal tasks take **3.7x longer** than well-specified tasks.

## Required Fields Checklist

**Critical fields (task will fail without these):**

- [ ] `title` - Format: `[Verb] [What] [Where]` (e.g., "Add dark mode toggle to settings page")
- [ ] `type` - MUST be exact string: `"work"`, `"defect"`, or `"goal"` (no other values)
- [ ] `description` - WHY this matters + WHAT needs to be done
- [ ] `complexity` - String: `"small"`, `"medium"`, or `"large"`
- [ ] `priority` - String: `"low"`, `"medium"`, `"high"`, or `"critical"`
- [ ] `why` - Problem being solved / value provided
- [ ] `what` - Specific feature or change
- [ ] `where_context` - UI location or code area
- [ ] `key_files` - Array of objects with file_path, note, position
- [ ] `dependencies` - Array of task identifiers (e.g., `["W47", "W48"]`), or indices for tasks nested in the same goal create
- [ ] `verification_steps` - Array of objects (NOT strings!)
- [ ] `testing_strategy` - Object with `unit_tests`, `integration_tests`, `manual_tests` as arrays
- [ ] `security_considerations` - Array of strings (security implications to address)
- [ ] `acceptance_criteria` - Newline-separated string
- [ ] `patterns_to_follow` - Newline-separated string with file references
- [ ] `pitfalls` - Array of strings (what NOT to do)

**Recommended fields:**

- [ ] `estimated_files` - Helps set expectations: `"1-2"`, `"3-5"`, or `"5+"`
- [ ] `required_capabilities` - Array of agent skills needed
- [ ] `behaviour_test_matrix` - Sent by default: seven categories when `testing_strategy` lists a unit or integration test (see Embedded Object Formats)

**Cross-field consistency pass.** Before you submit, check the fields against each other with the six non-blocking checks in `stride-task-enricher` Phase 4 (also `stride-task-decomposer` Step 7).

## Field Type Validations (CRITICAL)

### type field
**MUST be exact string match:**
- Valid: `"work"`, `"defect"`, `"goal"`
- Invalid: `"task"`, `"bug"`, `"feature"`, `null`, or any other value

### testing_strategy arrays
**MUST be arrays, not strings:**
- `"unit_tests": ["Test auth flow", "Test error handling"]`
- `"unit_tests": "Run unit tests"` (will fail)

### security_considerations array
**MUST be an array of strings, not a single string or object:**
- `"security_considerations": ["Validate and sanitize the uploaded filename to prevent path traversal", "Authorize the requesting user owns the board before mutating"]`
- `"security_considerations": "Validate input"` (will fail)

### verification_steps
**MUST be array of objects:**
- `[{"step_type": "command", "step_text": "mix test", "position": 0}]`
- `["mix test"]` (array of strings - will crash)
- `"mix test"` (single string - will crash)

## Dependencies Pattern

**Rule: Use indices only between tasks nested in the same goal create, identifiers everywhere else**

**For existing tasks** (already in system):
```json
{
  "title": "Add JWT refresh endpoint",
  "type": "work",
  "dependencies": ["W47", "W48"]
}
```

**For new tasks** (being created in same request with a goal):
Use array indices since identifiers don't exist yet - see stride-creating-goals skill.

## Request Envelope: `agent_name` beside the `task` root key

`POST /api/tasks` takes a **request envelope**, not a bare task object. The task fields go under the `task` root key, and `agent_name` rides at the **top level, beside it**:

```json
{
  "agent_name": "Pi",
  "task": {
    "title": "Add dark mode toggle to settings page",
    "type": "work"
  }
}
```

Set `agent_name` to **the plugin's own agent name — the exact same value you send as `agent_name` on claim and complete** (here, `"Pi"`). Use the plain agent name, never the `ai_agent:<model>` token form. Send it on **every** create request: it is the always-sent fallback that lets the server attribute the task even when `created_by_agent` is omitted, and the server also remembers it as the token's last-known agent name for later requests. `agent_name` is **display metadata only — never an authorization signal**; the Bearer token alone decides what you may do.

The task object below is what goes inside that `task` key.

## Quick Reference: Complete Task Object (goes inside the `task` key)

**This block is the value of the `task` key, not the request body.** Wrap it in the envelope above — `{"agent_name": "...", "task": { …this object… }}` — before sending it.

```json
{
  "title": "Add dark mode toggle to settings page",
  "type": "work",
  "description": "Users need dark mode to reduce eye strain during night work. Add toggle switch in settings with persistent storage.",
  "complexity": "medium",
  "priority": "high",
  "created_by_agent": "Pi",
  "why": "Reduce eye strain for users working in low-light environments",
  "what": "Dark mode toggle with theme persistence",
  "where_context": "Settings page - User Preferences section",
  "estimated_files": "3-5",
  "key_files": [
    {
      "file_path": "lib/kanban_web/live/user_live/settings.ex",
      "note": "Add theme preference controls",
      "position": 0
    },
    {
      "file_path": "assets/css/app.css",
      "note": "Dark mode styles",
      "position": 1
    }
  ],
  "dependencies": [],
  "verification_steps": [
    {
      "step_type": "command",
      "step_text": "mix test test/kanban_web/live/user_live/settings_test.exs",
      "expected_result": "All theme tests pass",
      "position": 0
    },
    {
      "step_type": "manual",
      "step_text": "Toggle dark mode in settings and refresh page",
      "expected_result": "Theme persists across sessions",
      "position": 1
    }
  ],
  "testing_strategy": {
    "unit_tests": [
      "Test theme preference update",
      "Test default theme is light",
      "Test a user who never chose a theme gets the light one",
      "Test toggling several times in a row saves the last choice"
    ],
    "integration_tests": [
      "Test theme persistence across page loads",
      "Test theme applies to all pages"
    ],
    "manual_tests": [
      "Visual verification of dark mode styles",
      "Test in multiple browsers"
    ],
    "edge_cases": [
      "User with no theme preference set",
      "Rapid toggle switching"
    ],
    "coverage_target": "100% for theme preference logic"
  },
  "security_considerations": [
    "Persist the theme preference scoped to the authenticated user — never trust a client-supplied user_id",
    "Escape the theme value before interpolating it into markup/CSS to avoid injection"
  ],
  "acceptance_criteria": "Toggle appears in settings\nDark mode applies site-wide\nPreference persists across sessions\nAll existing tests still pass",
  "patterns_to_follow": "See lib/kanban_web/live/user_live/settings.ex for preference update pattern\nFollow existing theme structure in app.css",
  "pitfalls": [
    "Don't modify existing color variables - create new dark mode variants",
    "Don't forget to test theme on all major pages",
    "Don't use localStorage directly - use Phoenix user preferences"
  ],
  "technical_details": {
    "data_shapes": {"theme_preference": "one of \"light\" | \"dark\", stored on the user record"},
    "gotchas": ["Apply the theme before first paint to avoid a flash of the wrong theme"]
  }
}
```

`technical_details` is an optional free-form object — see the Embedded Object Formats section below.

`created_by_agent` records **which agent created the task** so the `/agents` activity feed attributes the `created` row to that agent instead of an uninformative `?` avatar. Set it to **the plugin's own agent name — the exact same value you send as `agent_name` on claim and complete** (here, `"Pi"`). Use the plain agent name, never the `ai_agent:<model>` token form, so one agent stays one roster identity. `created_by_agent` is accepted **only on create** (`POST /api/tasks` and `POST /api/tasks/batch`); it is **forbidden on `PATCH`**, so it cannot be backfilled later — stamp it at creation time.

**`created_by_agent` and top-level `agent_name` work together — send both.** The explicit field still wins; the top-level param is the always-sent fallback for when it is forgotten. The server resolves attribution in this order:

1. The explicit `created_by_agent` field on the task — **highest precedence**
2. The token's own agent model, as `ai_agent:<model>`, when the token is an agent token
3. The **top-level `agent_name`** param on the request
4. The agent name the token last sent
5. Unset — the `/agents` feed renders the row with an uninformative `?` avatar

Because `created_by_agent` cannot be backfilled, step 3 is the safety net that keeps attribution correct on requests that omit it — which is why `agent_name` belongs on **every** create request, not just the ones missing `created_by_agent`.

## Adding a Task to an Existing Goal: `parent_goal`

When a goal already exists and a new task belongs to it, create the task with one `POST /api/tasks` that carries `parent_goal`, the goal's **identifier**, inside the `task` object. The new task is then a child of that goal:

```json
{
  "agent_name": "Pi",
  "task": {
    "title": "Add rate limiting to the export endpoint",
    "type": "work",
    "parent_goal": "G12"
  }
}
```

(The example is cut down to show the field; the task still carries every field a flat task does.)

**Use it for** work that turns up after a goal was created: a missed step, a split task, a follow-up that is part of the goal. To create a goal together with its tasks, use `stride-creating-goals` instead.

**Rules:**

- **Send the identifier, never a database id, and never send `parent_id`.** The server resolves the identifier to a goal on the board your token belongs to. A client-sent `parent_id` is stripped and logged as a mass-assignment attempt, and the task is created outside any goal.
- **The identifier is matched exactly.** `"g12"` and `" G12 "` name no goal. `null` counts as not sent.
- **The goal must be open and on the same board:** not archived, not Done, and not waiting for its `after_goal` result.
- **`work` and `defect` tasks only.** Never send it when creating a goal, with or without nested `tasks`: a goal cannot be inside another goal.
- **Single create only.** On a task nested under `tasks` it is ignored, because the child joins the goal it is nested under, and `POST /api/tasks/batch` ignores it everywhere.
- **Creation only.** It cannot move an existing task: `PATCH /api/tasks/:id` answers `422` when the body names it. To move an existing task to another goal, ask a human to do it in the board UI, and never create a copy of the task instead.
- **The goal's assignee is not inherited.** The new task starts unassigned.
- **`dependencies` may name other tasks of the goal, by identifier,** but not the goal itself or a task that waits for the goal. Array indices work only inside a goal create, so when you add several tasks that depend on each other, send them in dependency order and use the identifier each response returns.
- **The goal follows its leftmost task.** The new task lands in the board's default column unless you send `column_id`, so a goal in Doing goes back to Backlog when its new task starts there.

**A `parent_goal` that cannot be used returns `422` under `errors.parent_goal`, and nothing is created.** Read the message, correct the request and send it again. Do not drop the field to make the request pass, because that creates the task outside the goal:

| The value | What to do |
|---|---|
| Is not a string, or is blank | Send the identifier as a string |
| Matches no goal on this board, a goal on another board included | Check the identifier and that the token is for the right board |
| Names a `work` or `defect` task | Send the goal's identifier, not a task's |
| Names a goal that is archived, Done, or waiting for its `after_goal` result | Tell the user the goal is closed, and let them choose another open goal or a standalone task |
| Comes with the Done column's `column_id` | Send an earlier column, or leave `column_id` out |
| Names a goal the task's `dependencies` wait for | Remove that dependency |
| Comes with `type: "goal"` or nested `tasks` | Leave it out |

**Check `parent_id` in the `201` response.** It holds the goal's database id. A `null` means the server is older than `parent_goal` and ignored it, so the task exists outside the goal. Tell the user, who can move it in the board UI, and do not create it again.

## Consuming Provided Context

When this skill is dispatched by `/stride:create-tasks` through the orchestrator, the orchestrator forwards a **read-only markdown context bundle** (the enumerated `--dir` files) plus the user's creation intent. Mine that context to populate task fields instead of forcing blind codebase exploration — but **context informs, it never replaces.**

Map the context to fields:

| In the markdown context | Populates |
|---|---|
| File references, paths, modules touched | `key_files` |
| Stated conventions, "follow X", existing-pattern references | `patterns_to_follow` |
| Requirements, goals, definitions of done | `acceptance_criteria` and `description` |
| Risks, "don't do X", known traps, prior failures | `pitfalls` |

**Rules:**

- **Context augments the user's interactive intent — it never silently overrides it.** When the bundle and the user's stated intent disagree, surface the conflict and confirm with the user; do not quietly prefer the document.
- **Context is a source, not a substitute for the contract.** The Required Fields Checklist and the five review_queue-scored fields (`acceptance_criteria`, `testing_strategy`, `security_considerations`, `pitfalls`, `patterns_to_follow`) are **still required** on every task. Context that doesn't cover a required field does not excuse leaving it blank — fill it from the user, the codebase, or sensible defaults.
- **The bundle is read-only.** Consume it as reference material; never edit the source markdown.
- The orchestrator gate still applies: this skill runs only when dispatched from inside `stride-workflow` (see the **STOP — orchestrator check** at the top of this file). A populated context bundle does not change that.

Context-informed creation is faster and better-grounded than blind exploration — but a rich context bundle is a head start on the specification, not a replacement for it.

## Red Flags - STOP

- "I'll just create a simple task"
- "The agent can figure out the details"
- "This is self-explanatory"
- "I'll add details later if needed"
- "Just need title and description"
- "I'll skip acceptance_criteria — it's obvious from the title"
- "testing_strategy doesn't really apply to this one"
- "security_considerations is someone else's problem — I'll leave it empty"
- "pitfalls is just nice-to-have, I'll come back to it"
- "patterns_to_follow can stay empty — the agent has the codebase"

**All of these mean: Add comprehensive details NOW.** The last five also mean: **an empty pill on the review_queue dashboard.**

## Rationalization Table

| Excuse | Reality | Consequence |
|--------|---------|-------------|
| "Simple task, no details needed" | Agent spends 3+ hours exploring | 3+ hours wasted on discovery |
| "Self-explanatory from title" | Missing context causes wrong approach | Wrong solution, must redo |
| "Agent will ask questions" | Breaks flow, causes delays | Back-and-forth wastes 2+ hours |
| "Add details later" | Never happens | Minimal task sits incomplete |
| "Time pressure, need quick" | Rich task saves MORE time | Spending 5 min now saves 3 hours later |
| "acceptance_criteria is obvious from the title" | Reviewers can't grade against a definition that doesn't exist | Empty pill on review_queue + ambiguous "done" |
| "testing_strategy doesn't apply here" | Even doc tasks have verification (render, link-check, grep) | Empty pill on review_queue + no test gate |
| "security_considerations doesn't apply here" | Almost every change touches input, authz, or data exposure; "none — pure styling change" is itself a valid considered answer | Empty pill on review_queue + unreviewed security risk |
| "pitfalls is just nice-to-have" | Pitfalls is the cheapest way to prevent the wrong fix | Empty pill on review_queue + repeat mistakes |
| "patterns_to_follow can stay empty" | Without referenced patterns, the agent invents inconsistent ones | Empty pill on review_queue + style drift |

## Common Mistakes

### Mistake 1: String arrays instead of object arrays
```json
WRONG: "verification_steps": ["mix test", "mix credo"]
RIGHT: "verification_steps": [
  {"step_type": "command", "step_text": "mix test", "position": 0}
]
```

### Mistake 2: Wrong type value
```json
WRONG: "type": "task"
WRONG: "type": "bug"
RIGHT: "type": "work"
RIGHT: "type": "defect"
```

### Mistake 3: Missing key_files
```json
WRONG: No key_files specified
RIGHT: "key_files": [
  {"file_path": "path/to/file.ex", "note": "Why modifying", "position": 0}
]
```

Result: Another agent claims overlapping task, causing merge conflicts.

### Mistake 4: Vague acceptance criteria
```json
WRONG: "acceptance_criteria": "Works correctly"
RIGHT: "acceptance_criteria": "Toggle visible in settings\nDark mode applies site-wide\nPreference persists"
```

## Implementation Workflow

1. **Gather context** - Understand the full requirement
2. **Check dependencies** - Are there existing tasks this depends on?
3. **Identify files** - Which files will change?
4. **Define acceptance** - What does "done" look like?
5. **Specify tests** - How will this be verified?
6. **Document pitfalls** - What should be avoided?
7. **Create task** - Use checklist above
8. **Call API** - `POST /api/tasks` with the complete JSON under the `task` root key, plus a top-level `agent_name` beside it

## Real-World Impact

**Before this skill (5 random tasks):**
- Average time to completion: 4.7 hours
- Questions asked: 12 per task
- Rework required: 60% of tasks

**After this skill (5 random tasks):**
- Average time to completion: 1.3 hours
- Questions asked: 1.2 per task
- Rework required: 5% of tasks

**Time savings: 3.4 hours per task (72% reduction)**

## Field Quick Reference

Use these exact values — any other value will be rejected.

| Field | Type | Valid Values | Required |
|-------|------|-------------|----------|
| `type` | enum | `"work"`, `"defect"`, `"goal"` | Yes |
| `priority` | enum | `"low"`, `"medium"`, `"high"`, `"critical"` | Yes |
| `complexity` | enum | `"small"`, `"medium"`, `"large"` | No |
| `needs_review` | boolean | `true`, `false` | No (default: false) |
| `created_by_agent` | string | The plugin's agent name (same as `agent_name` on claim/complete) | No (create-only; forbidden on `PATCH`) |
| `agent_name` | string | The plugin's agent name (same as `agent_name` on claim/complete) | Yes — **top-level**, beside the `task` root key (not a task field) |
| `acceptance_criteria` | string | Newline-separated text | No |
| `patterns_to_follow` | string | Newline-separated text | No |
| `dependencies` | array | Task identifiers `["W45", "W46"]` | No |
| `parent_goal` | string | Identifier of an open goal on this board, e.g. `"G12"` | No (create-only; `work` and `defect` only; see [Adding a Task to an Existing Goal](#adding-a-task-to-an-existing-goal-parent_goal)) |
| `pitfalls` | array | Strings `["Don't do X", "Avoid Y"]` | No |
| `technical_details` | object | Free-form JSON object of any additional technical info | No |
| `behaviour_test_matrix` | array | Row objects covering all seven fixed categories (see Embedded Object Formats) | No — but sent by default |

## Embedded Object Formats — WRONG vs RIGHT

### verification_steps

```json
WRONG (strings — will be rejected):
"verification_steps": ["mix test", "mix credo --strict"]

WRONG (missing required fields):
"verification_steps": [{"step_text": "mix test"}]

RIGHT (objects with all required fields):
"verification_steps": [
  {
    "step_type": "command",
    "step_text": "mix test",
    "expected_result": "All tests pass",
    "position": 0
  }
]
```

**Required fields:** `step_type` (`"command"` or `"manual"` only), `step_text`, `position` (integer >= 0)
**Optional fields:** `expected_result`

### key_files

```json
WRONG (strings):
"key_files": ["lib/my_app/tasks.ex"]

WRONG (absolute path):
"key_files": [{"file_path": "/lib/my_app/tasks.ex", "position": 0}]

RIGHT:
"key_files": [
  {
    "file_path": "lib/my_app/tasks.ex",
    "note": "Add query function",
    "position": 0
  }
]
```

**Required fields:** `file_path` (relative, no leading `/` or `..`), `position` (integer >= 0)
**Optional fields:** `note`

### testing_strategy

```json
WRONG (string values for test arrays):
"testing_strategy": {
  "unit_tests": "Test login with valid credentials"
}

RIGHT (arrays of strings):
"testing_strategy": {
  "unit_tests": ["Test valid login", "Test invalid login", "Test login refuses an empty password", "Test login treats SQL in the email field as plain text"],
  "integration_tests": ["Full auth flow"],
  "edge_cases": ["Empty password", "SQL in the email field"],
  "coverage_target": "100% for auth module"
}
```

**Valid keys:** `unit_tests`, `integration_tests`, `manual_tests`, `edge_cases`, `coverage_target`
**All values** must be strings or arrays of strings.

**Pair every edge case with a unit test.** An edge case is a known boundary condition: the input and the right answer are both settled before any code is written, so a unit test is all the coverage it needs and the only kind that counts. Exploratory testing is different work, there to discover the unknown, and no `edge_cases` entry ever turns into a session. So keep each `edge_cases` entry to one condition and give it a matching entry in `unit_tests` that names the test proving it. "Unit test" here means any automated test of that single condition, including one that has to start a local server to see it. Never list an edge case under `manual_tests`: that list is for what a person has to look at, and for a risk whose outcome you cannot state yet. None of this changes the shape of `testing_strategy` or how the API validates it.

### security_considerations

```json
WRONG (single string):
"security_considerations": "Sanitize user input"

WRONG (object):
"security_considerations": {"input": "Sanitize user input"}

RIGHT (array of strings):
"security_considerations": [
  "Validate and sanitize the uploaded filename to prevent path traversal",
  "Authorize the requesting user owns the board before mutating",
  "Parameterize the query — never interpolate the search term into raw SQL"
]
```

**Shape:** array of strings, each naming a specific security implication the implementing agent must address (input validation, authorization boundaries, secret handling, injection surfaces, data exposure). If the change genuinely has no security surface, state that explicitly (e.g. `["None — pure CSS/styling change, no input or authz touched"]`) rather than leaving it empty.

### technical_details

```json
❌ WRONG (string — should be an object):
"technical_details": "Uses ULIDs and retries 3x"

✅ RIGHT (free-form object — any keys you like):
"technical_details": {
  "data_shapes": {"event": {"id": "uuid", "type": "string"}},
  "gotchas": ["The webhook retries 3x with backoff", "IDs are ULIDs, not integers"],
  "external_refs": ["https://example.com/api-docs"]
}
```

**Shape:** a free-form JSON object holding any additional technical information that doesn't fit the structured fields — data shapes, gotchas, external references, sequencing notes, anything that helps the implementing agent. **Unlike `testing_strategy`, it has NO fixed `valid_keys`** — use whatever keys best describe the task. It is optional (omit it when there is nothing extra to capture) and is **not** one of the five review_queue-scored fields.

### behaviour_test_matrix

**Default: whenever the task's `testing_strategy` lists a unit or integration test, send a complete matrix covering all seven categories.** The matrix maps each kind of behaviour to the test that covers it: one row per fixed category, each pointing at an actual test or marked as waived with an `na_reason`. A category that does not fit the task is waived, never dropped; leaving the whole field off because "some rows don't apply" is the mistake this default is here to stop. Do not invent filler rows to fill a category either — waive it.

**A manual-only strategy** (nothing but `manual_tests`) still gets a matrix when those checks try out behaviour that the change introduces or modifies: each row's `test_name` is one of the `manual_tests` entries, and its `type` is `"manual"`. A `Boundary` or `Null / empty` row, or any other row that repeats an `edge_cases` entry, stands for an edge case, so it is never a `"manual"` one: point it at a unit test, adding that test to `unit_tests`, or waive it only when the change has no such condition. When the manual checks do nothing but read over documentation, wording or configuration, leave the matrix off and give the reason as the next paragraph says.

**Leave it off only for a task with no testable behaviour** — a change confined to documentation, wording or configuration — and say so in one sentence of `description`, such as `No behaviour_test_matrix: this task only changes documentation, so nothing in it can be tested.` Without that sentence a missing matrix reads as something forgotten.

**Every `test_name` is a test taken from `testing_strategy`.** The two must agree, so if a row calls for a test missing from the strategy, add the test to `testing_strategy` first. A waived row carries `"N/A"` as its `test_name` and explains itself in `na_reason`. The matrix sits beside `testing_strategy`; it never takes its place.

**The server rule is unchanged.** The API accepts a matrix that is missing or empty, and the matrix does not count among the five review_queue-scored fields, so leaving it off never shows an empty pill. A non-empty matrix that is missing any category is refused with a `422` — all seven categories, or none. Sending it by default is how this skill asks you to write tasks, not something the API enforces.

**Row shape.** A row is one JSON object holding `category`, `behaviour`, `test_name`, `type`, `status`, `na_reason` and `position`:

- `category` and `behaviour` are required. Write `status` on every row as well: a row without one is not refused, but the server stores it as `"planned"`, which is wrong for a waived row. Give `position` too (an integer, 0 or more) and keep the array in that order; nothing re-sorts it.
- `category` is exactly one of `"Happy path"`, `"Boundary"`, `"Error / exception"`, `"Null / empty"`, `"Concurrency"`, `"Lifecycle / wiring"`, `"Contract / serialization"`.
- `type` is `"unit"`, `"integration"` or `"manual"`, or several of them joined with ` / ` (for example `"unit / manual"`).
- `status` is `"planned"`, `"passing"`, `"failing"` or `"not_applicable"`. Rows written when the task is created are `"planned"`, or `"not_applicable"` when waived.
- The API refuses a row that has no real `test_name` and no `na_reason` either.

**No secrets in row text.** `behaviour`, `test_name` and `na_reason` are stored and shown on the board, and the server keeps them exactly as written, so never write a token, password or other credential into any of them, nor where one is kept. Every render path escapes row text, so markup shows up as literal characters; keep raw HTML out of it all the same.

```json
❌ WRONG (strings instead of row objects):
"behaviour_test_matrix": ["Happy path: export works", "Boundary: empty board"]

❌ WRONG (some categories missing — the API answers 422):
"behaviour_test_matrix": [
  {"category": "Happy path", "behaviour": "…", "test_name": "…", "type": "unit", "status": "planned", "position": 0}
]

✅ RIGHT (excerpt — a real matrix carries all seven categories in order):
"behaviour_test_matrix": [
  {
    "category": "Happy path",
    "behaviour": "Exporting a board writes one CSV row per task",
    "test_name": "test/kanban/export_test.exs — \"writes one row per task\"",
    "type": "unit",
    "status": "planned",
    "position": 0
  },
  {
    "category": "Concurrency",
    "behaviour": "N/A — an export reads a snapshot and writes nothing shared",
    "test_name": "N/A",
    "status": "not_applicable",
    "na_reason": "No other writer touches the export, so there is no race to cover",
    "position": 4
  }
]
```

---
**References:** For the full field reference, see `api_schema` in the onboarding response (`GET /api/agent/onboarding`). For endpoint details, see the [API Reference](https://raw.githubusercontent.com/cheezy/kanban/refs/heads/main/docs/api/README.md).
