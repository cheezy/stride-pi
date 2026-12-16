# Security Model

This document describes what the **stride-pi** hook-bridge extension sends over the network for its claim heartbeat, for a reviewer deciding whether to install it. Every claim is backed by the extension's own code: [`extensions/hook-bridge/heartbeat.ts`](extensions/hook-bridge/heartbeat.ts), which holds the heartbeat, and [`extensions/hook-bridge/index.ts`](extensions/hook-bridge/index.ts) and [`extensions/hook-bridge/hook-runner.ts`](extensions/hook-bridge/hook-runner.ts), which call it.

## Trust boundary

- **What runs on your machine:** the extensions (TypeScript, loaded by Pi), and the shell commands **you** write in your project's `.stride.md`, which the hook-bridge runs around Stride API calls.
- **Where your secret lives:** `.stride_auth.md`, a project-local file you create and never commit. The heartbeat reads its `API URL` and `API Token` lines and never logs the token.
- **Where requests go:** only to the API URL in `.stride_auth.md`.

## The claim heartbeat

While a task is claimed, the hook-bridge posts at most once a minute from Pi's `tool_call` and `tool_result` events, and between a `.stride.md` section's commands on the same 60-second rule.

- **Request:** `POST /api/tasks/<id>/activity` with `Content-Type: application/json`, `User-Agent: curl/8.0 (stride-heartbeat)`, `Authorization: Bearer <token>` and the body `{"claim_id":<n>,"agent_name":"<agent>","events":[{"step":"heartbeat"}],"client":{"plugin":"stride-pi","version":"<v>"}}`. `<id>` and `<n>` are digits; `agent_name` is left out unless it is at most 255 characters of `A-Z a-z 0-9 space . _ : ( ) / + -`; `client` is left out unless the version is at most 40 characters of `A-Z a-z 0-9 . + -`.
- **Never sent:** the tool input or output (the heartbeat is never handed either), hook output, task text, file contents or diffs.
- **Hosts:** the `.stride_auth.md` API URL only, and only when it is `https`, or plain `http` to exactly `localhost` or `127.0.0.1` with an optional port and path. Anything else sends nothing, because the token rides in every heartbeat. Redirects are not followed.
- **The token:** it must match `[A-Za-z0-9._~+/=-]+`, so no CR or LF can reach a header. The request is made in-process with `fetch`, so the token is never on a command line, in a child process's arguments or in a log.
- **Limits:** the post runs in the background with a 2-second limit on the whole request and is never awaited; it never blocks, slows or fails a tool call or a hook.
- **Local files:** `.stride-env-cache` gains `TASK_CLAIM_ID` and `AGENT_NAME`, written only from the claim call's own response, and only when that response's task id is the one claimed. Under `.stride/`: `.heartbeat-last` (a timestamp), `.heartbeat-stopped`, `.heartbeat-notice`, `.heartbeat-404`, and `heartbeat.log`, which holds fixed fields only: task id, HTTP status, a curl-style exit code and a server error code of `[a-z_]{1,40}`. Never the token, a header or a response body.
- **What reaches the model:** after a 409 with `claim_released`, `claim_expired` or `not_claim_holder`, the fixed line `this task is no longer yours - stop and run the next-task step` is appended once to the next ordinary tool result as a text block. Nothing from the server's response is ever added to it, and it blocks nothing. To keep it off a Stride API call's JSON, the bridge checks whether the bash command calls `/api/tasks` or `/api/agent`; that yes-or-no is all it takes from the tool input.
- **Opt-out:** `STRIDE_LIVE_REPORTING` set to `0`, `false`, `off` or `no`, or a `live_reporting: off` line in `.stride.md` outside a code fence, sends nothing.

## Other network calls

The claim's attachment download, the changed-files upload, the after_goal status check and the advisory loop continuation also call the Stride API in-process with `fetch`, at the `.stride_auth.md` API URL or the URL in the agent's own Stride curl command; the README describes each. The update check fetches this repository's `package.json` from `raw.githubusercontent.com` with no credentials and no project data. The continuous-mode wait script (`skills/stride-workflow/stride-wait.sh`) calls the same API URL with curl and passes the token on curl's stdin.
