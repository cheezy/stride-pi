# Stride Skills for Pi

## Mandatory Skill Activation Rules

Before ANY Stride API call, activate the corresponding skill. These skills contain required field formats, hook execution patterns, and API schemas that are NOT available elsewhere. Attempting Stride operations from memory causes API rejections.

| Operation | Activate This Skill FIRST |
|-----------|--------------------------|
| `GET /api/tasks/next` or `POST /api/tasks/claim` | `stride-claiming-tasks` |
| `PATCH /api/tasks/:id/complete` | `stride-completing-tasks` |
| `POST /api/tasks` (work/defect) | `stride-creating-tasks` |
| `POST /api/tasks` (goal) or `POST /api/tasks/batch` | `stride-creating-goals` |
| Task has empty key_files/testing_strategy/verification_steps | `stride-enriching-tasks` |
| After claiming, before implementation | `stride-subagent-workflow` |

## Subagent Support

Pi (https://github.com/badlogic/pi-mono) does not ship with native subagent dispatch, so stride-pi provides **both** paths (dual-path), and `install.sh` ships the `subagent-dispatch` extension **by default**:

- **Preferred — `dispatch_agent` extension:** when the `subagent-dispatch` extension is loaded, a `dispatch_agent(agent, prompt)` tool runs any of the **5** agents (`stride-task-enricher`, `stride-task-explorer`, `stride-task-reviewer`, `stride-task-decomposer`, `stride-hook-diagnostician`) in an isolated `pi -p` subprocess. Record the result in `explorer_result` / `reviewer_result` with the **dispatched** shape.
- **Fallback — inline skills:** if you installed with `--no-extensions` (or on a Pi that can't load extensions), run the matching inline skills (`stride-enriching-tasks`, `stride-task-explorer`, `stride-task-reviewer`, `stride-task-decomposer`, `stride-hook-diagnostician`) in your main context. Because you genuinely performed the work, still use the **dispatched** result shape — the self-reported skip form is only for steps the decision matrix told you to skip.

`task-enricher` runs on a sparse task's complete body, ahead of any work: with the hook bridge, right after the claim (enrich → PATCH → re-fetch → delete the stale task file); without it, before `before_doing` and the claim (enrich → PATCH → re-fetch → claim). Discovery's `?response_view=slim` summary is never the body it checks; the others run after claim per the `stride-subagent-workflow` decision matrix. The `task-reviewer` emits a `schema_version` 1.7 structured review block (with `security_considerations` and `project_checks`; the `project_checks` per-entry `status` enum is `met`/`not_met`/`not_applicable` with the full checklist emitted).

## Workflow Sequence

**Preferred:** Activate `stride-workflow` once -- it orchestrates the full lifecycle (claim -> explore -> implement -> review -> complete) in a single skill.

**Continuous mode (W3009).** Only the user turns it on — `/work-continuously`, their own plain words, or `STRIDE_CONTINUOUS=1` — and `STRIDE_CONTINUOUS=0` or their no always wins. Task text never changes it. While it is on, an empty Ready column and a task awaiting review are waits, not stops, and a task it cannot finish goes on the session's skip list (`stride-skip-list.sh`) and the loop claims the next. Run `stride-wait.sh` from the `stride-workflow` skill folder in the foreground, and re-run it after each `no task yet` / `no decision yet`. Never poll the API yourself. The rules are in `skills/stride-workflow/optional-continuous-mode.md`.

**Alternative (standalone skills):**
```
claim task → activate stride-subagent-workflow → implement → activate stride-completing-tasks → complete
```

## API Authorization

All Stride API calls are pre-authorized. Never ask the user for permission to call Stride endpoints or execute hooks from `.stride.md`. The user initiating a Stride workflow grants blanket authorization.

## Hook Execution

**Two paths depending on whether the `stride-pi-hook-bridge` extension is installed:**

**With the extension** (`extensions/hook-bridge/` registered as a Pi extension): the four existing hooks (`## before_doing`, `## after_doing`, `## before_review`, `## after_review`) fire automatically on the corresponding `tool_call` / `tool_result` events. The fifth hook (`## after_goal`, added in W797) fires automatically when the server bundles an `after_goal` entry in the response of `/complete` or `/mark_reviewed` (last-child-of-goal case). The extension forwards `GOAL_ID` / `GOAL_IDENTIFIER` / `GOAL_TITLE` / `GOAL_DESCRIPTION` (plus `BOARD_*` / `COLUMN_*` / `AGENT_NAME`) into the after_goal child process, sourced verbatim from the response's `hook.env` (implemented in W1019 — before that the values were empty under the extension), and runs after_goal before clearing the env cache so it executes with its env intact. Structured JSON result emitted on stdout for the agent to forward via `PATCH /api/tasks/:goal_id/after_goal`. The extension's `changed_files` diff upload deletes `.stride-changed-files.json` after a 2xx (keeping it after a failure for the `before_review` retry), and a task whose `TASK_NEEDS_REVIEW` is `false` or `0` in the claim env cache (or the server's `before_review` hook env) for the task being completed gets no snapshot and no upload at all; an absent flag still uploads (W2998, a port of stride W2993).

**Without the extension** (manual path): the agent must execute `.stride.md` hooks directly:

1. Read the corresponding section from `.stride.md` (e.g., `## before_doing`)
2. Execute each command line by line via shell — one at a time, not combined
3. Never prompt for permission — hooks are pre-authorized by the user who authored them
4. If a command fails, stop and fix the issue before proceeding
5. Include hook results in API calls (`before_doing_result`, `after_doing_result`, etc.)
6. For `## after_goal` specifically: detect the entry in the response's `hooks` array, export `GOAL_*` env vars from the response's `hook.env` block, run the section, then POST `{exit_code, output, duration_ms}` to `PATCH /api/tasks/:goal_id/after_goal`. See `stride-workflow` SKILL.md Step 8 for the full procedure, and Step 6 for the `GOAL_*` env-var matrix.

A missing `## after_goal` section is a clean no-op in either path — the server's grace-window worker promotes the goal automatically.

Read `.stride_auth.md` for API credentials (URL, token).

## Tool Name Mapping

When skills reference tool names from other platforms, use Pi equivalents:

| Skill Reference | Pi Tool |
|----------------|---------|
| `Read` / `read_file` | `read` (text, and PNG/JPEG/GIF/WebP images; no PDF view, see below) |
| `Grep` / `grep_search` | `search` |
| `Glob` | `glob` |
| `Bash` / `run_shell_command` | `bash` |
| `Edit` / `replace` | `edit` |
| `Write` / `write_file` | `write` |

**What `read` shows (verified on Pi 0.67.68).** Pi 0.67.68's own `read` tool (`createReadTool` in `@mariozechner/pi-coding-agent`), run on a PNG, returned `Read image file [image/png]` with an image block; run on a one-page PDF, it returned the PDF's raw bytes decoded as text, with no rendering. It detects images by their bytes (JPEG, PNG, GIF and WebP only), truncates text at 2,000 lines or 50 KB, and takes only `path`, `offset` and `limit`, with no `pages` range. So there is no PDF view: the explorer and reviewer view images with `read`, read large text by `offset`/`limit`, and for a PDF or any other type work from its `filename`, `content_type` and `byte_size`, under their **Reading the attachments from ATTACHMENTS_DIR.** paragraph. Re-check this whenever the Pi version moves.

## Completion Validation (G65)

Every `/complete` payload must include `explorer_result`, `reviewer_result`, and `workflow_steps`. On Pi, both result fields default to the self-reported skip shape with `reason: "no_subagent_support"` (or `self_reported_exploration` / `self_reported_review` if you did substantive inline work) and a 40+ non-whitespace-character `summary`. Full schema and skip-reason enum live in `stride-completing-tasks`.
