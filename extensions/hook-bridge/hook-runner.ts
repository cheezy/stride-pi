/**
 * Runs one `.stride.md` section's commands in order, each in `bash -c`, with
 * the time still left in the hook's budget. Moved out of index.ts (W3254) so
 * the between-command heartbeat can be tested without the Pi runtime; the
 * behaviour is unchanged apart from the optional `beforeCommand` callback.
 *
 * When the budget is exhausted the child is SIGTERM'd, then SIGKILL'd after a
 * KILL_GRACE_MS grace.
 */

import { spawn } from "node:child_process";

import {
  type CommandOutput,
  type HookResult,
  COMMAND_OUTPUT_TAIL_LINES,
  tailLines,
} from "./hook-result.ts";
import type { StrideHookName } from "./curl-matcher.ts";

export const KILL_GRACE_MS = 5_000;

/**
 * (W3254, port of stride W3188's run_stride_section) Calls `beforeCommand`
 * before every command but the first, so a section longer than a minute still
 * heartbeats; never before command 0, where the tool call's own heartbeat has
 * just run. Never awaited, and whatever it throws or rejects with is
 * swallowed: it can neither slow nor fail the section, nor touch its output
 * or exit code.
 */
export function notifyBeforeCommand(
  beforeCommand: ((index: number) => unknown) | undefined,
  index: number,
): void {
  if (!beforeCommand || index === 0) return;
  try {
    const r = beforeCommand(index);
    if (r && typeof (r as Promise<unknown>).then === "function") {
      (r as Promise<unknown>).then(undefined, () => {});
    }
  } catch {
    // never fatal to the section
  }
}

export async function runHookCommands(
  hook: StrideHookName,
  commands: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  hookTimeoutMs: number,
  beforeCommand?: (index: number) => unknown,
): Promise<HookResult> {
  const start = Date.now();
  const outputParts: string[] = [];
  const commandsOutput: CommandOutput[] = [];

  for (const [index, command] of commands.entries()) {
    notifyBeforeCommand(beforeCommand, index);
    const remaining = hookTimeoutMs - (Date.now() - start);
    if (remaining <= 0) {
      return {
        hook,
        success: false,
        exitCode: 124,
        output: outputParts.join("\n"),
        failedCommand: command,
        timedOut: true,
        durationMs: Date.now() - start,
      };
    }

    const step = await runOneCommand(command, cwd, env, remaining, signal);
    if (step.output) outputParts.push(`$ ${command}\n${step.output}`);
    // Record this command's tail-truncated output for the success-path
    // commands_output array (D65). Built incrementally; only attached to the
    // success return below so the failure shape stays unchanged.
    commandsOutput.push({ command, output: tailLines(step.output, COMMAND_OUTPUT_TAIL_LINES) });
    if (step.exitCode !== 0) {
      return {
        hook,
        success: false,
        exitCode: step.exitCode,
        output: outputParts.join("\n"),
        failedCommand: command,
        ...(step.timedOut ? { timedOut: true } : {}),
        durationMs: Date.now() - start,
      };
    }
  }

  return {
    hook,
    success: true,
    exitCode: 0,
    output: outputParts.join("\n"),
    durationMs: Date.now() - start,
    commandsOutput,
  };
}

export interface StepResult {
  exitCode: number;
  output: string;
  /** (W3286) True only when this command was ended by the time limit. */
  timedOut?: boolean;
}

export function runOneCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<StepResult> {
  return new Promise((resolve) => {
    const proc = spawn("bash", ["-c", command], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let buffer = "";
    let timedOut = false;
    let exited = false;
    let killGrace: NodeJS.Timeout | undefined;

    // proc.killed flips to true the moment kill() is delivered, NOT when the
    // child actually exits — so we track exit ourselves to know whether
    // SIGTERM was honored before the grace window expired.
    const onAbort = () => {
      proc.kill("SIGTERM");
      killGrace = setTimeout(() => {
        if (!exited) proc.kill("SIGKILL");
      }, KILL_GRACE_MS);
    };

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      onAbort();
    }, timeoutMs);

    proc.stdout.on("data", (c: Buffer) => {
      buffer += c.toString("utf-8");
    });
    proc.stderr.on("data", (c: Buffer) => {
      buffer += c.toString("utf-8");
    });

    proc.on("error", (err) => {
      exited = true;
      clearTimeout(timer);
      if (killGrace) clearTimeout(killGrace);
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve({ exitCode: 127, output: `${buffer}\nfailed to spawn: ${err.message}` });
    });

    proc.on("close", (code, sig) => {
      exited = true;
      clearTimeout(timer);
      if (killGrace) clearTimeout(killGrace);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (timedOut) {
        resolve({
          exitCode: 124,
          timedOut: true,
          output: `${buffer}\nhook command timed out after ${timeoutMs} ms`,
        });
        return;
      }
      if (code !== null) {
        resolve({ exitCode: code, output: buffer });
      } else {
        resolve({
          exitCode: 128,
          output: `${buffer}\nhook command terminated by signal ${sig ?? "unknown"}`,
        });
      }
    });
  });
}

