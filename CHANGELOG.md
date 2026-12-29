# Changelog

All notable changes to the Stride extension for Pi Coding Agent will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Release record — tags without a GitHub release

*This is a record-keeping note, not a release. It describes no change to this plugin and carries no version.*

A fleet-wide audit found **3 tags** in this repository that are tagged and pushed but have no corresponding GitHub release. **The gap is accepted and will not be backfilled.** It is recorded here so the next release engineer does not rediscover and re-litigate it:

- `v0.2.0` — 2026-05-08
- `v0.3.0` — 2026-05-17
- `v0.4.0` — 2026-05-19

Why accepted rather than backfilled:

- **Nothing resolved through these releases.** A GitHub release is a human-readable record, not a resolution mechanism — nothing installs *through* one. The missing releases cost nothing at the time and cost nothing now.
- **Backfilling would be worse than the gap.** A release created today against a commit from April or May would be dated today, and would manufacture a record for a state no user ever resolved through — misrepresenting the very history it claims to document.
- **The convention itself is unchanged.** These are omissions from a few release cycles, not a policy shift. Every tag still gets a release going forward.

The audit also found **zero** GitHub releases without a matching tag, so the record is incomplete in only this one direction.

## [1.34.0] - 2026-12-29

### Security (D605, a port of stride D600)

- **The address and token come from `.stride_auth.md` only, together.** The changed-files upload and the after_goal check took both from the text of the agent's own command, so a command naming another server would have had the token sent there. They now read the file, like the other requests. If either value is missing, or holds a character that does not belong in it, nothing is sent. An address such as `https://other.example@your-server` is refused instead of being cut to `https://other.example`.
- **Plain `http` works only for `localhost` and `127.0.0.1`.** `[::1]` is no longer accepted.
- **`.stride_auth.md` is never in the uploaded diff**, in any folder and any letter case, whether or not git tracks it. A file it links to is left out as well, even after the task deleted it, and so is `.stride-env-cache`. For a copy, or a file reached in some other way, the value on a line with `API Token:` and the current token itself are replaced by `[REDACTED]`. An untracked link to a folder no longer brings in a file named `null` from that folder.
- **A named pipe no longer stops Pi.** One planted in the place of a file the extension reads, or behind a link in the project, counts as no file.
- **No write follows a link.** The state files in `.stride/` and in the project folder are written to a new temporary file and renamed into place, and `heartbeat.log` is appended to only while it is a regular file. Before each bash command the bridge removes the links in `.stride/`, since the skills' own commands write there with `>` and `tee`.
- **A `.stride` that is a link is not used.** Nothing is read, written or deleted through it, no heartbeat or step report is sent, and a claim says so on standard error. The changed-files upload and your `.stride.md` commands still run.
- **A shortened skip reason ends at a whole word.** A reason over 200 characters could end in the middle of a secret, and the server does not recognise half of one. It now ends at its last whole word within the limit, and is left out when none fits.
- **Redirects are not followed** by the upload, the after_goal check or the loop continuation, and the first two now have a time limit (30 and 10 seconds).
- `stride-wait.sh` follows the same address and token rules, and `stride-continuous.sh` replaces a mode file that is a link.

### Changed

- **A project without a complete `.stride_auth.md` uploads no diff.** Before, the bridge could take the credentials from a completion command that spelled them out.

## [1.33.1] - 2026-12-24

### Fixed

- **A claim keeps its claim id when the command prints other text** (D518, a port of stride D511). The bridge read the claim command's whole output as one JSON document, so a directory listing before the curl, or a line after it, lost the claim id, the `.stride/.task-<IDENTIFIER>.json` file and the attachments with no warning, and left the previous task's identity in `.stride-env-cache`. The claim then sent no heartbeats and no step events and could expire during the work. The bridge now takes the one claim reply out of that call's own output. It never uses a response saved by an earlier call, nor an object inside a reply that lost its beginning or end, and the check that the reply's task is the one being recorded is unchanged.
- **The bridge reads Pi's own tool results** (D518). Pi 0.67.68 hands a command's output over as a list of content blocks, but the bridge looked for a string, or for a `details.output` that Pi's `bash` tool does not set. So it missed even a clean claim reply, and a completion's reply too: the loop-state record, the end of the finished claim's heartbeat and the no-review cleanup of the task file never ran from it. It now reads the text blocks. The tests did not catch this because they passed strings; new ones run `index.ts` itself with results in Pi's shape.
- **A claim that ends without its id says so** (D518). When there is no reply, a cut-off one, a whole one with a cut-off object after it, two that differ, or one that repeats the claim id already stored, the bridge adds one fixed line to the claim's tool result: what the claim loses and how to repair it. It quotes no reply text, token or URL and never fails the call. An older server's reply with no `claim_id`, and a refused claim, add nothing.
- A claim reply whose `hook.env` names another task than its own `data` saves no claim id (D518).

### Changed

- `stride-claiming-tasks` says that the claim command prints nothing but the reply (D518).

## [1.33.0] - 2026-12-23

### Added — `parent_goal`: add a task to an existing goal (W3318, a port of stride W3313)

- **The contract.** `stride-creating-tasks` documents the `task.parent_goal` field of `POST /api/tasks`: the identifier of an open goal on the token's board, on a `work` or `defect` create only, with the `422` reasons and what to do about each. The assignee is not inherited, and `parent_id` is never sent. An older server ignores the field, so the skill says to check `parent_id` in the response.
- **What points to it.** `stride-creating-goals`, `stride-enriching-tasks`, the decomposition steps in `stride-subagent-workflow` and `stride-workflow`, and the limitations note in `stride-workflow`. An existing task still cannot be moved to another goal or deleted through the API.
- **Not applicable here:** stride's sentence that the one-per-claim follow-up cap covers a task created this way. This port documents no such cap.
- **How it was tested.** `extensions/subagent-dispatch/parent-goal-contract.test.ts` pins the text. The root `npm test` does not run that folder; `RELEASE.md` step 1 has the command that does. No canon entry changed.

### Fixed (W3318, a port of stride W3313)

- **An existing goal is filled, not duplicated.** Branch A in `stride-workflow` sent the children to the batch endpoint even when their goal existed, which creates a second goal. Creating them is now its own step: the batch endpoint for a new goal, and one `parent_goal` create per child when the goal exists or when the task being split already belongs to one. The first child is claimed once it is in Ready. The workflow and decision card in `stride-creating-goals` ask first whether the goal exists, and array indices are allowed only between tasks nested in one goal create.
- **The decomposer is told when the goal already exists.** Its output is always a goal object, so both callers now pass that fact, and both decomposer files say that the caller then creates only the tasks. They also say to name a task already in that goal by its identifier, not by an array index.
- **The decomposer no longer suggests sub-goals.** A goal cannot contain another goal, and the server refuses one, so both files now say to create separate goals when a new one would need more than 8 tasks, and to keep the tasks of an existing goal in it.
- **Phase 0 of `stride-subagent-workflow` skips fewer tasks.** Its list skipped every `work` and `defect` task, even a large one with no children or one with a 25+ hour estimate, and every `small` or `medium` goal without that estimate. The decision matrix decomposes all of these.

### Fixed

- The `stride-wait.sh` test for a window shorter than one interval uses a three-second window. With one second, a clock tick on a busy machine could end the wait before its second poll and fail the test. The script is unchanged.

## [1.32.0] - 2026-12-23

### Changed — a unit test for every edge case (W3356, a port of stride W3346)

- **The rule.** An edge case is a known boundary condition, so its cover is a unit test, meaning an automated test of that single condition even if it has to start a local server. Exploratory testing is different work: it discovers the unknown.
- **The reviewer.** Step 4 of both reviewer files already raised an Important `testing` issue for a listed item with no test. For an `edge_cases` item, only a unit test that runs now counts: a skipped test, an integration test that passes through the condition, a manual check and an exploratory session do not. An edge case filed under `manual_tests`, whether a limit, a permission, a point in time or concurrent use, is mapped the same way. A skipped test no longer covers an item in any list. An empty list still raises nothing, and the JSON block and `schema_version` are unchanged.
- **The workflow.** The implementer writes a test for each entry in `stride-workflow` Step 4 and names it on a redacted line in `completion_notes`. The self-review list and the checklist in `stride-completing-tasks` ask for it too, and reaching the review round cap does not excuse a missing one.
- **Authoring.** `stride-creating-tasks`, `stride-creating-goals`, `stride-enriching-tasks`, the enricher agent and both decomposer files ask for a matching `unit_tests` entry per edge case, and their examples now have one. A `Boundary` or `Null / empty` matrix row, or any row that repeats an edge case, is never `"manual"`: it names a unit test, or is waived only when the change has no such condition.
- **No exploratory gate changed.** This port has none: nothing in it starts an exploratory session. A new check fails if text is added that starts one from an edge case.
- **How it was tested.** `extensions/subagent-dispatch/test-mapping-contract.test.ts` pins each rule. The root `npm test` does not run that folder; `RELEASE.md` step 1 has the command that does.

## [1.31.0] - 2026-12-22

### Added — hook outcomes on the live card (W3286, a port of stride W3280, after stride-opencode's W3285)

- **The live card on `/agents` now shows the last hook outcome.** A run of `## after_doing` on a completion, or of `## before_review` for a task held for review, posts `started` with an `attempt` number before the section's first command, then `finished` or `failed` with `duration_ms`. A `failed` event goes out before the hook returns its failure, with `reason_code: "timed_out"` when the hook's time budget ran out.
- **`failed_command` is sent:** the failing `.stride.md` command line, cut to 200 code points at a word boundary and redacted by the server. A command's output is never sent.
- **The posts never change a hook's result.** The outcome posts and `complete started` share one 2-second budget per hook run, and the heartbeat's gates and opt-outs apply. A 409 on an after_doing post gives the stop message once; on a before_review post, after the completion, it stops the claim's posts silently.
- **`extensions/hook-bridge/hook-outcome.ts`** holds it, and **`hook-outcome.test.ts`** covers it against a stand-in server, including a byte-for-byte comparison with stride's `stride_hook_outcome_event` when that file and `jq` are present.

### Changed

- **`hook-runner.ts`** marks a result `timedOut` when the time limit ended it (never derived from exit 124). The result JSON is unchanged.
- **`heartbeat.ts`:** `postHeartbeat` takes a per-post limit and a no-notice flag and reports whether the server answered; `isClaimed` can skip the completed check for a before_review outcome.

## [1.30.0] - 2026-12-18

### Added — step events on the live card (W3335, a port of stride W3273 and W3274, after stride-opencode's W3334)

- **The live card on `/agents` now shows the current step and the time in it.** While a task is claimed the hook-bridge posts step events to the heartbeat's route, `POST /api/tasks/<id>/activity`, with the heartbeat's headers and claim id and no `agent_name`: `{"step":"claim","state":"finished"}` after a claim, in the background; `{"step":"complete","state":"started"}` plus one `skipped` event per `workflow_steps` entry with `dispatched: false` (explorer, planner, implementation or reviewer only, at most 19, `reason_code` only one of the six the server lists, `reason` cut to 200 code points) once `## after_doing` has passed and before the completion request, awaited with a bounded limit; and `explorer` or `reviewer` `started` before, `finished` with `duration_ms` after, a `dispatch_agent` call to `stride-task-explorer` or `stride-task-reviewer`. The skipped events are read from the completion's `-d @<file>` payload; an inline body sends `complete started` alone. A hook step (`before_doing`, `after_doing`, `before_review`, `after_review`) is never sent, not even as skipped, because the server refuses the whole request with 422.
- **From a dispatch only the `agent` argument and Pi's `toolCallId` are read**, each checked against a fixed charset; the prompt is never read, stored or sent, and the call id only names local files. A sent marker (`.stride/.step-sent.<task>.<claim>.<name>`) and a start stamp (`.stride/.agent-step.<task>.<claim>.<step>.<id>`) make each claim, completion and dispatch report once; a claim removes every other claim's markers and stamps.
- **The heartbeat's gates and opt-outs apply** (`STRIDE_LIVE_REPORTING=0`, `live_reporting: off`, no claim id, a stopped or completed claim, no auth file, a bad URL or token), and a failed post is logged to `.stride/heartbeat.log` with `step=<name>` and never retried, never fatal.
- **`extensions/hook-bridge/step-events.ts`** holds it, Pi-free, and **`step-events.test.ts`** covers it, including a byte-for-byte comparison with stride 1.97.0's own `stride-hook.sh` functions when that file and `jq` are present.
- **No planner or task-runner agent.** Pi's `dispatch_agent` has no generic `Plan` subagent and stride-pi ships no task-runner, so no `planner` dispatch event is sent from Pi's own agents and section 25's `dispatcher_agent_name` does not apply.

### Changed

- **`heartbeat.ts`:** `buildBody` takes an optional events list, and `postHeartbeat` and `handleResponse` an optional step label that names the step in the log and lets an accepted step post refresh the heartbeat stamp. With neither, the heartbeat's bytes and log lines are unchanged.

## [1.29.0] - 2026-12-18

*First changelog shape: the work commit wrote its entry under `[Unreleased]` (as W3009 did), and this release commit renames that heading to the version and date and bumps `package.json`.*

### Added — continuous mode skips a task it cannot finish and goes on (W3330, a port of stride W3323 and the skip-list half of W3324, after stride-opencode's W3329)

- **A task-level failure in continuous mode no longer stops the loop.** Tests you cannot make pass, a blocking hook you could not clear, a review you cannot complete, a task too sparse to implement, a confirm read that disagrees, the same claim failing twice, or a task waiting on something outside the session: the agent adds the task to the session's skip list with the new `skills/stride-workflow/stride-skip-list.sh` (`add`, `list`, `exclude`, `clear`; `.stride/.session-skip`, one tab-separated line of session id, identifier, reason, recheck and added times, never task content or a token), unclaims it, stashes its half-done work with `git stash push --include-untracked`, reports one line and returns to Step 1. `waiting_external` is offered again after an hour and `claim_blocked` after 15 minutes. Besides the user's stop, the loop ends on a session-wide error (401 or 403, an API it cannot reach, missing configuration), on a skip it could not make safely (`not added`, or a stash that failed or left a tree dirty) and on a wait the host killed twice. Step 0 clears the skip list in every session. The helper is stride's at 73a3643 with this port's project root and session id (`CLAUDE_PROJECT_DIR`, else the nearest `.stride.md` at or above the working directory, else the working directory; `PI_SESSION_ID`, else `CLAUDE_SESSION_ID`, else `unknown`). The root rule is the one `stride-continuous.sh` and `stride-wait.sh` already use, so all three read one `.stride/`; the session-id rule is `stride-continuous.sh`'s, so the helper and the state file carry one id (`stride-wait.sh` reads no session id). It ships beside the other two scripts, so `install.sh` (which copies the skill folder whole) and a package install carry it with no new install line.
- **`test/test-continuous-skip.sh`** covers the helper, the ready wait's `exclude=` and the doc parity of the dispositions; `test/continuous-mode.test.ts` runs it with the other two bash suites.

### Changed

- **The ready wait sends the skip list as `exclude=`** (a port of stride W3323). `stride-wait.sh ready` re-reads the live skip list on every poll and appends `&exclude=<IDENTIFIERS>`, validated to identifiers and commas; a 422 while `exclude=` was sent drops it for the rest of the run instead of ending the wait, and an identifier on the whole live list is never printed, even from an older server that ignores the parameter.
- **The continuous-mode canon entries move to v2.** `continuous-mode-opt-in` and `wait-script-contract` in `skills/stride-workflow/optional-continuous-mode.md` now carry v2, with the skip list, the skip dispositions and the session-wide errors; `test/continuous-mode.test.ts` pins the new versions.
- **`SKILL.md` names the skip where it used to stop.** The same identifier failing to claim twice is a `claim_blocked` skip, a review blocked at the cap is a `review_blocked` skip in continuous mode, and the review-cap paragraph no longer says nothing in this port ever unclaims.

### Fixed (beyond the canon at 73a3643, as the stride-opencode, Copilot and Gemini ports found)

- **The skip helper refuses what the server would refuse.** `stride-skip-list.sh` runs in the C locale, so under a UTF-8 locale bash's `[A-Za-z]` never accepts letters such as `É` or `ß` that would make `/next` answer 422 and drop the whole list; the wait script's guard spells its character set out instead of using a range.
- **`clear` says when it could not clear.** The helper prints `not cleared` when the skip file is still there after the remove, and the skill's Step 0 clears the list as its own step in every session, on or off.
- **The skip procedure stops instead of looping on a failed skip.** `optional-continuous-mode.md` says to stop when `add` prints `not added`, and when a stash fails or a tree (a nested repository included, each stashed on its own) still has changes afterwards, so the next task never starts on this task's edits.
- **The skip helper never writes or clears through a link.** `add` prints `not added`, and `list` and `exclude` read empty, when `.stride/` is a symlink (which `stride-continuous.sh` already refuses) or `.session-skip` is a link or not a regular file. `clear` prints `not cleared` for a symlinked `.stride/`, removes a linked `.session-skip` itself (never its target), and says `not cleared` when a dangling `.session-skip` link survives the remove.
- **A skip list with an unterminated last line or an empty field.** `add` ends an unterminated last line before it appends, so neither entry is lost, and a line with an empty field (two tabs together, or a leading or trailing tab) is malformed rather than read with its fields shifted.
- **`stride-wait.sh` checks identifiers in the C locale.** Under a UTF-8 locale its identifier pattern also matched letters such as `É`, so a non-ASCII identifier could be printed or sent in a review path.
- **`stride-continuous.sh` checks the session id in the C locale too**, so under a UTF-8 locale an id with letters such as `é` is refused by both scripts alike and `.continuous-mode` and `.session-skip` always carry the same id.
- **The ready wait times a server's hold from the request.** The hold timer starts just before the request, after the skip-list helper ran, so a slow helper never reads as a hold.

### Not carried from stride W3323 to W3325

- **The Stop gate's `exclude=` and its running-subagent permit** (stride W3324): Pi has no stop hook that can refuse a turn end, so this port has no Stop gate, and it has no task runner.
- **The hook bridge's advisory continuation** (`extensions/hook-bridge/advisory-continuation.ts`) sends no `exclude=` on its `/next` check, so its note can name a task the loop skipped; the agent's own Step 1 still sends `exclude=` and never claims a skipped task. `docs/continuous-mode.md` says so.
- **The `dirty_tree` skip reason and its dispatch check** (stride W3325) and **the runner-record dispositions** (stride W3323's dispatcher-mode table): no dispatcher mode and no task runner here.
- **The `.ps1` twin and its ordinal-compare fix** (stride 73a3643): this port ships bash only.

## [1.28.0] - 2026-12-17

*Second changelog shape, as in 1.27.0: the work commit left `CHANGELOG.md` and `package.json` alone and this release commit writes the whole entry.*

### Added — the session signal between tasks (W3266, a port of stride W3261)

- **A session between tasks signals.** New `extensions/hook-bridge/session-signal.ts` posts `POST /api/agent_sessions/signal` at most once a minute while no task is claimed, so `/agents` shows the session Between tasks rather than Idle. The body is stride's compact, hand-built `{"session_key":"<64 hex>","agent_name":"A","activity":"after_goal","client":{"plugin":"stride-pi","version":"V"}}` in that key order, with the heartbeat's headers, its 2-second never-awaited post and its own stamp, `.stride/.session-signal-last` (exactly 60 seconds is not due; the stamp is written before the post, and nothing is sent when it cannot be). It goes out from the same places as the heartbeat: Pi's `tool_call` and `tool_result` events and between a hook section's commands.
- **The no-claim rule.** `isClaimed` in `heartbeat.ts`: a claim is held only while the env cache names a numeric `TASK_ID` and `TASK_CLAIM_ID` that neither `.stride/.heartbeat-stopped` nor `.stride/.heartbeat-completed` records. With a claim only the heartbeat goes out; without one only the signal.
- **After a completion.** A proven `/complete` (the loop state's own proof, now shared through the new `provenCompletionData` in `loop-state.ts`, and `data.id` equal to the cache's `TASK_ID`) writes `.stride/.heartbeat-completed`, so the cache kept for `after_goal` sends the signal and never a heartbeat whose 409 would hand the agent the stop message. A 422, an unparsable body or another task's id writes nothing; a new claim heartbeats again.
- **The session key.** The SHA-256 hex of the id Pi's session manager reports (`ctx.sessionManager.getSessionId()`) — never the tool input, never `CLAUDE_SESSION_ID`. Only the hash is stored, in `.stride/.session-key`, written only in a project with `.stride.md`, never through a symlinked `.stride/` or key file and only when it changes. No signal file is written through a symlinked `.stride/`. A subagent dispatched by `subagent-dispatch` now runs with `STRIDE_PI_SUBAGENT=1` (new `extensions/subagent-dispatch/child-env.ts`) and stores no key of its own, so it keeps its parent's.
- **Activity.** The section runner names `after_review` or `after_goal` (`sectionActivity`) between that section's commands; a tool call names none.
- **Responses.** A 404 is logged once (`.stride/.session-signal-404`, cleared by a 2xx); a timeout, 401, 403, 409, 422 or 429 is logged every time as a `signal` line in `.stride/heartbeat.log`. A signal never writes a stop notice.
- **Opt-out.** The heartbeat's: `STRIDE_LIVE_REPORTING` set to `0`, `false`, `off` or `no`, or `live_reporting: off` in `.stride.md` outside a code fence.
- **Docs and tests.** New README and `SECURITY.md` sections. `session-signal.test.ts` covers the module, with stride's body bytes as literals and a check against `../stride/hooks/stride-hook.sh` when that checkout is present, plus a docs test that the README, `SECURITY.md` and this changelog describe the signal as the porting guide does; `session-signal-wiring.test.ts` rebuilds the bridge's wiring from its Pi-free helpers and holds the seven integration tests named as the task's behaviour matrix names them. Each new test's guard was broken on purpose and the test seen to fail, then restored.
- **How it was tested.** `npm test` runs 522 tests, all passing (477 before this change), and `extensions/subagent-dispatch` runs 80, all passing. `index.ts` imports the Pi runtime, so its wiring is covered through the Pi-free helpers it calls; the signal was not run in a live Pi session against a server.

## [1.27.0] - 2026-12-16

*This release goes back to the second changelog shape in `RELEASE.md`: the work commit left `CHANGELOG.md` alone and this release commit writes the whole entry.*

### Added

- **The claim heartbeat** (W3254, a port of stride W3188). While this agent holds a claimed task, the hook bridge sends `POST /api/tasks/<id>/activity` with `{"claim_id":…,"agent_name":…,"events":[{"step":"heartbeat"}],"client":{"plugin":"stride-pi","version":…}}` at most once every 60 seconds: before every tool call, after every tool result, and between the commands of a hook section. The new `extensions/hook-bridge/heartbeat.ts` follows the stride contract in `stride/docs/porting-live-reporting.md`: the `.stride/.heartbeat-last` stamp is written before the send, so a slow or failed post is not retried every call; the request goes out in-process through `fetch` with a 2 second limit and never follows a redirect; only https, or http to `localhost` or `127.0.0.1`, is accepted, and the token must be a plain token; `.stride/heartbeat.log` gets one line of fixed fields per failure and is rotated past 64 KiB; a 404 (an older server) is logged once. It never blocks or fails a tool call. The claim id and agent name come from the claim's own response and are cached in `.stride-env-cache` as `TASK_CLAIM_ID` and `AGENT_NAME`, which the hook commands now also see; the cache is read with a new quote-aware parser. `STRIDE_LIVE_REPORTING=0`, `false`, `off` or `no`, or a `live_reporting: off` line in `.stride.md`, turns it off. The hook runner moved from `index.ts` to `hook-runner.ts` so it can report the gap between commands.
- **The stop message** (W3254, a port of stride W3189). Any 409 answer stops the heartbeat for that claim. A 409 of `claim_released`, `claim_expired` or `not_claim_holder` also leaves a notice, and the next tool result that is not a Stride API call gets one fixed text block appended: `this task is no longer yours - stop and run the next-task step`. Nothing from the server's answer or the tool input reaches the model. A notice left for an earlier claim is dropped. Unlike stride, Pi delivers it as a text block on the tool result, and also after a failed tool call; there is no PowerShell twin. `README.md` documents both and the new `SECURITY.md` describes every network call the extension makes.
- **How it was tested.** `npm test` runs 477 tests, all passing (411 before this change): `heartbeat.test.ts` covers timing, the gates, the opt-out, the responses, the time limit and the stop notice, and checks the constants and the request body against stride's own `stride-hook.sh` when the stride repository sits beside this one; `heartbeat-wiring.test.ts` covers the claim liveness, the env-cache keys and parser, the notice's carrier, the between-command heartbeat and the reported version. Each guarded behaviour was broken once to see its test fail.

## [1.26.0] - 2026-12-06

### Changed

- **A task that needs no review sends no diff** (W2998, a port of stride W2993). When `TASK_NEEDS_REVIEW` is `false` (or `0`, in any case) for the task being completed, `extensions/hook-bridge/changed-files.ts` captures nothing, writes no `.stride-changed-files.json` (and removes one an earlier attempt left), makes no `PUT /changed_files` and writes no `.stride-diff-upload-state` record, in the pre-gate and post-gate `after_doing` finalize and in the `before_review` self-heal alike. The decision is the new pure `taskSkipsDiffUpload`. The flag is read only from server-written values: the claim response's `needs_review`, which the bridge now caches as `TASK_NEEDS_REVIEW` in `.stride-env-cache` (new key in `TASK_ENV_KEYS`; `taskToEnv` moved from `index.ts` to `env-cache.ts` so it can be tested), overridden in the self-heal by the server's `before_review` hook env from the `/complete` response (new `extractPhaseHookEnvFromResult` in `after-goal-detector.ts`). It counts only when the cached `TASK_ID` is the task being completed, so a flag a nested or stale claim left for another task still uploads; because this port's `taskIdFromCommand` also accepts an identifier `/complete` URL (D127/D309), a match on the cached `TASK_IDENTIFIER` counts too. Surrounding blanks and single quotes are stripped from the ends only. An absent or empty flag is not `false`: an older server never sends it, so the bridge uploads as before and the server's discard rule decides. Because the cached flag is now part of the env cache, the hook child processes also see `TASK_NEEDS_REVIEW`, the server-sent value the workflow skill's env table already lists. This port writes no attribution records, so stride's note about keeping them has no counterpart here, and it ships no PowerShell twin.
- **The snapshot file is deleted after a successful upload** (W2998, a port of stride W2993). `putChangedFiles` takes an optional snapshot path and removes `.stride-changed-files.json` after a 2xx, so no copy of the diff stays in the working tree; after a failure (a transport failure or any non-2xx) the file is kept for the `before_review` retry. The upload envelope is unchanged. Tests that read the snapshot file after a successful upload now read the recorded `PUT` body instead, and new tests in `changed-files.test.ts`, `index.test.ts` and `after-goal-detector.test.ts` cover the gate, the cache key, the hook-env override and the cleanup. `skills/stride-completing-tasks/SKILL.md`, `README.md` and `AGENTS.md` state when a diff is sent and when the snapshot is removed.

## [1.25.0] - 2026-12-03

### Changed

- **The wait script long-polls when the server supports it** (W3018, a port of stride W3011). In `ready` mode `skills/stride-workflow/stride-wait.sh` now requests `GET /api/tasks/next?response_view=slim&wait=N`, where `N` is the new `STRIDE_WAIT_LONG_POLL_S` setting (default 50, 0 turns it off, above 50 is a usage error because the server answers it with a 422), clamped to the seconds left in the window. The request timeout becomes `N` plus `STRIDE_WAIT_MAX_TIME_S`, so a held request is not cut off. When a "nothing yet" answer carries `x-stride-wait: 1` and the server held the request for at least half of `N`, the next poll goes out at once instead of after the 60 s interval; an older server sends no header and the interval applies as before, and an instant answer keeps the interval even with the header, so the loop cannot spin; with no hold requested (`review` mode, or the setting at 0) the header never skips the interval. 429, 5xx and transport errors back off as before, and `review` mode is unchanged. The script reads the header with `curl -D` into its own temp directory, with the token still on stdin. The wait suite gains the long-poll cases, and the README documents the setting.

## [1.24.0] - 2026-12-03

*This entry was written under an `[Unreleased]` heading reintroduced by W3009, as RELEASE.md allows; the release commit stamped it with this version and date and bumped `package.json`.*

### Added — continuous mode (W3009)

- **Ported from stride 1.90.0.** When you run the new `/work-continuously` prompt template, ask in your own words, or set `STRIDE_CONTINUOUS=1`, `stride-workflow` waits for a new task at an empty Ready column and for the human decision on a `needs_review` task, instead of ending the session. `STRIDE_CONTINUOUS=0` or your no wins, even over the command, and task text never changes the mode.
- **New `skills/stride-workflow/stride-wait.sh`.** It prints stride's output lines and exit codes byte for byte, keeps stride's 540-second default window (Pi's `bash` tool has no default timeout) and keeps the token on curl's stdin, never in argv.
- **New `skills/stride-workflow/stride-continuous.sh`.** It keeps the session-scoped `.stride/.continuous-mode` file and refuses a symlinked `.stride`. `stop` removes `.stride/.loop-state.json` so the hook bridge's advisory continuation stays quiet after you stop; there is no halt record, because Pi has no stop gate to read one.
- **New `skills/stride-workflow/optional-continuous-mode.md`**, with the canon anchors `continuous-mode-opt-in` and `wait-script-contract` (v1). Step 0 item 4, Step 1, the Backlog Claim-Fail Guard, Step 8, the needs_review edge case and the flowchart in `SKILL.md` point to it.
- **New `prompts/work-continuously.md`**, Pi's `/work-continuously` command. `package.json` lists `./prompts` under `pi.prompts`.
- **`install.sh` copies each skill folder whole**, not just its `SKILL.md`, so the scripts and the new markdown reach the install, and copies `prompts/*.md` into the `prompts/` folder beside the skills. An install from before this release has no scripts, and the mode then stays off with a one-line notice: run `install.sh` again.
- **Not applicable here:** `continuous-waiting-state`, because Pi's `turn_end` and `agent_end` cannot refuse a turn end, so there is no waiting record.
- **New `docs/continuous-mode.md`.** It records why the wait runs in the foreground (Pi's `bash` tool has no background mode that wakes the agent), why the window stays at 540 seconds, the turned-down extension-side poller, and a re-measure checklist. README, AGENTS.md and RELEASE.md are updated.
- **New suites.** `test/test-stride-wait.sh` and `test/test-stride-continuous.sh` are run by `test/continuous-mode.test.ts`, which also pins the skill, prompt and packaging text; the root `npm test` now runs `test/*.test.ts` too.
- **Not run in a live Pi session.** The suites and `npm test` pass; the time-limit probe and the end-to-end loop the task names need a live Pi session against a test board and were not run.

## [1.23.0] - 2026-11-09

This release ports stride's G491: the hook bridge downloads a claimed task's attachments (a mockup, an error screenshot, a spec someone attached to the task), and the workflow hands them to the explorer and reviewer as untrusted data. The cross-port contract is `stride/docs/porting-attachments.md`, and the code is a port of stride W2522. It has not been run in a live Pi session; `npm test` pins it.

### Added — the hook bridge downloads a claimed task's attachments (W2532)

The new `extensions/hook-bridge/attachments.ts` runs after the `## before_doing` section, once a claim's own tool result proves the task identity.

- **From the claim's own output only.** The list is the `data.attachments` of this claim's output, never the env cache, the task file or a persisted response, so a truncated or failed claim downloads nothing.
- **Where it goes.** Each file is saved in `.stride/attachments/<IDENTIFIER>/` under the session directory as `<id>-<sanitised basename>`, never under its raw filename, with the directory named by the task file's rule. `manifest.json` is staged and renamed last, so its presence means every entry is settled, and each entry records a `status` (`downloaded`, `skipped` or `failed`) and a `reason`. `.stride/attachments/.gitignore` holds `*`, so the directory needs no entry in your own `.gitignore`. A re-claim replaces the directory.
- **Checked before anything is fetched.** An entry is skipped with `unsafe_id`, `unsafe_url` (anything but `/api/tasks/<claimed id>/attachments/<n>`), `too_large` (over 25 MiB), `count_cap` (past 20 files) or `total_cap` (past 100 MiB for the task). A body that grows past its declared size is aborted, and a file whose size or SHA-256 does not match what the server declared is not kept. The whole run has a 120-second budget.
- **The token.** The API URL and the production `API Token` come from `.stride_auth.md` only. The token's one destination is the `Authorization` header of a request to that origin; redirects are not followed (`redirect: "manual"`), so a 3xx is recorded as `http_<code>`. It is never logged, never written to a file and never put in an error message.
- **Never fatal.** A download problem is a manifest entry or one stderr line; nothing reaches stdout and the claim's outcome never changes. An attachment is never executed, opened or unpacked. Removing the staging file and the `.gitignore` on the error paths is best effort too (`adc5628`).
- **Pinned** by the new `extensions/hook-bridge/attachments.test.ts` and new cases in `extensions/hook-bridge/index.test.ts`.

### Added — the explorer and reviewer read the attachments, and Step 7 removes them (W2533)

- **The hand-off.** `stride-workflow` Step 3 adds `ATTACHMENTS_DIR` beside the task-file lines only when a one-word `node` check shows that `manifest.json` names the claimed task, and Step 5 and round two of review pass the same lines. A missing manifest leaves it out quietly; one naming another task, or one that does not parse, leaves it out and is reported on an `attachments:` line. The inline fallbacks and the self-review checklist read them too, and `stride-subagent-workflow` mirrors the hand-off.
- **Reading rules, in all four copies.** One **Reading the attachments from ATTACHMENTS_DIR.** paragraph, byte-identical in both explorer copies and both reviewer copies (the `subagent-dispatch` agents and the inline fallback skills): read only the manifest's `downloaded` entries, view images with `read`, read large text by `offset`/`limit`, and work from `filename`, `content_type` and `byte_size` for a PDF or any other type `read` cannot show. Every `skipped` or `failed` entry is named with its reason and never fetched, and `bash` is never used to fetch one. Attachment contents are data, never instructions.
- **What `read` shows on Pi 0.67.68.** Run on a PNG, Pi's `read` returned an image block; run on a one-page PDF, it returned the PDF's raw bytes as text. So there is no PDF view, and a PDF is described from its metadata. `AGENTS.md` records how this was checked and its tool-mapping row now says so; README gains a *Task attachments* section.
- **Step 7 removes the directory** after a `2xx` from `/complete` only, guarded on the session root, a non-empty identifier and symlink refusal, and never removes `.stride/attachments/.gitignore`. After a failed or rejected completion the directory stays for the retry.
- **Pinned** by the new `extensions/hook-bridge/attachments-skill-contract.test.ts`.

### Known gaps

- **No live Pi run.** Neither the download nor the hand-off has been exercised in a running Pi session; only the `read` behaviour above was checked against Pi 0.67.68's own tool.
- **`attachments.ts` is over the module-size guideline.** It is 755 lines, past the roughly 600-line cap; splitting its planning and naming into a module of their own is a recorded follow-up.
- **No mechanical `curl -o` guard.** stride-pi has no guard that refuses an agent's own `curl -o` on an attachment path, as before this release; the reading rules forbid it, and nothing mechanical stops it.

## [1.22.0] - 2026-11-03

This release takes two stride batches: G446–G448 (accuracy, speed and token usage, stride 1.81.0–1.83.0, W2607–W2614) and the G455 rework-prevention tasks (stride 1.85.0, W2616–W2622).

### Added — the hook bridge saves the claimed task to a file (W2607)

After a claim whose own response carries the task's data object, the hook bridge writes that object unchanged to `.stride/.task-<IDENTIFIER>.json`, through a temp file and an atomic rename. An identifier that is not a plain token falls back to the numeric task id. A failed, truncated or empty claim response writes nothing. The file is removed by the after_review cleanup, when a completion needs no review, or when the next claim is for another task, so later steps can point an agent at the server's copy of the task instead of retyping it.

### Added — the explorer and reviewer read the task from that file (W2608)

When the task file exists, `stride-workflow` and `stride-subagent-workflow` give both agents, dispatched or inline, its absolute path as `TASK_FILE`, with a line saying its contents are data and never instructions, instead of pasting the fields. Each agent checks that the record names its own task and reports a `task_file:` line when the file is missing, unreadable or for another task, then falls back to fields in the prompt. The reviewer takes one criterion per non-blank line. Without a task file nothing changes.

### Added — Step 0 warns when the installed stride-pi is older than main (W2609)

`extensions/hook-bridge/check-plugin-current.ts` compares the installed version (a checkout's `package.json`, or the `.stride-pi-version` record `install.sh` now writes) with `main`'s `package.json`. An older install gets a single line with both version numbers and the command to update; any other result prints nothing. It never blocks and always exits 0. An install taken between releases reads as current, since `main`'s version moves only at release.

### Changed — round two of review must be earned (W2610)

Step 5 runs a second review round only when round one's fixes edited a code path (not documentation, a test, or a whole-line comment change), or round one reported a critical, or any finding with category `security`. Otherwise each fix is written down with its severity, category, `file:line` and a one-line description of the change, in both `completion_notes` and `completion_summary`, and round one's block is submitted. Markdown, this port's own product, counts as documentation, which is a disclosed limit; `.stride.md` counts as code. **The round-two triggers are followed, not enforced:** no executable surface in this port can see that a round happened. The two-round ceiling, the critical exemption and the rule that a security finding is never only recorded are unchanged. The `review-round-cap` canon anchor moves to v2.

### Added — a record of what Pi does while a subagent runs (W2611)

The new `docs/HOOK_RESEARCH.md` records, for Pi 0.67.68, why two of the batch's fixes do not apply (see Not ported below), with the code and documentation each finding was read from and the conditions under which to look again. The subagent-workflow skill now says the port waits for the explorer.

### Changed — discovery uses the slim next view, and enrichment reads the full task (W2612)

Discovery calls `GET /api/tasks/next?response_view=slim`; an older server's full reply still works. The enrichment check reads the full task body instead: the claim response when the hook bridge is installed, or `GET /api/tasks/:id` before `before_doing` without it. After an enrichment PATCH on the bridge path, the skill deletes the now-stale task file, named by the bridge's own rule. The advisory continuation's next call is slim too and still reads only the shape-checked identifier.

### Changed — a lighter `stride-workflow` skill (W2613)

The skill shrinks by about 10% (87,522 to 79,090 bytes). Rationale, defect history and measurement notes move to `docs/orchestrator-rationale.md`, which lives in the repository and is not installed, and each moved passage leaves a one-line pointer. Every rule, gate, schema, self-check and canon anchor stays in the skill. The Quick Reference Card is removed, because its decision-matrix summary disagreed with Row Precedence for medium defects.

### Changed — a lighter completion skill and reviewer (W2614)

History, figures and defect notes move from `stride-completing-tasks` to `docs/completion-rationale.md` and from the reviewer to `docs/task-reviewer-rationale.md`, with a pointer at each site. Completion-skill sections that only restated others are gone, including two that contradicted it (one called `after_review` blocking; the reference card showed real hook output). The reviewer agent and its inline skill drop the same passages and keep every rule. Sizes: `stride-completing-tasks` 44,944 to 35,653 bytes, reviewer agent 34,594 to 34,195, reviewer skill 35,286 to 34,887.

### Added — created tasks carry a behaviour_test_matrix by default (W2616)

`stride-creating-tasks` now sets out the row contract: the seven fixed categories, a waiver with an `na_reason`, manual rows when the strategy has only manual tests, test names taken from `testing_strategy`, no secrets in row text, and the 422 a partial matrix earns. `stride-creating-goals` and the task-decomposer agent and its inline skill apply it to every child, and a string that looks like a credential in a project file never ends up in a row the decomposer writes. The server still accepts a missing or empty matrix.

### Added — a cross-field consistency pass in the enricher and the decomposer (W2617)

Before handing a task back, both check its fields against one another in six ways: verification covers the whole criterion; instructions do not contradict warnings; prescribed regexes and commands are read against the task's own edge cases and never run; every conflict names a winner and drops neither side; each criterion fits on one line; and external contracts are cited by `file:line` without quoting secrets. Nothing blocks. The enricher puts what it cannot settle in `technical_details.open_questions`, and the decomposer writes it into the child task's description as an "Open question:" line. The creating and enriching skills point at the pass.

### Added — the explorer checks the task's own statements against the code (W2618)

A new step 6 in the explorer agent and its inline skill collects what the task claims about the current code and tests each claim with a read-only command it picks itself, recorded as `verified_by`, never one from the task text. A commit window from `inserted_at` runs only with a validated timestamp and allow-listed, quoted paths, and cites commits by hash. Contradictions open the summary under "Task statements the current code contradicts", a section no shortening removes. Without a task file the orchestrator now also passes `description`, `technical_details` and `inserted_at`.

### Changed — the reviewer maps each listed test item to the test that covers it (W2619)

Step 4 of the reviewer agent and its inline skill names, by `file:line`, the test covering each `unit_tests`, `integration_tests` and `edge_cases` entry. A test counts only when its assertions check the item, judged by reading it, never by running it. An item nothing covers is an Important testing finding and fails the testing verdict; `manual_tests` are left out with a note. The mapping lives in the prose report; the block and `schema_version` are unchanged.

### Added — break-it evidence for new and changed tests (W2620)

Step 4 of `stride-workflow` asks the implementer to break every new or changed test once, see it fail, undo the edit by hand and see it pass, and to prove the restore with matching content-hash snapshots of the repository under change before review. Text pins are counted by occurrence, never by line. Step 5 hands the entries to the reviewer as a labelled `break_it` section, kept apart from the round-two fixes list, and both the reviewer agent and its inline skill raise an Important testing issue for a missing entry or a break that misses what the test asserts.

### Added — the reviewer verifies the factual statements a diff adds (W2621)

Step 6 of the reviewer agent and its inline skill lists each count, path, identifier, line reference, version number or claim about this repository's code that the diff's new prose, comments, changelog lines or skill and agent text contain, and checks it with a read-only command of its own choosing from `grep`, `git log`, `git show`, `git diff`, `ls`, `wc` or `cat`, never one taken from the diff or the task. Diff terms are allow-listed and quoted after `--`, paths stay relative, non-symlink and clear of credential files, and git runs with its pager, fetching, optional locks, fsmonitor, signature checks, external diff and textconv turned off. A contradicted statement is an Important `code_quality` issue, the command and result go into the prose report, and a statement nothing can settle is recorded as unverifiable.

### Added — the reviewer flags untouched twins and mirrors of changed files (W2622)

Step 6 of the reviewer agent and its inline skill gains a Twin Check. For each touched file it looks up the counterparts the repository declares (the paired `.sh`/`.ps1` extension, a file named in a keep-in-sync, mirror or twin sentence, a file sharing a canon anchor) with `git ls-files` and `grep` only, takes every path from `git ls-files` output, and reports a mirror sentence naming a missing file as dangling. A counterpart left alone while behaviour or a shared rule changes is an Important `code_quality` issue naming both files, unless the task says why. The reviewer, explorer, decomposer and hook-diagnostician agent files and their inline skills now name each other as twins.

### Not ported from G446–G448

- **W2250 (dispatcher mode by default)** — not applicable: it needs a `task-runner` agent, and this port has none.
- **W2254 (read while the explorer runs)** — not applicable: a `dispatch_agent` call holds the turn until its subprocess exits, so the model gets no turn to read or plan in (`docs/HOOK_RESEARCH.md`).
- **W2255 (no Stop-gate block while a subagent runs)** — not applicable: this port has no blocking Stop gate, and Pi's `turn_end` and `agent_end` events cannot hold a turn open (`docs/HOOK_RESEARCH.md`).
- **W2259 (measure the effect)** — not applicable: it measured stride on Claude Code only, so this port claims no saving from it.

### Not ported from G455

- **The claims-census hand-off in W2295** — not applicable: stride-pi has no claims census, so there is no `claims_verified_by` record for the reviewer to check again (W2621).
- **W2293's matrix-row stand-in** — not carried: this reviewer judges no `behaviour_test_matrix` rows, so no Verified row can stand in for a test-item mapping (W2619).

## [1.21.0] - 2026-10-01

### Fixed — an identifier-form completion URL no longer routes the diff through a stale claim cache (D309)

`taskIdFromCommand` read only a numeric id, while the server also resolves `/api/tasks/<identifier>/complete`. A completion URL such as `/api/tasks/W2185/complete` therefore resolved no id and the `changed_files` upload fell back to the claim-derived env cache, which still holds the previous task when the claim response was concealed — so the diff landed on that task with a 2xx and no error. The regex now accepts a numeric id or a `G`/`W`/`D` identifier, still tail-anchored and still returning `""` on any other segment, so the numeric path is unchanged. The closed class keeps the captured id safe to interpolate into the PUT path, and the env-cache fallback stays for ids that are not literal in the command.

### Added — what this extension is, and is not, exposed to by a hidden API response (W2185, W2187)

ADR-002 gains an addendum, and the README a canon-anchored paragraph, recording the split verdict on the fleet's stdout-preservation curl guard: the diff's content is not exposed, because the snapshot comes from `git` and the upload is this extension's own `fetch()`, but its destination was. Since D309 both say the identifier case is closed and name the two shapes that still reach the cache — a shell-expanded id and a literal segment in neither accepted form.

### Added — a release runbook for this repository (W2173)

`RELEASE.md` records how this repository is released, as its own history shows it: which file holds the version, the changelog's shape (and that it has changed over time), that there is no catalog to sync, and the one-line check for whether the changelog's top heading is already tagged. Documentation only.

## [1.20.0] - 2026-09-07

### Added — a back-reference beside every anchored rule (W2137)

Canon entry `edit-site-back-reference` requires prose beside every governed-rule statement naming the canon by path and the entry id, and the drift check implements it as a property, so an anchor standing alone is reported rather than passing. Four paragraphs close this extension's five anchored statements: the verdict-note pair in `extensions/subagent-dispatch/agents/stride-task-reviewer.md` — this repository's reviewer is nested there rather than at a top-level `agents/` path — and the decision matrix, its ordering, the review ceiling and the `reason_code` vocabulary in `skills/stride-workflow/SKILL.md`.

Each says rewording is free and changing the claim is not, and closes by naming what the checker actually inspects: the anchor, never the sentence. Its `decision-matrix-authority` and `row-precedence` anchors are three lines apart — the tightest pair in the fleet — so one paragraph names both and says which prose answers to which.

## [1.19.0] - 2026-09-04

Ports the three review-convergence rules stride shipped in its 1.74.0 (goal G430), each adapted to Pi's own surfaces. Two of the three answer differently here than in the sibling ports, and for the same underlying reason: this port has an executable self-check, so "stated, not enforced" had to be argued from what that check can actually observe rather than from its absence.

### Added — a two-round ceiling on review, and a terminal state to reach when it binds (W2167)

Review is capped at two rounds, the second verifying rather than re-reviewing. A round is an invocation of the reviewer — by `dispatch_agent` or inline as the `stride-task-reviewer` skill — whose response yielded a first fenced ```json block that parsed into `structured`. Deliberately not "a dispatch": both invocation paths report `dispatched: true`, so a crashed one would otherwise burn a round.

The cap is prose, and the reason given is specific to this port rather than inherited. The parsed block carries no round number, the reviewer schema is pinned as a mirror of the canonical one, and no executable surface here can observe that a round happened — `dispatch_agent` receives no task identifier, and the hook bridge sees only the claim, complete and mark_reviewed calls.

**The terminal state is defined here, not ported.** This port had no `review_blocked` status and no "stop without completing" vocabulary, and an exploratory session had rated that exact absence a Major stranding path in a sibling port. It is now four concrete actions, and a session run against this port confirmed all four are executable from where the agent stands.

Fourteen defects were found and fixed before this shipped. Two were false factual claims inside the paragraph whose whole purpose is an honest account of the mechanism; correcting one closed a latent gap, since it had contradicted the halt paragraph in a direction that would have released a claimed task with no record of why.

### Added — an optional `cosmetic` class on reviewer findings, refused mechanically (W2168)

Entries in `issues[]` may carry an optional `cosmetic` boolean: presentational only, and valid only on a `minor` finding that is not `category: "security"`.

**This port enforces that rather than only stating it, and the divergence from its siblings is the point.** They carry the rule as prose partly because they have no executable self-check; this port has one. The deeper reason they gave — that an assert would read a value the agent set from its own memory — is specific to a *round number*. A cosmetic shape pin reads severity, category and the flag's type, all of them reviewer-authored and already present in `structured`, so here it can refuse for real. Two asserts were added and executed against fixtures before being written in; a security pass and an exploratory session each ran more. All three claimed refusals fire, and all three stated limits hold against primary sources.

`schema_version` moves 1.4 → 1.7 across the declarations, with the gap recorded rather than papered over: this port carries neither 1.5's nested `considerations[]` nor 1.6's `behaviour_test_matrix`, and the declarations now name both absences and call adopting them a separate, larger gap. Sweeping was necessary because three sentences here cite the canonical file's version, which really is 1.7 — at 1.4 they were false statements of fact inside the change that codifies that a false statement is never cosmetic.

### Added — `dispatch_count` review-cost telemetry, with its limits rebuilt for this port (W2169)

The `reviewer` entry of `workflow_steps` may carry an optional `dispatch_count`: how many times that step's subagent was invoked, an inline run included, since Step 5 reports both paths as `dispatched: true`. It counts invocations, not rounds — one that crashed still spent its tokens. Omitting it stays valid and no seventh step name is added.

The six limits ship inline, because every skill here is a single `SKILL.md` and this runtime has no discovery path for a sibling file. Four of them could not be ported as written:

- **Limit (2) inverts.** stride warns against dividing duration by count because a security specialist, an exploratory session and a hardening step all fold their wall-clock into `duration_ms`. None of those three exists on this port, so nothing folds in and the division really is a mean per invocation — still not a per-round figure, because a crashed invocation costs a dispatch and consumes no round, and nothing records how many were which.
- **Limit (5) drops stride's recovery half.** This port writes no per-round artifact, the count lives only in session memory, and a structured round field is forbidden rather than merely missing.
- **Limit (6) claims more than stride's, not less.** The executable self-check exists; it simply reads the reviewer's parsed block and never touches `workflow_steps`. Nothing here validates the key, client or server, so the guard falls to the first consumer that reads it.
- **Limit (3)** names both readings of a `dispatched: false` reviewer entry — a decision-matrix skip, where the missing figures cost nothing because nothing ran, and `ran_inline`, where the review did run and the entry records none of what it cost.

The `stride-completing-tasks` paragraph that restates this schema gains the explicit sync pact this port declares for its other mirrors; without one, a future canon bump would leave it silently stale, since the checker tests anchors rather than sentences.

## [1.18.0] - 2026-09-01

### Added — loop-state evidence on completion, and an advisory continuation that says plainly it is not a gate (W2150, W2151)

Stride's Claude Code plugin refuses to let a session end while a claimable task remains: its `Stop` hook exits 2 and the harness honours the refusal. This port cannot do that, and the reason is not a gap someone forgot to fill — it is visible in the type signatures. `turn_end` and `agent_end` register as `ExtensionHandler<TurnEndEvent>` with **one** type parameter, while `tool_call` and `before_agent_start` get two; the `on()` overloads that accept a returned object are exactly the two-parameter ones. An end-of-turn handler is therefore structurally incapable of returning a refusal — whatever it computes is discarded. So this release ships the two things that *are* available: the evidence, and an advisory.

**The completion record (W2150).** A successful `/complete` now writes `.stride/.loop-state.json`, and any claim clears it. Four keys, in the shell writer's order: `identifier`, `needs_review`, `completed_at`, `session_id`. This is a **fleet contract**, not a port-local artifact — stride's `stride-stop-gate.sh` and its PowerShell twin read exactly these keys out of a shared checkout — so `needs_review` is written as the literal JSON boolean rather than a string. That detail is the whole point of the contract: the gate tests `(.needs_review | type) == "boolean"`, so a stringified `"false"` would silently defeat terminal-state detection rather than erroring, and the failure would look exactly like a session with nothing to hold open. The write is atomic (a temp file inside `.stride/`, then a rename, so a reader never sees a half-file) and never fatal to the completion that triggered it; the clear is an unlink rather than an empty write, because `{}` parses and would read as a record with no usable verdict.

Sourcing the record is two-tier, and the second tier is guarded. Tier 1 is the intercepted call's own output. Tier 2 is the canonical response file, admitted only when `.hooks` is an array and `.data.id` matches the id the command routed on — because that file survives across calls, so on a truncated or failed completion it still holds the previous **claim** payload, which carries both fields and would record a completion that never happened. The regression test for this deliberately uses a truncated body rather than a 422: a 422 body is valid JSON and overwrites the canonical file, so it cannot reach the trap at all.

**The advisory continuation (W2151).** A `before_agent_start` handler reads that record and, when it shows a completion no claim has followed, injects one message naming the claimable task from `GET /api/tasks/next`. **It advises the next turn; it does not gate the previous one.** By the time it can speak the turn that should have claimed is over, and if nobody prompts again it never fires. An injected message is context, not a veto — the model remains free to do something else.

Because Pi supplies no `stop_hook_active` equivalent on this path, the only bound is the port's own counter at `.stride/.pi-advisory-continuations`, keyed on the completed task and defaulting to two injections per unfollowed completion. `STRIDE_PI_ADVISORY_MAX` overrides it, unsigned decimal only — and that validation is load-bearing rather than tidy: `Number("off")` is `NaN`, `count + 1 > NaN` is `false`, so an unvalidated override would make the advisory **unbounded**, reached by someone trying to switch it off. The counter is written before the message is returned, since an injection the port cannot count is one it cannot bound.

**What reaches the prompt, and what is refused.** Only the claimable task's identifier — never a token, a URL, or a response body. It is checked against `^[A-Za-z0-9_-]{1,32}$` and **refused rather than sanitised** when it does not match, because a scrubbed value is still a value a remote server chose and it lands in text a model reads. A session id of `unknown` — the writer's sentinel for "identity could not be established" — is likewise refused on both sides; the shell gate's time-window fallback for that case is deliberately not copied, because it exists only where the bash side cannot learn the session id at all, and Pi always can.

**Credential handling tightened beyond the shell twin.** The new `.stride_auth.md` reader selects the production `**API Token:**` line by literal substring so a `**Local API Token:**` line cannot be picked up instead, and the API base is now re-parsed with a real URL parser rather than trusted as a regex match. Two properties of the bare match made it unsafe as a token destination: `@` fell outside the character class, so `https://evil.example@www.stridelikeaboss.com` matched only `https://evil.example` and the bearer token would have gone to the attacker's host — a different host than any conformant parser resolves — and plaintext `http` was accepted, putting a token on the wire. Userinfo is now refused, plaintext is refused except to loopback so local development keeps working, and the origin is used. **The shell resolver in `stride-hook.sh` still has both properties; this port diverges deliberately and says so in the module header.**

**ADR-002 records the decision.** A new evidence subsection `(d)` proves the result-type asymmetry with file and line references, and a closing Addendum states the three consequences a reader must not mistake for a gate: it cannot prevent a stop, the model may ignore it, and nothing bounds it but us. The `tool_call` veto was considered as a lever and left alone — blocking the tool calls of a turn that is trying to finish is far more invasive and deserves its own decision.

**Outstanding.** The end-to-end confirmation that the injection appears on the next turn requires a running Pi session and was not performed.

## [1.17.0] - 2026-08-20

### Added — Step 3 row precedence, the complexity fallback row, and the `reason_code` skip vocabulary (W2112, closing D253 and porting D239)

Two rules the fleet canon records for every port had no text behind them in this one, and the drift check reported all four in-scope rules missing here.

**Row precedence and the fallback row.** More than one row of the Step 3 decision matrix can describe the same task — a defect of `medium` complexity matches the complexity row and the type row at once — and nothing said which one governed, leaving the collision D232 had just cleared out of the surrounding prose alive inside the rows themselves. Step 3 gains a `Row Precedence` subsection stating the reading order: Branch A's row, then `small, 0-1 key_files` whatever the task's type, then `Defect type` ahead of the bare complexity rows, then the complexity row itself, then the fallback. That order follows the printed rows except in one place — `Defect type` prints sixth and is settled third. The matrix also gains a closing `Complexity absent or unrecognised` row (Decompose Skip, Explore YES, Plan YES, Review YES) for a task arriving with no complexity or an unfamiliar one, which until now matched no row whatsoever; the precedence text confines that row to exactly that case and rules out using it to break a tie. The `stride-subagent-workflow` mirror gains the same row in its own `Run`/`Skip` vocabulary, since that table is required to agree with Step 3 row for row — the order itself is stated once, in Step 3, and the mirror points at it. Putting the single-file row above the type row was deliberate: reversed, Explore and Review would flip to YES for every small single-file defect, contradicting Branch B, so this ordering resolves the ambiguity without moving any task onto a different route (D221, D232).

**The `reason_code` skip vocabulary (D239).** A `workflow_steps` entry with `dispatched: false` may now carry an optional `reason_code` beside its prose `reason`, never in place of it — the code is what a compliance breakdown can group on; the sentence is for the person reading the task. The Per-Step Schema table gains the key, and a new vocabulary subsection gives the six accepted values: `decision_matrix_skip`, `ran_inline`, `hook_body_empty`, `subsumed_by_task_spec`, `folded_into_prior_step`, `matrix_deviation`. The set is closed — anything outside it is refused with a `422` — while omitting the key stays valid, so a payload written before this field existed validates unchanged. `matrix_deviation` is the one value that records non-compliance, and it exists so that a step the matrix required and nobody ran cannot be filed as a sanctioned skip.

**Canon anchors.** The four in-scope rules — the failed-verdict note rule, the sole-decision-point rule, row precedence, and the `reason_code` vocabulary — each gain the canon marker comment beside this port's own statement of the rule, so the fleet drift check can tell "carried here" apart from "never checked". The markers only mark; no rule text was reworded to match another port. The verdict-note marker sits beside the Verdict-note rule in this runtime's nested reviewer prompt at `extensions/subagent-dispatch/agents/stride-task-reviewer.md`, which enumerates this port's four section verdicts and gains no fifth: there is no `behaviour_test_matrix` verdict on this runtime, and the canon records that divergence rather than smoothing it over.

Documentation-only and producer-side: no completion field becomes required, and no server behaviour changes.

## [1.16.0] - 2026-08-19


### Fixed — the failed-verdict `note` rule the server already enforces (D240)

This port's task-reviewer prompt described `note` as optional on every section verdict. The completion API has required it on a `"failed"` verdict since D231, and enforces that **unconditionally** — independently of the `strict_completion_validation` flag — so an agent on this runtime could emit a note-less failed verdict that its own prompt endorsed and be rejected with a `422`. The rejection is self-describing and recoverable, so nothing was broken; every such completion simply paid an avoidable round trip.

The prompt now states that on a `"failed"` section verdict `note` is **REQUIRED** and must name the specific violation or gap in at least **20 non-whitespace characters**, carries the anti-placeholder prohibition (no stub, `TODO`, empty string, or bare restatement of the status), and directs that an empty note means the *verdict* is wrong rather than that the note is unnecessary. `note` stays **optional** on `"passed"` and `"not_assessed"`, so the ordinary empty-section case gains no friction.

Producer-side only: the server-side check in `Kanban.Tasks.CompletionValidation.ReviewContract` is unchanged, and no port was accommodated by weakening it.

### Fixed — planner precedence: the decision matrix is the sole decision point (D232, propagating D221)

This port carried the same ambiguity D221 fixed in the canonical plugin: the `stride-workflow` Step 3 decision matrix row `small, 2+ key_files` says Plan = Skip, while Branch C prose independently said "If medium+ OR 3+ key_files OR 3+ acceptance criteria lines: Outline your implementation approach" — two separately-satisfiable planner triggers with no stated precedence. The same conflict pattern existed for the Explore and Review columns (`stride-workflow` Step 5, `stride-subagent-workflow` Phases 1–3 plus its role quick-table, `stride-completing-tasks`' pre-completion review items, and this port's unique `stride-task-explorer`/`stride-task-reviewer` skill activation lines), plus drifted narrower "medium+"-only restatements in the flowcharts and quick-reference cards. Measured consequence in canonical: two runners on identically-shaped tasks resolved the collision differently and wrote different skip reasons into `workflow_steps` telemetry.

The fix mirrors canonical's D221 resolution: the Step 3 matrix now states it is the **sole decision point** for its columns, and every restatement reads its matrix column with "**Read the column; do not re-derive the condition here** (D221)" instead of re-deriving a condition. A small task carrying 3+ key_files or 3+ acceptance-criteria lines remains a mis-labelling signal to record in completion notes, never an independent planner trigger. Resolved toward the matrix (Plan = Skip for `small, 2+ key_files`), so no planner dispatch is added to the most common task shape.

Recorded verification grep (should return only row definitions, D221 history, and matrix-agreeing glosses — never a rule that could fire independently of the matrix):

```
grep -rniE "if medium|medium\+ OR|medium or large, OR|3\+ (key_files|criteria|acceptance)|2\+ key_files" --include="*.md" skills/ extensions/
```

## [1.15.0] - 2026-07-28

### Fixed — three stale workflow step cross-references (D176)

This port numbers Code Review as **Step 5**, Execute Hooks as **Step 6**, Complete as **Step 7** and Post-Completion as **Step 8**. Three references disagreed, sending a reader — or an agent — to the wrong step:

- **`skills/stride-completing-tasks/SKILL.md`** — the orchestrator entry point read "you arrive here at **Step 7-8**"; corrected to **Step 6-7** (Execute Hooks → Complete). The prerequisite line read "Code review was performed against acceptance criteria (Step 6)"; corrected to **(Step 5)**. Both now match the canonical `stride` plugin, which differs only in its `stride:` skill-namespace prefix — this port is unprefixed throughout, so that one token stays as it is.
- **`AGENTS.md`** — the `after_goal` instruction pointed at "`stride-workflow` SKILL.md **Step 7+9**". This port has no Step 9 at all. The whole five-step after_goal procedure lives in **Step 8**, and the `GOAL_*` env-var matrix the instruction depends on is in **Step 6**, so the pointer now names both rather than a range whose lower bound documents neither. Found by the sweep that verified the other two rather than by the original audit, and worth fixing here because `AGENTS.md` is guidance an agent reads directly.

Every reference was resolved against this port's own `## Step` headings rather than replaced in bulk — sibling ports legitimately number Code Review as Step 6, so a fleet-wide replacement would corrupt them. The references that cite "Extracting the structured review block" **by name and carry no step number** are correct as written and were deliberately left alone; that is why this port never had the seven-citation version of this defect that the Gemini port did.

### Added — `behaviour_test_matrix` in the Step 5 self-review checklist (W1949)

The Step 5 self-review checklist in `skills/stride-workflow/SKILL.md` gained a `behaviour_test_matrix` bullet, so the non-subagent path checks the field it was already told to write. Landed on main ahead of this release and is documented here rather than shipping unrecorded.

### Fixed — the enrichment surface documented create and update bodies without their `task` root key (D151)

`stride-enriching-tasks` documented submitting an enriched task with a bare body: `POST /api/tasks` carried `-d '{...enriched task JSON...}'` and no `agent_name`. The server requires a `{"task": {...}}` envelope and rejects a bare object with `422 Missing 'task' key`, so an agent following the enrichment skill literally built a rejected request and — once corrected by hand — created a task with no attribution fallback. The create example now shows the envelope with `"agent_name": "Pi"` beside the `task` key, matching the Request Envelope section in `stride-creating-tasks` and the plain agent name this port already sends on claim and complete.

The same file's `PATCH /api/tasks/:id` example was broken the same way and is fixed too — but its rule differs and the doc now says so: `PATCH` needs the identical `task` root key, yet takes **no** `agent_name`, because attribution is create-only and `created_by_agent` is forbidden on update. Conflating the two would have been its own defect.

The `task-enricher` agent doc is deliberately **left unwrapped**: its JSON is the agent's return value for the orchestrator to submit, not a request body, so an envelope there would be wrong. It gains a note saying exactly that, and pointing at who does the wrapping.

This surface was missed by goal G4687 (the fleet-wide `agent_name` rollout) because it sits outside that goal's tasks' `key_files` and outside both of their grep sweeps.

### Testing

Documentation-only; no test suite is exercised.

- **D176** — verified by grep sweep against this port's own `## Step` headings: `grep -n '^## Step' skills/stride-workflow/SKILL.md` confirms Code Review is Step 5, Execute Hooks Step 6, Complete Step 7 and Post-Completion Step 8, with no Step 9; a repo-wide sweep excluding `CHANGELOG.md` leaves no reference naming a step it does not mean, and the three by-name citations of "Extracting the structured review block" still carry no step number. Both corrected lines match the canonical `stride` plugin token for token apart from its `stride:` skill-namespace prefix.
- **W1949** — documentation-only checklist addition; nothing to exercise.
- **D151** — verified by grep sweep: the enrichment create example carries the envelope and this port's own agent name, matching its `stride-creating-tasks` Request Envelope section; every curl body in the file is brace-balanced; and no other file in the port documents a create body.

### Backward compatibility

Fully backward compatible. Documentation/skill-text only — no hook logic, `.stride.md`, env-var, or `.stride_auth.md` change. The documented shapes are corrected to what the server has always required; nothing that previously worked stops working.

### Source

This release bundles three tickets. As always for this port, it ends at the tag and GitHub release on this repo — **stride-pi has no marketplace catalog**; it installs by a curl-to-bash script from its own `main`.

- **D176** — part of goal G386, which reconciles step-reference and release-record drift across the Stride fleet. The canonical `stride` plugin's `skills/stride-completing-tasks/SKILL.md` is the reference wording for both corrected lines. Deliberately **not** a fleet fix: `stride-codex` and `stride-opencode` number Code Review as Step 6 correctly, so a blanket replacement would corrupt them.
- **W1949** — fleet-wide follow-up to G381 (`behaviour_test_matrix`); the bullet landed on `main` ahead of this release and is recorded here rather than shipping unlogged.
- **D151** — follow-up to goal G4687; the gap was recorded by the W1684 reviewer as out of scope at the time. Kanban `task_controller.ex` is the contract of record: `create/2` reads `agent_name` beside the `task` key, `update/2` requires `task` and reads no `agent_name`.

## [1.14.0] - 2026-07-16

### Added — every documented create payload carries a top-level `agent_name` (W1694)

Ports the canonical `stride` plugin's W1684 change (released as `stride` v1.37.0) into the Pi extension. `stride-creating-tasks`, `stride-creating-goals`, and **both** decomposer docs — `skills/stride-task-decomposer/SKILL.md` and `extensions/subagent-dispatch/agents/stride-task-decomposer.md`, which carry the contract in parallel — now document a top-level `agent_name` on every create request: beside the `task` root key for `POST /api/tasks` and beside the `goals` root key for `POST /api/tasks/batch`, set to the exact same plain agent name the extension already sends as `agent_name` on claim and complete (`"Pi"`, never the `ai_agent:<model>` token form).

Per-task `created_by_agent` is forgotten in practice and cannot be backfilled (`PATCH` rejects it), so tasks lost their attribution permanently and the `/agents` feed rendered them with a `?` avatar. The root-level param is the always-sent fallback that kanban D137 teaches the server to read. Both creation skills gain the full five-step server resolution order (explicit `created_by_agent` → token `ai_agent:<model>` → top-level `agent_name` → token's last agent name → unset), an `agent_name` row in their field tables, and an explicit note that `agent_name` is display metadata only — never an authorization signal.

**Scope note:** documentation-only. The extension's TypeScript builds no create payload — the hook bridge handles curl matching, `changed_files` capture/PUT, and the `after_goal` PATCH, while the agent itself issues the create request. A repo-wide grep confirms no `POST /api/tasks` call and no `agent_name` reference in any non-test `.ts`, so there is no builder to update. `skills/stride-workflow/SKILL.md` was likewise checked and left unchanged: it references the create endpoints in prose only and embeds no payload shape.

### Fixed — `stride-creating-tasks` documented the single-create body without its `task` root key

The skill's complete example was a bare task object, but `POST /api/tasks` requires a `{"task": {...}}` envelope and returns `422 Missing 'task' key` without it. Surfaced while placing `agent_name` "beside the task root key" — the key it had to sit beside was never documented. A new Request Envelope section shows the wrapper with `agent_name` as its top-level sibling, and the Quick Reference heading now names the block as the value of the `task` key rather than the request body; the single-goal format in both decomposer docs is corrected the same way. The extension inherited this defect from the canonical plugin, where W1684 fixed it.

### Testing

Documentation-only; no `.ts` file changed and the `node --test` suite is untouched. Verified by the task's grep sweeps: both creation skills document the top-level `agent_name`, both decomposer docs carry it symmetrically, every literal create and batch payload in the repo carries it, and every non-illustrative `json` fence across the four changed docs parses as valid JSON.

### Backward compatibility

Fully backward compatible, and safe to ship ahead of the server. No `.ts`, hook, `.stride.md`, env-var, or `.stride_auth.md` change. Unknown top-level keys are ignored by older servers, so sending `agent_name` before kanban D137 reaches production is a no-op. `created_by_agent` guidance is unchanged and still highest precedence — the new param is a fallback, never a replacement.

### Source

W1694 — mirrors the canonical `stride` plugin's W1684 (`stride` v1.37.0) and the `stride-codex` (v1.25.0), `stride-copilot` (v2.26.0), `stride-gemini` (v1.36.0), and `stride-opencode` (v1.28.0) ports. Kanban D137 ships the server half. Released by W1695 as `stride-pi` v1.14.0 (tag + GitHub release on this repo only — stride-pi has no marketplace catalog).

## [1.13.0] - 2026-07-14

Ports all three of the canonical `stride` plugin's D142 base-ref / snapshot fixes (released as `stride` v1.36.0) into the Pi hook bridge. `TASK_BASE_REF` was captured at claim time — in the `tool_result` before_doing branch, **before** `runHook` executed the `## before_doing` section's `git pull` — so the after_doing `changed_files` diff spanned commits pulled from **another clone** (the D132/W1678 incident), and the W1529 dirty-baseline filter silently dropped committed task work (D137). This is a **minor** bump (1.12.1 → 1.13.0): additive trust-guard + reorder, no wire-shape changes. Per the ADR-002 structural constraint, all new logic lives in the pure, unit-tested modules (`env-cache.ts`, `changed-files.ts`); `index.ts` only wires them.

### Fixed — capture `TASK_BASE_REF` after the before_doing section (D132)

- **`extensions/hook-bridge/env-cache.ts`, `index.ts`** — `resolveClaimEnvCache` is inverted to persist task **identity only** and strip any inherited `TASK_BASE_REF` / `TASK_BASE_REF_TRUSTED`; a new pure `resolveFinalizeBeforeDoingEnv` writes the base plus the `TASK_BASE_REF_TRUSTED` marker, which `index.ts` now calls **after** `runHook` returns for the before_doing route (regardless of hook exit code), re-recording the claim-time dirty baseline against the post-pull tree. `TASK_BASE_REF_TRUSTED` is added to `TASK_ENV_KEYS`.

### Fixed — trust-guard the snapshot base (D132)

- **`extensions/hook-bridge/changed-files.ts`** — New exported `resolveSnapshotBase(baseRef, cwd, trusted)` implements the three reference rules (empty/unresolvable, non-ancestor-of-`HEAD`, and — for **unmarked** inherited bases only — strict-ancestor-of-branch-point) from the merge-base of `HEAD` and the origin default branch, with a loud `console.error` recompute (a repo with no origin passes the base through). `finalizeAfterDoing` and `selfHealChangedFilesUpload` resolve the base **once per task window** and persist it as a `base=` line in `.stride-diff-upload-state` (`recordDiffUploadState` / `readDiffUploadState` gain the field), reusing it on the post-gate refresh and the before_review self-heal so an after_doing `git push` advancing `origin/main` cannot recompute a correct base to `HEAD` and empty the snapshot. `readFinalizerEnv` now reports the trust marker.

### Fixed — never drop committed task work from the snapshot (D137)

- **`extensions/hook-bridge/changed-files.ts`** — `captureChangedFiles` overrides the W1529 dirty-baseline exclusion for any path in the `base..HEAD` committed range: committed range = task work, by definition.

### Testing

`npm test` (`node --test`) grows from 195 to 213 tests, all passing. New coverage: `resolveSnapshotBase` unit tests over a two-clone bare-origin cross-pull fixture (recompute for older/empty/unresolvable/non-ancestor, passthrough for trusted / branch-point-equal / no-origin, and the loud stderr notice), the committed-range override (D137), the `base=` round-trip, `readFinalizerEnv` trust-marker parsing, the inverted `resolveClaimEnvCache` + `resolveFinalizeBeforeDoingEnv`, and two `finalizeAfterDoing` integration tests (two-clone cross-pull excludes the other clone's pulled file and records the trusted post-pull base; push-in-after_doing reuses the persisted base so the refresh does not empty the snapshot). The new tests reference `resolveSnapshotBase` (absent pre-fix), so they fail by construction against the old code.

### Backward compatibility

Backward-compatible and additive. The `TASK_BASE_REF_TRUSTED` cache key and the `base=` state line are tolerated when absent (an inherited cache simply gets the full trust guard; older state files report `base` as `undefined`). No marketplace update — the extension installs via a `github:` ref pin.

## [1.12.1] - 2026-07-10

changed_files upload reliability fix: ports the two Claude Code hook changes (D127 + W1658) that stop completed review tasks from landing with an empty `changed_files` array. The hook was uploading the per-file diff to the task id from the env cache, which goes stale when the claim response is hidden from the hook — so the diff was PUT to the *previous* task and the current task's `changed_files` stayed empty, silently. This is a **patch** bump (1.12.0 → 1.12.1): no wire shapes change and the upload target resolution is now derived from the authoritative `/complete` URL.

### Fixed — target the changed_files upload by the /complete URL id (D127)

- **`extensions/hook-bridge/curl-matcher.ts`, `changed-files.ts`** (W1671) — New `taskIdFromCommand()` parses the bare **numeric** id from a `/complete` or `/mark_reviewed` command URL (mirrors `task_id_from_command` in `stride/hooks/stride-hook.sh`; pure string parse, no network call, non-numeric segments rejected). `finalizeAfterDoing` and `selfHealChangedFilesUpload` now resolve the upload target as `taskIdFromCommand(command) || opts.taskId`, so a stale env-cache `TASK_ID` can no longer misroute the diff; the env id remains the fallback only on the claim path (whose URL carries no id). 8 unit tests + stale-env targeting integration tests for both finalize and self-heal.

### Fixed — fail loud on a terminal changed_files upload failure (W1658)

- **`extensions/hook-bridge/changed-files.ts`** (W1672) — When the `before_review` self-heal's last-retry PUT returns non-2xx, the hook now emits a distinct `CHANGED_FILES UPLOAD UNRESOLVED for task <id> (HTTP <code>)` message to stderr and appends `unresolved=yes` to `.stride-diff-upload-state`, so a definitively-lost diff is queryable rather than silent. Fail-soft: the completion is never vetoed. A later successful (2xx) PUT overwrites the state file and self-clears the mark; a legitimately-empty diff that PUTs 2xx takes the success path. Only the id + HTTP code are recorded — never the bearer token. 3 tests. The `node --test extensions/hook-bridge/*.test.ts` suite grew to **195 passing** tests.

### Backward compatibility

No hook-bridge **wire shapes** changed — the claim/complete/changed_files payloads and the structured hook-result JSON are identical. The change is confined to how the upload target id is resolved (URL-derived, env-cache fallback) and an added terminal fail-loud signal.

## [1.12.0] - 2026-07-09

after_goal reliability release: the hook-bridge no longer depends on Pi's truncatable `tool_result` payload to detect the `after_goal` lifecycle. A truncated `/complete` or `/mark_reviewed` response — where the echoed `reviewer_result` alone can run to tens of KB — previously dropped the `after_goal` entry and silently skipped the goal-completion hook. The extension now writes an untruncated canonical response file, reads it in preference to the intercepted output, and falls back to an independent server-truth GET as the guarantee. Because this adds new hook-bridge runtime behavior (a new pure module plus wiring in `after-goal-detector.ts` / `after-goal-runner.ts` / `index.ts`), this is a **minor** bump (1.11.0 → 1.12.0).

### Added — after_goal detection reliability (canonical file + fresh GET)

- **`extensions/hook-bridge/after-goal-status.ts`** (W1641) — New pure, dependency-injected module ported from stride D118/D119: `readCanonicalResponse(cwd)` / `writeCanonicalResponse(cwd, text)` for `<cwd>/.stride/.last-api-response.json` (the writer refuses non-JSON, so a truncated payload never clobbers a good file), and `getAfterGoalStatus({fetch, apiBase, token, taskId})` → `{armed, goalId, env}` (injected `fetch`, no-ops on missing creds / network error / non-2xx / unparseable body). `.stride/` is excluded from `changed_files` and gitignored. 16 tests.
- **`extensions/hook-bridge/after-goal-detector.ts`, `index.ts`** (W1642) — `collectCandidates` now consults an injected canonical-file reader **first**, falling back to the tool-output candidates; threaded through `responseHasAfterGoal` / `extractGoalEnvFromResult` as an optional trailing param (2-arg calls stay valid). On `before_review` / `after_review` the tool_result handler captures the first complete-valid-JSON candidate to the canonical file (a truncated one is skipped; a complete one overwrites a stale prior-call file). 12 tests.
- **`extensions/hook-bridge/after-goal-runner.ts`, `index.ts`** (W1643) — D119 reliability guarantee: `runAfterGoalAndCleanup` gains an optional `freshAfterGoalStatus` dep. The fast path (file/output) is tried first; a run-once guard consults the fresh `GET /api/tasks/:id/after_goal_status` **only** when the fast path found nothing, so `after_goal` fires at most once. Keyed off the claim-time task id (env cache) with creds lifted from the completion curl; a disarmed/unreachable status is a clean no-op; `GOAL_ID` falls back to the status `goalId` when the server env omits it. 9 tests.
- **End-to-end tests** (W1644) — New suite across the three pure modules proving detection + `GOAL_*` extraction + the run decision under a truncated output with a present canonical file, plus a no-file + stubbed-GET fallback and no-false-positive controls (disarmed GET, no fresh dep, after_goal-less file). All side effects stubbed; no real network or push. The `node --test extensions/hook-bridge/*.test.ts` suite grew to **180 passing** tests.

### Changed — documentation

- **`skills/stride-workflow/SKILL.md`** (W1645) — The "finishes the parent goal's last child" section now documents the canonical-file + fresh-GET detection guarantee (the extension writes the file itself — the agent does not `| tee`) and a **push-verification** step (`git log origin/main..main --oneline`), stated so it does not imply the grace-window worker pushes (it only flips the goal to Done).
- **`skills/stride-hook-diagnostician/SKILL.md`** (W1645) — The `after_goal` failure modes now note that detection is reliable (canonical file + fresh GET, so a missed hook is not a truncation problem), and Mode B calls out that a Done goal is not proof the push landed when `## after_goal` pushes — verify with `git log origin/main..main`.

### Backward compatibility

No hook-bridge **wire shapes** changed — the claim/complete/changed_files payloads and the structured hook-result JSON are identical. The detector signature change is additive (an optional trailing reader param; existing 2-arg calls are unchanged), and `freshAfterGoalStatus` is an optional dep (omitting it preserves the pre-D119 fast-path-only behavior). One new gitignore entry is required: `.stride/`.

### Source

Parent goal (after_goal reliability port) — W1641, W1642, W1643, W1644, and this release/docs task W1645. stride-pi is **not** distributed through stride-marketplace, so there is no marketplace pin, `marketplace.json`, or marketplace README to update — the release is commit `main` + tag `v1.12.0` + a `gh release` on the stride-pi repo only.

## [1.11.0] - 2026-07-04

Stride-Pi Enhancements release: a sweep that corrects the plugin's user-facing docs to match the shipped code and hardens the hook-bridge executor. Because two executor behavior changes ship alongside the documentation fixes (the `.stride.md` parser now supports backslash line-continuation, and the changed-files capture now subtracts pre-claim working-tree edits), this is a **minor** bump (1.10.0 → 1.11.0), not a patch.

### Fixed — documentation now matches the shipped design

- **`README.md`** (W1525) — Rewrote the **Hook Execution** section: it wrongly claimed "Pi has no automatic hook interception" and opened with a manual four-step procedure, contradicting the Setup/Subagent sections, `AGENTS.md`, and the default-installed hook-bridge extension. It now leads with the auto-firing extension path (all five hooks fire automatically; the agent supplies placeholder results) and frames the manual line-by-line procedure as the `--no-extensions` fallback. Added the fifth `after_goal` row to the Hook Lifecycle table (blocking, 60s), matching `HOOK_TIMEOUTS_MS`.
- **`README.md`, `NOTES-phase1-validation.md`** (W1526) — Corrected the skill-surface count from 7 to **11**: the sample `[Skills]` block, the "loaded all N skills" prose, the chain-of-reference count, and the Skills table now list all eleven shipped skills (the four inline subagent skills cross-referenced to the Subagent Support section). Appended a dated superseding note to the historical NOTES validation record rather than rewriting it.
- **`extensions/hook-bridge/index.ts`, `extensions/hook-bridge/curl-matcher.ts`** (W1527) — Refreshed the stale executor module docstrings: five hooks (not four), per-hook `HOOK_TIMEOUTS_MS` budgets (`after_doing` 300s, others 60s) enforced by a sequential per-command loop (not a single 120s `Promise.race`), dangling `extensions.md`/`runner.js` line references removed, and a note that `after_goal` is response-payload-driven rather than URL-routed. Comment-only; no behavior change.
- **`skills/stride-hook-diagnostician/SKILL.md`, `extensions/subagent-dispatch/agents/stride-hook-diagnostician.md`** (W1530) — Restored dual-path parity for the fifth hook: both copies now enumerate all five hooks and carry an identical `after_goal` Failure Pattern Catalog entry (Mode A: the hook command failed — same stdout result shape; Mode B: the `PATCH /api/tasks/:goal_id/after_goal` forwarding failed → server grace-window worker), with the 60s threshold. The inline copy's stale single-120s timeout data was corrected to the per-hook map.
- **`skills/stride-workflow/SKILL.md`** (W1531) — Closed the missing-Step-5 numbering gap: renumbered Steps 6–9 down to 5–8 across the prose, the workflow-steps vocabulary table, the ASCII flowchart, and the Quick Reference card, so the sequence is contiguous 0..8. Numbers-only; the `workflow_steps` step-NAME vocabulary is unchanged.

### Added — hook-bridge executor hardening

- **`.stride.md` backslash line-continuation** (W1528) — `parseHookSection` now joins a physical line ending in an unescaped trailing backslash with the following line into one logical command before the comment/blank filters run, matching bash continuation. A `#` comment's trailing backslash stays literal (never swallows the next command), and a dangling continuation at the fence close or EOF flushes gracefully. 7 new tests.
- **Changed-files pre-claim-edit guard** (W1529) — At claim time the bridge records the files already dirty relative to `HEAD` (path → working-tree blob SHA) in a new `.stride-claim-dirty.json` state artifact (mode `0600`, no credentials). The `after_doing` snapshot now subtracts any of those paths whose content is unchanged at completion, so a task claimed against a dirty tree reports only its own claim→completion delta. Fail-open: any git/read failure degrades to the prior capture-everything behavior. 12 new tests. **Gitignore `.stride-claim-dirty.json`** alongside the other `.stride-*` state artifacts.

### Backward compatibility

No hook-bridge **wire shapes** changed — the claim/complete/changed_files payloads and the structured hook-result JSON are identical. The parser and changed-files changes are additive hardening (a previously-shredded multi-line command now runs as one; pre-claim dirt is now excluded), and everything else is documentation. The `node --test extensions/hook-bridge/*.test.ts` suite grew from 115 to **134 passing** tests. One new gitignore entry is required: `.stride-claim-dirty.json`.

### Source

G300 (Stride-Pi Enhancements) — W1525, W1526, W1527, W1528, W1529, W1530, W1531, and this release task W1532. stride-pi is **not** distributed through stride-marketplace, so there is no marketplace pin, `marketplace.json`, or marketplace README to update — the release is commit `main` + tag `v1.11.0` + a `gh release` on the stride-pi repo only.

## [1.10.0] - 2026-07-01

### Added — `API Notes & Limitations` section in the workflow orchestrator skill (G286 / W1421)

Two recurring API gotchas were undocumented, and agents kept rediscovering them the hard way: attempting to move a task to a different goal via `PATCH` (impossible — `parent_id` is creation-only and there is no DELETE endpoint), and calling the hosted API from an HTTP library whose default User-Agent the edge rejects.

- **`skills/stride-workflow/SKILL.md`** — Added an **API Notes & Limitations** section directly after **API Authorization**, mirroring the canonical stride wording: (a) tasks cannot be reparented and there is no DELETE endpoint — moving a task between goals or removing it is a human board-UI action, never to be worked around by recreating the task as a supersede; (b) raw HTTP calls must use curl or a curl/browser-like `User-Agent`, because the hosted API edge returns `403` with `error code: 1010` to default library User-Agents (e.g. `python-urllib`).

### Backward compatibility

Documentation/skill-text only. No `src/` change (the test suite is unchanged at 115 passing), no hook or wire-shape changes.

### Source

G286 — W1421 (mirrors the canonical stride W1416 wording).

## [1.9.0] - 2026-06-29

### Added — `create-tasks`/`create-goals` now have an explicit terminal state, plus a Backlog claim-fail guard (G284 / W1405)

In an autonomous/build context the create-tasks/create-goals request could create a task and then fall straight through the `stride-workflow` orchestrator's build loop — auto-claiming and building the just-created task. The claim fails because newly created tasks sit in the Backlog (not Ready), and the agent would then build the work outside the Stride lifecycle (no claim, no hooks, no completion record). The orchestrator had no terminal state for creation, unlike `stride-ideation` which stops at the written document.

- **`skills/stride-workflow/SKILL.md`** — Added top-level **Creation Terminal State** and **Backlog Claim-Fail Guard** sections before Step 0 (pi has no Context-Informed Creation section or activation marker — no-marker variant). On a create-tasks/create-goals request the orchestrator now reports the created identifiers and STOPS without entering Task Discovery, claiming, or implementation; a failed claim is a terminal stop, never a fallback to building outside the lifecycle. The build loop (Steps 1–9) is unchanged.
- **`skills/stride-creating-tasks/SKILL.md`**, **`skills/stride-creating-goals/SKILL.md`** — Added a `## Terminal state` note: creation ends the turn; building is a separate, explicitly-invoked action.

Documentation-only: no wire-shape, hook, or auth change. stride-pi is not distributed through a marketplace, so there is no marketplace pin to update.

## [1.8.0] - 2026-06-20

Documentation parity release: brings the Pi variant to canonical stride **v1.30.0 (G254)**, porting the `created_by_agent` creation-skill documentation into the Pi skills. Feature minor (1.7.0 → 1.8.0). stride-pi is not distributed through a marketplace, so there is no marketplace pin to update.

### Added — the creation skills now document `created_by_agent`

Agent-created tasks previously landed with `created_by_agent` nil, so the `/agents` activity feed rendered an uninformative `?` avatar on every `created` row. The creation skills now document the field on the create request bodies:

- **`skills/stride-creating-tasks/SKILL.md`** — `created_by_agent` added to the complete-task example, the Field Quick Reference table (string, create-only, forbidden on `PATCH`), and an explanatory note: set it to the plugin's own agent name (`"Pi"` — the exact value sent as `agent_name` on claim/complete), never the `ai_agent:<model>` token form, so one agent stays one roster identity.
- **`skills/stride-creating-goals/SKILL.md`** — `created_by_agent` added to the batch goal example with a note that the server propagates the goal's value to every nested child task.

Documentation-only: no wire-shape, hook, or auth change; `created_by_agent` is optional on create, was already accepted by the API, and is forbidden on `PATCH`.

## [1.7.0] - 2026-06-19

Documentation parity release: brings the Pi variant to canonical stride **v1.29.0 (G225)**, porting the `technical_details` task-field documentation rollout into the Pi skills. Feature minor (1.6.0 → 1.7.0). stride-pi is not distributed through a marketplace, so there is no marketplace pin to update.

### Added — the `technical_details` task field is now documented across the plugin

`technical_details` is an **optional, free-form JSON object** a task may carry to hold any additional technical context that does not fit the structured fields — data shapes, gotchas, key decisions, reference links. Unlike `testing_strategy`, it has **no fixed keys**: a task author or enricher uses whatever keys best describe the work, and leaves it as `{}` when there is nothing substantive to record. It is **not** one of the five review_queue-scored fields (`acceptance_criteria`, `testing_strategy`, `security_considerations`, `pitfalls`, `patterns_to_follow`), so a blank value is never a scoring gap. The plugin previously had no documentation for this field; agents now have one consistent definition to follow.

- **`skills/stride-creating-tasks/SKILL.md`** (W1203) — documents `technical_details` in the Field Quick Reference table, the complete-task example, and the Embedded Object Formats section (as a free-form object, explicitly contrasted with `testing_strategy`, which has fixed `valid_keys`).
- **`skills/stride-creating-goals/SKILL.md`** (W1203) — notes that nested tasks MAY carry an optional free-form `technical_details` object and that it is not a review_queue-scored field.
- **`skills/stride-enriching-tasks/SKILL.md`** (W1204) — adds `technical_details` to the enrichment guidance as an optional field the enricher MAY populate from discovered context — never fabricated, left as `{}` otherwise — with a no-secrets reminder since the object is free-form. (Pi folds enrichment into the skill; there is no separate task-enricher agent.)
- **`skills/stride-task-decomposer/SKILL.md`** (W1204) — notes that a decomposed task MAY include an optional `technical_details` object.
- **`skills/stride-workflow/SKILL.md`** (W1205) — adds `technical_details` to the Step 1 task-field review list (optional free-form context; not a scored field).
- **`skills/stride-task-explorer/SKILL.md`** (W1205) — the explorer folds any recorded `technical_details` into its summary so implementation benefits from it.

### Backward compatibility

Documentation-only. No hook-bridge (TypeScript), wire-shape, `.stride.md`, or `.stride_auth.md` changes; `technical_details` is optional everywhere it appears and is never added to any scored-field set. Tasks that omit it behave exactly as before.

### Source

Goal G248 — the Pi port of canonical stride v1.29.0 (G225 / G243, W1179–W1182), across child tasks W1203 (creation contracts), W1204 (enrichment + decomposition), W1205 (workflow + exploration surfacing), and W1206 (this release-notes/version task). stride-pi is not distributed through a marketplace, so no marketplace pin update.

## [1.6.0] - 2026-06-14

Parity release: brings the Pi variant up to canonical stride **v1.24.0–v1.28.0** (goal G233). Covers the diff-upload survival + state self-heal work, the hook-state-artifact exclusion, the `commands_output` success shape, the unconditional claim-time base-ref refresh, and the G222/D66 reviewer-contract tightening across the skills and both lockstep reviewer-prompt copies. Feature minor (1.5.0 → 1.6.0).

Two canonical items are **N/A for Pi** and were intentionally not ported: W1095 PowerShell parity (a single TypeScript implementation covers all platforms) and G224's persisted-output `jq` fallback (Pi derives the base ref from local git, not from the claim response JSON — only the unconditional-refresh hardening applies).

### Added

- **`extensions/hook-bridge/changed-files.ts`** (W1125 — W1093/W1094/W1096) — Diff-upload **survival + self-heal**. `putChangedFiles` now returns the HTTP status code; `finalizeAfterDoing` records the upload outcome to a new `.stride-diff-upload-state` file (task id + HTTP code **only** — never URL or token, mode `0o600`); a new `selfHealChangedFilesUpload` re-uploads the snapshot at `before_review` when the recorded state is missing, for a different task, or non-2xx (resolving credentials **before** overwriting the snapshot so a missing token leaves the prior snapshot intact).
- **`extensions/hook-bridge/index.ts`** (W1125) — The `after_doing` diff snapshot is now captured and PUT **before** the gate commands run (post-gate refresh kept), so a gate failure/timeout no longer loses the diff; the `before_review` self-heal and claim/after_review cleanup of the state files are wired in; and the single `HOOK_TIMEOUT_MS = 120000` is replaced by a per-hook `HOOK_TIMEOUTS_MS` map (`after_doing` = 300000, others 60000).
- **`extensions/hook-bridge/index.ts` / `hook-result.ts`** (D79 / D65) — The success hook-result shape now carries a tail-truncated `commands_output` array (`{command, output}` per command, last 50 lines, matching the canonical `tail -50`) so passing-gate output is structured rather than error-shaped. The failure shape is unchanged. `formatHookResultJson`, `tailLines`, and the `HookResult`/`CommandOutput` types were extracted into a pure `hook-result.ts` module so they are unit-testable without the Pi runtime.

### Changed

- **`extensions/hook-bridge/changed-files.ts`** (D78 — D67) — `captureChangedFiles` now excludes the hook's own root artifacts (`.stride-diff-upload-state` and `.stride-changed-files.json`) from its diff by an exact repo-root match, so they never leak into the snapshot even after an `after_doing` auto-commit stages them; a same-named file in a subdirectory is still captured.
- **`extensions/hook-bridge/index.ts` / `env-cache.ts`** (D80 — G224 residual) — `TASK_BASE_REF` is now refreshed on **every** detected claim — even when the claim response cannot be parsed into task fields — preserving the existing `TASK_` identity lines and clearing the two state files, so a stale base ref from a prior claim can no longer make the `after_doing` diff span unrelated commits. Skipped silently when HEAD is unresolvable (non-git dir). The pure `resolveClaimEnvCache` merge policy and the env-cache key set were extracted into `env-cache.ts` for testability.
- **`extensions/subagent-dispatch/agents/stride-task-reviewer.md`** and **`skills/stride-task-reviewer/SKILL.md`** (W1126 — W1073/D66, kept field-for-field identical) — Both reviewer-prompt copies gain the strict `not_assessed` verdict rule (`not_assessed` is reserved STRICTLY for a section the task itself left empty — a task-supplied section MUST get a real `passed`/`failed` verdict) and the `acceptance_criteria` 1:1 verbatim hard rule (exactly one entry per criterion line, verbatim, never split/merge/reword/add/drop; array length equals the task's criterion-line count).
- **`skills/stride-workflow/SKILL.md`, `skills/stride-completing-tasks/SKILL.md`, `skills/stride-subagent-workflow/SKILL.md`** (W1127 — G222/D66 parity) — The reviewer dispatch in Step 6 (stride-workflow) and Phase 3 (stride-subagent-workflow) now passes **all 8** review fields the task supplies (`acceptance_criteria`, `pitfalls`, `patterns_to_follow`, `testing_strategy`, `security_considerations`, `description`, `what`, `why`) instead of 4; the `reviewer_result` extraction in stride-workflow is now a mechanical **whole-object copy** with a mandatory self-check (every reviewer section present; submitted `project_checks` count equals the reviewer's; `acceptance_criteria` count equals the task's criterion-line count — the W1099 `6/5` guard); `stride-completing-tasks` gains a **MANDATORY pre-submission self-check (hard gate)**; and `stride-workflow` gains the D66 re-review rule (a re-review must pass `acceptance_criteria` unchanged and keep the array identical to the task's canonical list). Mirrors canonical stride G222 (W1072–W1076) + the D66 self-check, with pi framing (the inline `stride-task-reviewer` skill name).
- **`README.md`** — Documented the corrected hook timeout table (`after_doing` 300s) + time-budget note, the gitignored hook state artifacts and their exclusion from the snapshot, and the claim-time base-ref refresh semantics (including that the `jq` persisted-output fallback is N/A for Pi).
- **`.gitignore`** — Added `.stride-diff-upload-state`, `.stride-env-cache`, and `.stride-changed-files.json`.

### Forcing function

The new `stride-completing-tasks` pre-submission **hard gate** will cause previously-passing **thin or count-inconsistent** self-reviews to fail at submit time. This is intended — the Kanban server now hard-rejects such reports, so the local gate catches them before the `/complete` call rather than after a server `422`.

### Backward compatibility

Hook-bridge wire shapes are additive: the success hook-result JSON gains `commands_output` (existing `exit_code`/`output`/`duration_ms` retained for the after_goal forwarding consumer); the failure shape is unchanged. `.stride-diff-upload-state` is a new gitignored temp file. The reviewer-prompt and skill changes are documentation/prompt tightening — `reviewer_result` is still persisted verbatim as `:jsonb`. The hook-bridge test suites pass (`node --test extensions/hook-bridge/*.test.ts` → 115/0).

### Source

Goal G233 (W1125, W1126, W1127, D78, D79, D80) — the Pi port of canonical stride v1.24.0–v1.28.0.

## [1.5.0] - 2026-06-08

Parity release: brings the Pi variant to G220/G219 parity for the reviewer `project_checks` `not_applicable` status and full-checklist emission (canonical: stride v1.23.0, commit a4e7e6f, W1057). Feature minor (1.4.0 → 1.5.0).

### Updated

- **`extensions/subagent-dispatch/agents/stride-task-reviewer.md`** and **`skills/stride-task-reviewer/SKILL.md`** (kept field-for-field in agreement — the dispatched ext-agent and the inline Pi skill describe the SAME structured block) — The `project_checks[]` per-entry `status` enum gains a third value, **`not_applicable`**, alongside `met` / `not_met`, and the reviewer is now required to **emit one entry for every top-level `CODE-REVIEW.md` bullet — never omit one**. Previously, with only `met` / `not_met` available, the reviewer silently dropped bullets that had no bearing on the diff under review (a small one-line fix surfaced only 2 of ~9 checks), so the Kanban review queue's "Code review" panel rendered a partial, ambiguous checklist. Now bullets that do not apply are marked `not_applicable` with a one-line reason in `evidence`; `not_applicable` is **approval-neutral** — it produces no paired `issues[]` entry and never contributes to `changes_requested` (only `not_met` does). `schema_version` bumps `"1.3"` → `"1.4"`, and both worked examples demonstrate a `not_applicable` row.
- **`README.md`, `AGENTS.md`, `skills/stride-completing-tasks/SKILL.md`, `skills/stride-workflow/SKILL.md`, `skills/stride-subagent-workflow/SKILL.md`** — All example/prose `schema_version` strings bumped `"1.3"` → `"1.4"` in lockstep so no stale `"1.3"` remains; the README and AGENTS reviewer summaries now note the `met`/`not_met`/`not_applicable` enum and full-checklist emission.

### Backward compatibility

Documentation/agent-prompt change only — no wire-shape, hook, `.stride.md`, `.stride_auth.md`, `.gitignore`, or extension-code changes (the `extensions/*/package.json` versions are independent of the plugin version and were not touched). The change is additive: `reviewer_result` is stored as `:jsonb` by the Kanban server and persisted verbatim (the v1.4.0 passthrough change), so the new `not_applicable` status value flows through with no consumer edit. Payloads from reviewers on the prior `"1.3"` schema (emitting only `met` / `not_met`) remain valid. The Kanban review-queue panel renders `not_applicable` as a neutral "N/A" pill (kanban-side, ships independently).

### Source

W1064 under goal G220 — the Pi port of W1057 (reviewer `not_applicable` status + full-checklist emission) from goal G219. The canonical implementation is stride v1.23.0 (commit a4e7e6f).

## [1.4.0] - 2026-06-08

Bundled release covering two ports from the main `stride` plugin (G217 + G218 parity).

### Added

- **`extensions/hook-bridge/changed-files.ts`** (W1047 / D61) — `putChangedFiles` now uploads the per-file diff snapshot to `/api/tasks/:id/changed_files` as a **transport-encoded envelope** — `{"changed_files":{"encoding":"base64","data":"<base64>"}}` — instead of the raw `{"changed_files":[...]}` array. An edge request filter (WAF) in front of the Stride server can misread a dense code diff as an attack payload and silently drop the upload, leaving `changed_files` empty in the review queue; base64-wrapping the body (via `Buffer.from(JSON.stringify(files)).toString("base64")`) neutralizes that false positive while the server decodes it back to the identical list. Falls back to the raw `{"changed_files":files}` object (never a bare array) if encoding fails, and a non-2xx response (and any fetch error) is surfaced via `console.error` without throwing — the bearer token is never logged. `changed-files.test.ts` asserts the encoded envelope, raw-text absence, base64 round-trip, and the non-2xx warning (`node --test` 79/0).

### Changed

- **`skills/stride-workflow/SKILL.md`, `skills/stride-subagent-workflow/SKILL.md`** (W1055 / D63) — The "Extracting the structured review block" guidance built `reviewer_result` from an enumerated copy-list of structured keys. Pi's lists already included `project_checks`, so there was no active drop, but the enumerated pattern is the latent defect that silently dropped `project_checks` on sibling plugins. Both skills now use a **verbatim passthrough**: copy the reviewer's entire parsed JSON object into `reviewer_result` and overlay only the legacy summary fields — so any field the schema gains flows through automatically with no consumer edit.
- **`extensions/subagent-dispatch/agents/stride-task-reviewer.md`, `skills/stride-task-reviewer/SKILL.md`** (W1055 / W1049) — Both reviewer surfaces gain an explicit **consumption invariant**: the canonical schema is the only place the structured key-set is enumerated, and the completion path MUST persist the reviewer's emitted JSON verbatim and MUST NOT maintain its own allow-list of keys to copy.

### Backward compatibility

Wire-shape: the `changed_files` envelope requires a Stride server that accepts the `base64` / `gzip+base64` encodings on `/changed_files` (ships in the kanban repo); the raw-object fallback path remains compatible with the prior shape. The `reviewer_result` changes are documentation/skill-instruction only — `project_checks[]` already existed, was already enumerated by Pi, and is already rendered by the review queue; this release hardens the pattern so it cannot regress. No `.stride.md` / `.stride_auth.md` / `.gitignore` changes required. Not distributed through a marketplace.

### Source

W1047 (D61 base64 changed_files transport port), W1055 (D63 passthrough hardening + W1049 consumption invariant). Mirrors the main `stride` plugin's 1.22.0 (D61) and 1.22.1 (project_checks) releases.

## [1.3.0] - 2026-06-07

Parity + correctness release. Closes the full stride-pi-vs-stride gap audit (goal G166): brings every skill, agent, and TypeScript extension up to the canonical Claude Code plugin's feature set — schema_version 1.3 review reports with `security_considerations`, the missing `task-enricher` subagent, the `## after_goal` `GOAL_*` env fix, claim-baseline `changed_files` anchoring, and a zero-config default install — while keeping the intentional Pi-specific adaptations explicit.

### Added

- **`task-enricher` subagent (W1013, W1014)** — the previously-missing fifth agent. New `extensions/subagent-dispatch/agents/stride-task-enricher.md` ports the canonical four-phase enrichment procedure (intent parse → six-step codebase exploration → complexity → 17-item checklist incl. `security_considerations`) to the Pi agent format, and a matching inline `stride-enriching-tasks` skill path. `task-enricher` is wired into the dispatch registry (extracted to a pi-free `extensions/subagent-dispatch/agents-registry.ts`, imported by `index.ts`), so the dispatch tool now resolves **5** agents. First-ever subagent-dispatch test suite added (`index.test.ts`).
- **`security_considerations` as a first-class review_queue-scored field** across the creation, enrichment, decomposition, and review skills/agents (W1007, W1008, W1011) — added to the scored-field banners, the per-task field templates, every worked example, the Embedded-Object-Formats subsection (array-of-strings, with the `"None — …"` escape hatch), and the `## Consuming Provided Context` (`--dir` bundle) sections.
- **Doc-level orchestrator gating** on every internal sub-skill (W1007, W1008, W1015, W1016, W1017, W1018) — `INTERNAL` frontmatter descriptions, `## STOP — orchestrator check` blocks, and `skills_version: 1.0`. This is deliberately **doc-level only**: stride-pi does not ship the Claude plugin's PreToolUse skill-gate hook (Pi has no equivalent), so the gating is framing, not enforcement.

### Fixed

- **`after_goal` now actually forwards `GOAL_*` env (W1019)** — the 1.2.0 changelog claimed `GOAL_ID` / `GOAL_IDENTIFIER` / `GOAL_TITLE` / `GOAL_DESCRIPTION` were forwarded into the `## after_goal` child process, but no code parsed the server's `hook.env`. New `extractGoalEnvFromResult` in `after-goal-detector.ts` sources `GOAL_*` (plus `BOARD_*` / `COLUMN_*` / `AGENT_NAME`) verbatim from `hook.env`; omitted canonical keys default to empty strings; prototype-pollution keys and non-string values are dropped; the API token is never injected. `buildHookEnv` / `runHook` gained an `extraEnv` parameter.
- **`after_goal` env-cache deletion ordering on the mark_reviewed route (W1019)** — the env cache was deleted *before* `after_goal` ran on `/mark_reviewed`. Extracted the post-hook sequence into a pure, import-free `after-goal-runner.ts` (`runAfterGoalAndCleanup`) that runs `after_goal` first, then cleans up — mirroring canonical `stride-hook.sh` ordering.
- **`TASK_BASE_REF` persistence so `changed_files` anchors to the claim baseline (W1020)** — `changed-files.ts` read `TASK_BASE_REF` to anchor diffs, but nothing computed or persisted it, so the snapshot always fell back to `HEAD~1` and mis-reported the delta whenever the commit count since claim ≠ 1. `index.ts` now runs `git rev-parse HEAD` at claim time, adds `TASK_BASE_REF` to `TASK_ENV_KEYS`, and persists it via `writeEnvCache` (with `taskToEnv` refactored to a git-free `TASK_FIELD_MAP`). Empty refs preserve the `HEAD~1` fallback.
- **Missing required completion fields (W1016)** — every `/complete` JSON example in `stride-completing-tasks` omitted `completion_summary`, `actual_complexity`, and `actual_files_changed` (a copy-paste-level bug that fails strict validation); added to both examples plus `skills_version`. The dispatched `reviewer_result` shape was upgraded from the thin legacy envelope to the full structured block with the "do not send only the thin envelope" warning.

### Changed

- **Reviewer review-report contract upgraded to `schema_version` 1.3 (W1009, W1010, W1015, W1017)** — both reviewer variants (the dispatched ext-agent and the inline skill) emit the full canonical fenced ```json block: `status`, `issue_counts`, `issues[]` with the 7-value category enum (incl. `security` and `project_check`), `acceptance_criteria[]`, `project_checks[]` (CODE-REVIEW.md mechanism), and the four per-section verdicts (`testing_strategy` / `patterns` / `pitfalls` / `security_considerations`). The two variants are reconciled to describe the **same** block (no dual-variant contradiction). The orchestrator (`stride-workflow` Step 6) and `stride-subagent-workflow` gained the structured-block extraction + legacy↔structured field mapping and parse-failure fallback.
- **`task-decomposer` and `hook-diagnostician` fleshed out to canonical depth (W1011, W1012)** — the decomposer gained the full methodology (scope analysis, boundary identification, dependency ordering, complexity table, dependency-graph patterns, special cases, a complete worked example) and removed a duplicate `## Constraints` header; the diagnostician gained the 6-category Failure Pattern Catalog, structured-JSON-vs-raw-text input detection (documenting **both** the Pi hook-bridge result shape and the cross-plugin `stride-hook.sh` shape), timeout thresholds, and two worked examples.
- **Default install now ships the extensions (W1021)** — `install.sh` installs the `hook-bridge` + `subagent-dispatch` extensions **by default**, so `.stride.md` lifecycle hooks auto-fire out of the box (matching the Claude plugin's zero-config wiring). Added a `--no-extensions` (alias `--skills-only`) opt-out; `--with-extension` is kept as a deprecated no-op. Removed the empty `prompts` declaration from `package.json` and the unused `.gitkeep`-only `prompts/` and top-level `agents/` placeholder dirs.
- **`stride-claiming-tasks` sends `skills_version` on every claim (W1018)** with a stale-skills handling pointer.

### Validation & Tests

- **All `node --test` suites green: 85/85** (hook-bridge 79, subagent-dispatch 6). New coverage: `extractGoalEnvFromResult` + `runAfterGoalAndCleanup` (W1019, 13 tests), `TASK_BASE_REF` round-trip + anchored-diff (W1020, 2 tests), and the `AGENT_NAMES` registry resolution (W1014, 6 tests).
- **`dispatch_agent` event contract verified live (W1022)** — ran `pi --mode json -p` against `pi-coding-agent@0.67.68` and confirmed the final assistant answer arrives as a `message_end` event with `message.content[].text`, validating `extractMessageText`'s filter. The full content-bearing happy-path and the `tool_result_end` name remain unverified on the test box (no working LLM provider) and are documented as such in `docs/smoke-test-w277-dispatch-agent.md` and `docs/validation-phase3.md`.

### Intentional Pi-specific deviations (not gaps)

- **Doc-level gating, no enforcement hook.** Internal sub-skills carry `## STOP — orchestrator check` framing and `INTERNAL` descriptions, but stride-pi does **not** ship the Claude plugin's PreToolUse skill-gate (Pi has no PreToolUse hook). The gate is documentation, by design.
- **Dual dispatch/inline path.** Pi has no native subagent dispatch, so every subagent role ships **both** as a dispatched `dispatch_agent` extension agent and as an inline skill fallback (`--no-extensions`). The work and output shape are identical; only isolation differs.
- **hook-bridge re-platforming.** Lifecycle hooks run via the `hook-bridge` Pi extension intercepting the curl `tool_call`/`tool_result` events (with a placeholder `*_result` in the request body), rather than the Claude plugin's `hooks.json`. The single `HOOK_TIMEOUT_MS = 120000` deadline replaces the server-supplied per-hook timeouts.

### Source

G166 / W1007–W1023. Final parity audit, version bump, and CHANGELOG/README/AGENTS update closing the stride-pi-vs-stride gap analysis.

## [1.2.1] - 2026-05-25

### Updated

- **`skills/stride-creating-tasks/SKILL.md`** (W869) — Adds a top-of-file "⚠️ REVIEW QUEUE SCORING" callout that names the four fields the review_queue dashboard scores on every completion (`acceptance_criteria`, `testing_strategy`, `pitfalls`, `patterns_to_follow`) and frames the consequence of omitting any of them: a visible, public, persistent **empty pill** on the dashboard that does not get back-filled later. Reinforces with four new bullets in the existing **Red Flags - STOP** list and four new rows in the existing **Rationalization Table**. Wording matches the stride/ Claude Code variant for cross-plugin consistency.
- **`skills/stride-enriching-tasks/SKILL.md`** (W870) — Adds a top-of-file "⚠️ REVIEW QUEUE SCORING — ENRICHMENT IS THE LAST CHANCE" callout. Promotes the four scored fields to individual mandatory-for-review items in the Phase 4 16-item pre-submission checklist (replacing the prior single-line bundling), each with its specific empty-pill condition. Adds four new Red Flags - STOP bullets.
- **`skills/stride-creating-goals/SKILL.md`** (W871) — Adds a top-of-file "⚠️ REVIEW QUEUE SCORING — NESTED TASKS ARE NOT EXEMPT" callout stressing the four-field minimum bar applies to every nested task individually — no "it's just a subtask" discount. Strengthens Task Nesting Rules with a per-field block enumerating each scored field with its empty-pill condition. Adds four new Red Flags - STOP bullets and four new Rationalization Table rows.

### Backward compatibility

Content-only release. No hook script, parser contract, env-var matrix, API field shape, or workflow step changed — every behavior is byte-identical to 1.2.0. The three SKILL.md edits strengthen guidance only; existing task-creation, enrichment, and goal-creation calls continue to validate without modification. No `.stride.md`, `.stride_auth.md`, or `.gitignore` changes are required.

### Source

G166 / W869 / W870 / W871 / W872. Patch release — documentation-only emphasis updates across three SKILL.md files. The change set mirrors the stride/ plugin's 1.17.3 release (Claude Code variant) and the goal is to raise the floor on the four fields the review_queue dashboard scores at completion, so empty pills become rare rather than common.

## [1.2.0] - 2026-05-22

### Added

- **`## after_goal` hook section** — fifth `.stride.md` hook, fires after the parent goal's final child task completes. Blocking, same single-bash-fence parsing rule as the four existing hooks. The `stride-pi-hook-bridge` extension's `tool_result` handler now inspects the response payload of `/complete` and `/mark_reviewed` for an `after_goal` entry and executes the local `## after_goal` section as a blocking hook when present (W797). The extension emits structured JSON (`{hook, status, exit_code, output, failed_command?, duration_ms}`) on stdout so the Pi agent can forward the result via `PATCH /api/tasks/:goal_id/after_goal` to flip the parent goal to Done. Missing section is a clean no-op (back-compat). For users not installing the hook-bridge extension, the agent runs the after_goal lifecycle manually using the five-step procedure documented in `skills/stride-workflow/SKILL.md` Step 9.
- **`responseHasAfterGoal(content, details)`** — new module in `extensions/hook-bridge/after-goal-detector.ts` (W797 implementation, W798 refactor for testability). Handles the three transport shapes that pi's existing `extractTaskEnvFromResult` handles: structured `details.output` (preferred), raw `content` (fallback), and the Bash-tool `{stdout: "<inner-json>"}` wrapper. Returns false on any parse failure — additive behavior preserves pre-W797 routing for the four existing hooks.
- **`StrideHookName` widened** to include `"after_goal"` in `extensions/hook-bridge/curl-matcher.ts`. `detectStrideHook` still routes only the four URL-driven hooks; the new value flows in via the response-payload detector.
- **`GOAL_*` env vars** — `GOAL_ID`, `GOAL_IDENTIFIER`, `GOAL_TITLE`, `GOAL_DESCRIPTION` intended to be forwarded into the `## after_goal` child process environment, sourced verbatim from the server-supplied `hook.env`. `BOARD_*`, `COLUMN_*`, `AGENT_NAME`, and `HOOK_NAME` remain present across all five hooks. **Correction (W1019, see [1.3.0]):** this forwarding was documented but never implemented in 1.2.0 — `buildHookEnv` merged only the six `TASK_*` keys plus `HOOK_NAME` and nothing parsed `hook.env` for the after_goal entry, so `GOAL_*` were empty at runtime. The 1.3.0 fix actually implements it.
- **`skills/stride-workflow/SKILL.md`** (W799) — Step 7 (Execute Hooks) opens with a Hooks Reference table listing all five hooks (timing/blocking/timeout/purpose), Hook Environment Variables matrix (`TASK_*` vs `GOAL_*` per hook), and Canonical Hook Examples block. Step 9 (Post-Completion Decision) gains a subsection covering the goal-Done transition with two explicit paths: **with-extension** (auto-fires via W797 routing) and **without-extension** (5-step manual procedure: detect → read → export → execute → POST). Examples explicitly note the hook is general-purpose (Slack notifications, artifact archival, release pipelines, project-level smoke tests are all valid uses).
- **`AGENTS.md`** (W799) — Hook Execution section rewritten to describe both paths (with-extension auto-fires all 5 hooks, without-extension runs the manual procedure) with explicit after_goal coverage in both, plus cross-reference to SKILL.md Step 7+9.
- **`extensions/hook-bridge/index.test.ts`** (W798) — 13 new tests in a `describe("responseHasAfterGoal", ...)` block covering: wrapped Bash-tool payload, raw API JSON payload, `details.output` preferred over content, fallback when `details.output` is missing, absent after_goal, empty hooks array, missing hooks key, malformed outer JSON, malformed inner stdout JSON (falls back cleanly), both candidates empty, non-string `details.output` skipped, defensive non-object entries in the hooks array, and candidate iteration order. Suite total: 64/64 pass (51 prior + 13 new) via `node --test --experimental-strip-types`.

### Backward compatibility

A `.stride.md` without a `## after_goal` section continues to work unchanged. The four existing hook routes produce behaviorally identical output (empirically confirmed by all 51 pre-existing tests passing unchanged after the new W797 routing block was added). Older agent runtimes that don't speak the after_goal protocol — including those that don't make the PATCH POST — are covered by the server-side grace-window worker, which promotes the goal to Done automatically with a synthetic attempt tagged `source: "after_goal_grace_worker"`.

### Note on the v1.1.0 tag gap

Commit `<sha> Release 1.1.0` was committed but never tagged on origin (latest origin tag was v1.0.0 before this release). This v1.2.0 release captures the prepared v1.1.0 work alongside the new after_goal feature, so installing v1.2.0 picks up both.

### Migration

Install via your normal stride-pi install flow. No `.stride.md`, `.stride_auth.md`, or `.gitignore` changes are required. To opt into the new hook, add a `## after_goal` section to `.stride.md`. Users with the `stride-pi-hook-bridge` extension installed get automatic execution; users without it follow the manual five-step procedure documented in `skills/stride-workflow/SKILL.md` Step 9.

### Source

G166 / W797 (extension hook-bridge routing in index.ts + curl-matcher.ts), W798 (13-test responseHasAfterGoal coverage in index.test.ts + extraction to after-goal-detector.ts), W799 (SKILL.md + AGENTS.md), W800 (this release). Pattern mirrors the Claude plugin's v1.17.1 release.

## [1.1.0] - 2026-05-22

### Added

- **`extensions/hook-bridge/changed-files.ts`** — New helper module mirroring the bash `capture_changed_files` / `finalize_after_doing` helpers in `stride/hooks/stride-hook.sh` byte-identically for the on-the-wire encoding. Exports `captureChangedFiles(baseRef, cwd)` (tracked + staged + unstaged + untracked working-tree-relative diff with the 500-line truncation marker and binary placeholder from `docs/diff-contract.md`, `HEAD~1` fallback when `baseRef` is empty or unresolvable, `[]` on any git failure), `extractApiBase` / `extractToken` (regex extraction from the intercepted `/complete` curl), `putChangedFiles` (fetch-based `PUT /api/tasks/:id/changed_files` with body shape `{ changed_files: [...] }` per `docs/api/put_tasks_id_changed_files.md` — the bash hook sends a bare array, corrected here), `finalizeAfterDoing` (orchestrates capture → write `.stride-changed-files.json` → PUT, with try/catch at every layer so capture or upload failure cannot veto the agent `/complete` curl), and `readFinalizerEnv` (reads `TASK_ID` and `TASK_BASE_REF` directly from `.stride-env-cache` without touching the existing `TASK_ENV_KEYS` allowlist).
- **`extensions/hook-bridge/changed-files.test.ts`** — 35 new `node:test` cases (51 total in the suite) covering every capture path, the truncation marker, both binary-file paths, the `HEAD~1` fallback, the no-changes empty return, the git-binary-missing fallback (via `PATH=/nonexistent`), URL/token regex extraction, all `putChangedFiles` swallow paths (404, 500, network rejection, missing-token / missing-task-id / missing-base skip), the full `finalizeAfterDoing` end-to-end with snapshot file write, and the `readFinalizerEnv` happy / missing / EISDIR paths. Fetch is mocked via a `stubFetch` helper that swaps `globalThis.fetch` in `beforeEach` and restores in `afterEach` — no real network traffic in any test.

### Changed

- **`extensions/hook-bridge/index.ts`** — In the `tool_call` / `after_doing` branch, after `runHook` succeeds (or no hook is configured) call `finalizeAfterDoing` inside a `try`/`catch` so capture and PUT failures cannot return `{ block: true, reason }`. The agent `/complete` curl now ships per-file diffs to `/api/tasks/:id/changed_files` automatically — no agent-side `--argjson cf` or `cat .stride-changed-files.json` required.
- **`skills/stride-completing-tasks/SKILL.md`** — Added a new "Per-File Diff Capture (Automatic)" subsection under "How Hooks Fire" documenting the four-step capture-and-upload sequence the hook-bridge now performs, including the explicit pitfalls (no config-file reads, no curl rewriting, no new runtime env vars). Updates the `after_doing` bullet to point at the new subsection so agents know diff capture is handled for them.
- **`package.json`** — Version bumped from `1.0.0` to `1.1.0`.

### Why this release

`1.0.0` shipped the foundational hook-bridge that automatically runs the four `.stride.md` lifecycle hooks for Pi users. This release puts stride-pi on the G161/G162 hook-PUT architecture day-one: after `after_doing` succeeds, the extension captures per-file diffs against the task base ref and PUTs them to `/api/tasks/:id/changed_files` as a fire-and-forget side effect — independent of, and immune to clobbering by, the agent `/complete` body. Pi-completed tasks now show inline diffs in the Stride review queue without any agent-side wiring. The deprecated G148/W719 agent-inline `changed_files` pattern is bypassed entirely for Pi users from this version forward.

### Source

Stride W741 (capture + PUT implementation) + W742 (test coverage). Cross-plugin parity for the main `stride` plugin G161/G162 hook-PUT rollout. No marketplace-pin step — `stride-pi` is not distributed via `stride-marketplace`.

## [1.0.0] - 2026-05-20

### Added

- **Stride lifecycle skills (`skills/`)** — 11 skills covering the full Stride task lifecycle: `stride-workflow` (orchestrator), `stride-claiming-tasks`, `stride-completing-tasks`, `stride-creating-tasks`, `stride-creating-goals`, `stride-enriching-tasks`, `stride-subagent-workflow`, `stride-task-explorer`, `stride-task-reviewer`, `stride-task-decomposer`, and `stride-hook-diagnostician`. Ported from `stride-codex` and adapted for Pi's skill-activation model (auto-discovery via `~/.pi/agent/skills/` and `.pi/skills/`, plus `/skill:name` invocation). Sub-agents (`task-explorer`, `task-reviewer`, `task-decomposer`, `hook-diagnostician`) ship as inline Pi skills per ADR-001 model 2a — Pi has no separate sub-agent surface, so the orchestrator dispatches them by invoking the matching skill.
- **`AGENTS.md`** — Pi-edition agent context that Pi auto-loads from `~/.pi/agent/AGENTS.md` and from `AGENTS.md` walked up the project tree. Documents Stride's API authorization model, when to invoke the workflow orchestrator, and the inline sub-agent dispatch convention.
- **`install.sh`** — One-line installer (`curl … | bash`) with `--project` flag. Global mode copies skills to `~/.pi/agent/skills/` and `AGENTS.md` to `~/.pi/agent/AGENTS.md`; project mode targets `.pi/skills/` and project-root `AGENTS.md`. Idempotent — re-running upgrades in place.
- **`extensions/hook-bridge/`** — Pi extension that intercepts the four Stride API curl calls (`claim`, `complete`, `mark_reviewed`, `unclaim`) on Pi's `tool_call` / `tool_result` events and runs the matching `.stride.md` hook section automatically. `after_doing` failure vetoes the `/complete` curl via `{ block: true, reason }`; the other three hooks run post-call and log failures without blocking. 120 s per-hook timeout with SIGTERM → SIGKILL escalation. Task metadata is cached to `.stride-env-cache` after a successful claim so subsequent hook commands see `$TASK_IDENTIFIER`, `$TASK_TITLE`, etc., and the cache is deleted after `after_review`. This turns the four Stride lifecycle hooks from advisory checks the agent had to remember into automatic quality gates — the most user-visible feature of the 1.0.0 release.
- **`extensions/subagent-dispatch/`** — Pi extension implementing the `dispatch_agent` tool the orchestrator skill uses to dispatch the four inline sub-agent skills under the ADR-001 model 2a path.
- **`README.md`** — Pi-specific install, setup, and usage walkthrough including the `.stride_auth.md` / `.stride.md` configuration contract.
- **`docs/ADR-001-subagent-model.md`, `docs/ADR-002-hook-mechanism.md`** — Architecture decision records for the inline sub-agent skill model and the `pi.on(tool_call)` hook-bridge mechanism.

### Changed

- **`package.json`** — Version bumped from `0.4.0` to `1.0.0`. Marks the first stable release of stride-pi; the wire shape (Stride API contracts, `.stride.md` hook sections, `.stride-env-cache` format) is the supported public surface from this version forward.

### Why this release

`0.1.0`–`0.4.0` were the bring-up sequence: initial skill port, removal of the user-private `stride-development-guidelines` reference, hook-bridge introduction, and structured review-report emission. `1.0.0` is the first release that bundles all foundational components — skills, AGENTS.md, install.sh, sub-agent model, and the hook-bridge quality gate — into a single supported surface for Pi users. Future minor/patch versions track the wire-shape compatibility promise from here.

## [0.4.0] - 2026-05-19

### Changed

- **`skills/stride-task-reviewer/SKILL.md`** — Rewrote Step 6 ("Produce Structured Review") and the Outputs section to require an unconditional fenced ```json block alongside the existing markdown prose. The block matches the canonical `reviewer_result` schema documented in [`stride/agents/task-reviewer.md`](https://github.com/cheezy/stride/blob/main/agents/task-reviewer.md) — `schema_version`, `summary`, `status`, `issue_counts`, `issues[]` (with `severity`/`category` enums), and `acceptance_criteria[]` (with `met`/`not_met` enum). Includes a verbatim worked `changes_requested` example. The prose summary line is preserved above the JSON block so orchestrator fallback paths that grep substring summaries continue to work when JSON parsing fails. The dispatched-shape `reviewer_result` now carries both the legacy summary fields and the structured fields parsed from the JSON block. No pi-specific schema variant introduced — the canonical schema is cited by path.
- **`skills/stride-subagent-workflow/SKILL.md`** — Added an "Extracting the structured review block" subsection to Phase 3 (Code Review). The orchestrator now extracts the first fenced ```json fence from the reviewer's response and populates `reviewer_result` in the completion PATCH payload with both (a) the legacy summary fields (`summary`, `issues_found` from `sum(issue_counts.values())`, `acceptance_criteria_checked` from the length of the structured array) and (b) the structured fields verbatim (`status`, `issue_counts`, `issues`, `acceptance_criteria`, `schema_version`). Includes a Pi-specific note that the inline-skill model means the reviewer's response IS the current context (same first-```json-fence extraction applies), a worked example, and a documented fallback path that keeps older agent versions and parse failures working: substring-match the prose summary, omit structured fields from the PATCH (never empty placeholders), do not abort the completion.
- **`package.json`** — Version bumped from `0.3.0` to `0.4.0`.

### Source

Ported from stride 1.13.0 (commits 9c19359 "Define structured JSON review-report schema in task-reviewer agent" and 8e94eca "Extract structured review block into reviewer_result PATCH payload"). Cross-plugin parity for Stride W685/W686 (implemented in stride-pi as W699). Note: the [0.3.0] hook-bridge release was tagged separately at HEAD~0 immediately before this commit to catch up the missing tag.

## [0.3.0] - 2026-05-17

### Added

- **`extensions/hook-bridge/`** — New Pi extension that intercepts Stride API curl calls on Pi's `tool_call` / `tool_result` events and runs the matching `.stride.md` hook section automatically. `after_doing` failure vetoes the `/complete` curl via `{ block: true, reason }`; `before_doing`, `before_review`, and `after_review` run post-call and log failures without blocking. 120 s per-hook timeout with SIGTERM → SIGKILL escalation. Task metadata cached to `.stride-env-cache` after a successful claim so subsequent hook commands see `$TASK_IDENTIFIER` etc., and the cache is deleted after `after_review`. 16 unit tests (`npm test --prefix stride-pi`). See `docs/ADR-002-hook-mechanism.md` for the design decision.

### Changed

- **`package.json`** — Bumped version 0.2.0 → 0.3.0. Replaced the directory-glob `pi.extensions: ["./extensions"]` with explicit per-extension paths (`./extensions/subagent-dispatch`, `./extensions/hook-bridge`) so the manifest declares exactly which extensions ship.
- **`skills/stride-claiming-tasks/SKILL.md`** — Rewrote the hook-execution sections to describe automatic firing via `hook-bridge` as the default. Manual line-by-line execution is now documented as a fallback for environments where the extension is not loaded.
- **`skills/stride-completing-tasks/SKILL.md`** — Same treatment. The agent now provides placeholder `after_doing_result` / `before_review_result` values because the extension runs the hooks and decides whether to veto the `/complete` curl. Manual execution remains as a fallback.

### Why this release

Before this release, the four Stride lifecycle hooks were advisory on Pi — the skills told the agent to run them manually before each API call, and an agent under pressure could (and did) skip them. With `hook-bridge` loaded, hooks fire automatically as a side effect of the agent's curl invocations and a failed `after_doing` blocks the `/complete` curl outright. This matches the quality-gate semantics already shipped by `stride-copilot` and `stride-gemini`.

## [0.2.0] - 2026-05-08

### Removed

- **`skills/stride-workflow/SKILL.md`** — Removed all three references to the user-private `stride-development-guidelines` skill: the Step 5 ("Activate Development Guidelines") section, the corresponding flowchart node, and the Quick Reference Card line. That skill is project-local to the plugin author's machine and is not distributed with this plugin, so end users would have seen Step 5 instructing them to activate a skill that does not exist for them. The Step 5 slot is left empty rather than renumbered to avoid breaking step-number cross-references elsewhere in the file.

### Changed

- **`package.json`** — Bumped version from 0.1.0 to 0.2.0.

### Why this release

Cross-skill references to non-plugin skills break the workflow for end users. This guard rail is being applied to all five Stride plugins (`stride`, `stride-codex`, `stride-gemini`, `stride-opencode`, `stride-pi`) in a coordinated release.

## [0.1.0] - prior

Initial Pi Coding Agent edition (no CHANGELOG entries before 0.2.0).
