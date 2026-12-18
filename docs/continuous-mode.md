# Continuous mode on Pi: how it waits, and why (W3009)

stride 1.90.0 added continuous mode: when the Ready column is empty, or a
completed task is waiting for human review, the agent waits for more work
instead of stopping. The waiting is done by a wait script that polls the server
without spending model turns. The porting guide
(`stride/docs/PORTING-continuous-mode.md`) asks each port to use the host's own
way of waiting: a background command that wakes the agent when it exits, if the
host has one; otherwise the script in the foreground, run again after each
`no task yet` or `no decision yet`. It also warns never to make the wait window
longer than the host's command time limit. This file records which way this
port uses, and why. The procedure itself is
[skills/stride-workflow/optional-continuous-mode.md](../skills/stride-workflow/optional-continuous-mode.md).

## What was checked, and how

Read from the installed Pi package (`@mariozechner/pi-coding-agent` 0.68.1) and
this repository, not from a live Pi session:

- **A stop hook that can refuse a turn end: no.** `turn_end` and `agent_end`
  register with no result type, so nothing an extension returns can stop a
  session ending ([ADR-002](ADR-002-hook-mechanism.md) § (d)). So the porting
  guide's waiting record and stride's terminal state 5 do not apply, and this
  port writes no waiting record. The canon marks `continuous-waiting-state` not
  applicable for stride-pi.
- **A background `bash` command that wakes the agent: no.** The `bash` tool
  takes only `command` and `timeout`; it runs the command and returns when it
  exits. Nothing in Pi's tool or extension docs starts a shell command in the
  background and begins a new turn when it finishes.
- **The `bash` tool's time limit: none by default.** Its schema describes
  `timeout` as "Timeout in seconds (optional, no default timeout)"
  (`dist/core/tools/bash.js`). A command runs until it exits unless the agent
  passes a `timeout`, or the user aborts it.
- **An extension-side way to start a turn: yes.** `pi.sendUserMessage` and
  `pi.sendMessage(..., { triggerTurn: true })` can start a turn from an
  extension. See "Turned down" below.
- **A session id in the agent's shell: not documented.** The hook bridge reads
  `ctx.sessionManager.getSessionId()` in-process, which a script the agent runs
  never sees.

**The manual test the task names — exploring Pi's command time limit with a
real wait — was not run in a live Pi session.** It needs a Pi session with
model credentials against a test board. The limit above is read from the
installed tool's source; the re-measure checklist below is how to confirm it.

## Decisions

- **The wait runs in the foreground** through the agent's `bash` tool, and the
  agent runs it again after each `no task yet` or `no decision yet`. Each window
  costs one model turn and nothing in between, which is what the porting guide
  allows when the host has no background wake-up.
- **The window default is stride's 540 seconds** (`STRIDE_WAIT_WINDOW_S`, set
  in the script). Because Pi's `bash` tool has no default timeout, a window plus
  one request (`STRIDE_WAIT_MAX_TIME_S`, 15 seconds) is not cut short by the
  tool, so there was no reason to shorten it as stride-opencode (90 s) and
  stride-codex did for hosts with an unmeasured or short limit. The skill tells
  the agent to leave the tool's `timeout` unset, or set it to at least 600
  seconds, and never shorter than the window. Every output line and exit code
  is stride's byte for byte. If the tool returns without a line, the skill
  halves the window once and then stops.
- **The scripts ship inside the skill folder**
  (`skills/stride-workflow/stride-wait.sh`, `stride-continuous.sh` and, since
  W3330, `stride-skip-list.sh`), where
  the skill finds them from the location Pi gives for it. `install.sh` now
  copies each skill folder whole (it used to copy only `SKILL.md`), and a
  package install reads `./skills` in place. A `hooks/` directory would not
  reach the user's machine: this port has none, and its hook mechanism is the
  TypeScript hook bridge.
- **A prompt template for the command.** Pi turns `prompts/<name>.md` into the
  `/<name>` command, so this port ships `prompts/work-continuously.md`
  (`/work-continuously`, source `command`), alongside the user's own words and
  `STRIDE_CONTINUOUS=1`. `install.sh` copies it to the `prompts/` folder beside
  the skills, and `package.json` lists `./prompts` under `pi.prompts`. Pi has no
  built-in `/work-continuously`, so the name does not clash.
- **Session ids.** The helper records `PI_SESSION_ID`, else
  `CLAUDE_SESSION_ID`, when it is identifier-shaped, else `unknown`. Neither is
  documented for Pi, so `unknown` is the usual value. It never falls back to
  `uuidgen`, because a fresh id per call would make every later `status` read
  the file as foreign. Two `unknown`s match, which is safe because Step 0
  rewrites or removes the file in every session.
- **No activation marker to refresh.** stride-pi writes no
  `.stride/.orchestrator_active`. The wait script keeps stride's refresh, which
  only touches a marker that already exists, so here it is a no-op.
- **`stop` removes the loop-state file instead of writing a halt record**, as in
  stride-codex and stride-opencode: there is no stop gate to read a halt record,
  and removing `.stride/.loop-state.json` keeps the hook bridge's advisory
  continuation from nudging the agent to claim right after the user stopped.
- **bash and curl are required; jq is optional.** The wait and state scripts fall back to a
  sed parser without jq. There is no PowerShell twin.

## Turned down: an extension-side poller

The hook bridge could poll from TypeScript and start the next turn itself with
`pi.sendUserMessage`, which would make waiting cost no model turns at all. It
was not used:

- it starts turns on its own, which the advisory continuation deliberately
  avoids (it only adds context to a turn the user started);
- it would put the wait contract in TypeScript, where the canon checker
  (`stride/scripts/check-port-canon.sh`) cannot see it, and away from the
  scripts every other port shares;
- a `--no-extensions` install would lose continuous mode entirely, while the
  scripts work in a skills-only install too.

It stays the way to reach zero model turns per window if the foreground cost
proves too high.

## Interaction with the advisory continuation

The hook bridge's advisory continuation adds a "claim the next task" note to the
next turn after a completion while `.stride/.loop-state.json` says the loop
stalled. In continuous mode the agent is already looping, so the note is
redundant but harmless; after a user stop, `stop` removes the loop-state file,
so it stays quiet. The note does not read the skip list (`.stride/.session-skip`):
its `/next` check (`ADVISORY_NEXT_PATH` in
`extensions/hook-bridge/advisory-continuation.ts`) sends no `exclude=`, so it can
name a task the loop skipped. The agent's own Step 1 still sends `exclude=` and
never claims a skipped task, so the worst case is one wasted note.

## Re-measure

When Pi can be run, in a throwaway project with a test board and no real
credentials:

1. Run `bash <skill-dir>/stride-wait.sh ready` against an empty Ready column
   through the agent's `bash` tool with the default window, once with no
   `timeout` and once with `timeout` 600. Time it, and note whether the call
   returns `no task yet`, is killed, or is aborted. If anything (the tool, a
   provider or a turn limit) cuts it short, lower the default in the script to
   the longest window that returned, minus the 15-second request timeout.
2. Check whether a newer Pi gives the `bash` tool a background mode that wakes
   the agent when the command exits. If it does, switch the wait loop to it and
   drop the per-window model turn.
3. Check whether `printenv PI_SESSION_ID` prints a value in the agent's shell.
4. Run the end-to-end check: run `/work-continuously` with an empty Ready
   column, add a task, and confirm the agent claims it without user input; then
   complete a `needs_review` task, approve it on the board, and confirm the
   loop carries on.

Record the Pi version and the date beside the result.
