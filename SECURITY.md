# Security Model

This document describes what the **stride-pi** hook-bridge extension sends over the network for its claim heartbeat, its session signal and its step events, for a reviewer deciding whether to install it. Every claim is backed by the extension's own code: [`extensions/hook-bridge/heartbeat.ts`](extensions/hook-bridge/heartbeat.ts), which holds the heartbeat, [`extensions/hook-bridge/session-signal.ts`](extensions/hook-bridge/session-signal.ts), which holds the session signal, [`extensions/hook-bridge/step-events.ts`](extensions/hook-bridge/step-events.ts), which holds the step events, [`extensions/hook-bridge/hook-outcome.ts`](extensions/hook-bridge/hook-outcome.ts), which holds the hook outcomes, and [`extensions/hook-bridge/index.ts`](extensions/hook-bridge/index.ts) and [`extensions/hook-bridge/hook-runner.ts`](extensions/hook-bridge/hook-runner.ts), which call it.

## Trust boundary

- **What runs on your machine:** the extensions (TypeScript, loaded by Pi), and the shell commands **you** write in your project's `.stride.md`, which the hook-bridge runs around Stride API calls.
- **Where your secret lives:** `.stride_auth.md`, a project-local file you create and never commit. The extension reads its `API URL` and `API Token` lines and never logs the token.
- **Where requests go:** only to the API URL in `.stride_auth.md`.

## The claim heartbeat

While a task is claimed, the hook-bridge posts at most once a minute from Pi's `tool_call` and `tool_result` events, and between a `.stride.md` section's commands on the same 60-second rule.

- **Request:** `POST /api/tasks/<id>/activity` with `Content-Type: application/json`, `User-Agent: curl/8.0 (stride-heartbeat)`, `Authorization: Bearer <token>` and the body `{"claim_id":<n>,"agent_name":"<agent>","events":[{"step":"heartbeat"}],"client":{"plugin":"stride-pi","version":"<v>"}}`. `<id>` and `<n>` are digits; `agent_name` is left out unless it is at most 255 characters of `A-Z a-z 0-9 space . _ : ( ) / + -`; `client` is left out unless the version is at most 40 characters of `A-Z a-z 0-9 . + -`.
- **Never sent:** the tool input or output (the heartbeat is never handed either), hook output, task text, file contents or diffs.
- **Hosts:** the `.stride_auth.md` API URL only, and only when it is `https`, or plain `http` to exactly `localhost` or `127.0.0.1` with an optional port and path. Anything else sends nothing, because the token rides in every heartbeat. Redirects are not followed.
- **The token:** it must match `[A-Za-z0-9._~+/=-]+`, so no CR or LF can reach a header. The request is made in-process with `fetch`, so the token is never on a command line, in a child process's arguments or in a log.
- **Limits:** the post runs in the background with a 2-second limit on the whole request and is never awaited; it never blocks, slows or fails a tool call or a hook.
- **Local files:** `.stride-env-cache` gains `TASK_CLAIM_ID` and `AGENT_NAME`, written only from the claim call's own response, and only when that response's task id is the one claimed and the claim id is a positive whole number. The claim command's output is untrusted: an object inside a cut-off reply or a task's own text is never taken for the reply, nor is a whole reply with a cut-off object after it. Of that reply's `hook.env` block only `AGENT_NAME` is used, and nothing when the block names another task; it never sets `TASK_CLAIM_ID` or the diff base. Under `.stride/`: `.heartbeat-last` (a timestamp), `.heartbeat-stopped`, `.heartbeat-notice`, `.heartbeat-404`, and `heartbeat.log`, which holds fixed fields only: task id, HTTP status, a curl-style exit code and a server error code of `[a-z_]{1,40}`. Never the token, a header or a response body.
- **What reaches the model:** after a 409 with `claim_released`, `claim_expired` or `not_claim_holder`, the fixed line `this task is no longer yours - stop and run the next-task step` is appended once to the next ordinary tool result as a text block. Nothing from the server's response is ever added to it, and it blocks nothing. To keep it off a Stride API call's JSON, the bridge checks whether the bash command calls `/api/tasks` or `/api/agent`; that yes-or-no is all it takes from the tool input.
- **Opt-out:** `STRIDE_LIVE_REPORTING` set to `0`, `false`, `off` or `no`, or a `live_reporting: off` line in `.stride.md` outside a code fence, sends nothing.

## The session signal

While no task is claimed, the hook-bridge posts at most once a minute, on the same events as the heartbeat, so the board can show the session between tasks.

- **Request:** `POST /api/agent_sessions/signal` with the heartbeat's three headers and the body `{"session_key":"<64 hex>","agent_name":"<agent>","activity":"<after_review|after_goal>","client":{"plugin":"stride-pi","version":"<v>"}}`. `agent_name` and `client` follow the heartbeat's charset rules; `activity` is only ever one of those two values.
- **Only the SHA-256 of the session id leaves the machine.** The id is read from Pi's own session manager (`ctx.sessionManager.getSessionId()`), never from the tool input; it must be 1 to 64 characters of `A-Z a-z 0-9 _ . : -` or nothing is hashed. Only the hash is stored and sent. A dispatched subagent (`STRIDE_PI_SUBAGENT=1`) stores no key of its own.
- **Never sent:** the raw session id, the tool input or output, hook output, task text, file contents or diffs.
- **Hosts and token:** exactly as for the heartbeat — the `.stride_auth.md` API URL over `https`, or plain `http` to `localhost` or `127.0.0.1` only; the token is read only from `.stride_auth.md`. Redirects are not followed.
- **Local files** under `.stride/`: `.session-key` (the 64-hex hash, written only in a project with `.stride.md` and never through a symlink), `.session-signal-last` (a timestamp), `.session-signal-404`, and `.heartbeat-completed` (the task and claim ids a successful completion ended). Log lines go to `heartbeat.log` with fixed fields only. None of these is written through a symlinked `.stride/`.
- **What reaches the model:** nothing. A signal never writes a stop notice.
- **Opt-out:** the heartbeat's opt-outs turn it off too.

## The step events

While a task is claimed, the hook-bridge also reports the workflow step: claim finished after a claim, complete started and the skipped steps just before the completion request, explorer or reviewer started and finished around a `dispatch_agent` call, and the outcome of `## after_doing` and `## before_review`.

- **Request:** the heartbeat's route, headers and claim id, `POST /api/tasks/<id>/activity`, with the body `{"claim_id":<n>,"events":[...],"client":{"plugin":"stride-pi","version":"<v>"}}` and no `agent_name`. Each event is `{"step":"<step>","state":"<started|finished|skipped>"}` with, when present, `duration_ms` (an integer in 0..2147483647), `reason_code` (only one of `decision_matrix_skip`, `ran_inline`, `hook_body_empty`, `subsumed_by_task_spec`, `folded_into_prior_step`, `matrix_deviation`) and `reason` (at most 200 code points: a longer one ends at its last whole word within them and is left out when none fits, since half a secret would pass the server's redaction). No hook step is ever sent as `skipped`.
- **Hook outcomes:** `{"step":"after_doing|before_review","state":"started|finished|failed","attempt":<n>}` with `duration_ms` once it has ended; a `failed` one adds `reason_code: "timed_out"` when the hook's time budget ran out, and `failed_command`. **`failed_command` is the failing command line from your `.stride.md`, sent as written (before any variable expansion), cut to 200 code points at a word boundary; the server redacts it.** A command line can hold a secret, so keep secrets out of `.stride.md`. Over 200 code points, a last word the cut would split is dropped whole.
- **What the dispatch hook reads:** from a `dispatch_agent` call, only the `agent` argument, which must match `^[A-Za-z0-9:_.-]{1,64}$`, and Pi's `toolCallId`, which must match `^[A-Za-z0-9_-]{1,64}$`; a value that fails is treated as absent. **The prompt is never read, stored or sent**: it can carry task text or a token. The tool call id only names local files and is never sent. The tool's output is never read.
- **What the completion hook reads:** the completion curl's `-d @<file>` payload, only when it is a plain file (not a symlink) of at most 1 MiB, and of it only `workflow_steps` entries' `name`, `dispatched`, `reason_code` and `reason`.
- **Never sent:** the dispatch prompt, the tool input or output, hook output (stdout or stderr, on success or failure), task text, file contents or diffs.
- **Hosts, token and limits:** exactly as for the heartbeat. Every post has the 2-second limit. The hook outcome posts and `complete started` are awaited and share one 2-second budget per hook run; the others run in the background. None changes a hook's exit code or result, or blocks a tool call.
- **Local files** under `.stride/`: `.step-sent.<task>.<claim>.<name>` (empty markers, made with exclusive create, so a planted symlink is never followed) and `.agent-step.<task>.<claim>.<step>.<id>` (a start time in milliseconds, taken by rename) and `.hook-attempt.<task>.<claim>.<hook>.<n>` (empty files that number each hook run, made with exclusive create). A claim removes every other claim's markers, stamps and attempt files. Log lines go to `heartbeat.log` with `step=<name>` and the heartbeat's fixed fields. Nothing is written or read through a symlinked `.stride/`.
- **Opt-out:** the heartbeat's opt-outs turn it off too.

## Other network calls

The claim's attachment download, the changed-files upload, the after_goal status check and the advisory loop continuation also call the Stride API in-process with `fetch`, at the `.stride_auth.md` API URL; the README describes each. The update check fetches this repository's `package.json` from `raw.githubusercontent.com` with no credentials and no project data. The continuous-mode wait script (`skills/stride-workflow/stride-wait.sh`) calls the same API URL with curl and passes the token on curl's stdin.

## Rules for every request with the token

- **The address and the token come from `.stride_auth.md` together.** If either is missing, or holds a character that does not belong in it, nothing is sent. Neither is taken from the text of a command or from an environment variable.
- **The address must be `https`.** Plain `http` is accepted only for `localhost` and `127.0.0.1`, spelled exactly so.
- **Redirects are not followed**, and every request has a time limit.
- **A file named `.stride_auth.md` is never in the uploaded diff**, in any folder and any letter case, whether or not git tracks it. A file it links to is left out as well, and so is `.stride-env-cache` in the project folder. A copy under another name is an ordinary file, but its token is hidden: in every diff the value on a line with `API Token:`, and the current token wherever it stands, become `[REDACTED]`.
- The `curl` commands the skills give the agent do hold the token in their arguments, which other programs on the computer can read.

## Project folders made by someone else

The extension runs in every project you open, so the files in a project folder are not trusted.

- **No write follows a link.** The state files (in `.stride/`, plus `.stride-env-cache`, `.stride-changed-files.json`, `.stride-diff-upload-state` and `.stride-claim-dirty.json`) are written to a new temporary file and renamed into place, or created only where nothing exists. A link in the place of one is replaced, or taken as an existing marker, and what it points at is left alone. `heartbeat.log` and the skip list are appended to only while they are regular files.
- **The agent's own commands** write a few files in `.stride/` with a plain `>` or `tee`, as the skills say. Before every bash command the bridge removes the links in `.stride/` and those one folder down. A download into `.stride/attachments/` through a link is refused instead.
- **A `.stride` that is a link is not used.** Nothing is read, written or deleted through it, no heartbeat, session signal or step report is sent, and a claim says so on standard error. The changed-files upload and your `.stride.md` commands still run.
- **`.stride-env-cache` is data.** Only the names the extension itself writes are taken from it, and none of it is run. A base commit that `git` could read as an option is not used.
- **Your `.stride.md` is still yours to read first.** Its commands run when you claim and complete tasks, so review it in a project you did not write.
