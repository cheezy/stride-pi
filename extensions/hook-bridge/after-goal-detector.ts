/**
 * Detect an `after_goal` entry in a Pi tool_result event's response
 * payload, and extract the GOAL_* / board-context env that entry carries.
 * Mirrors stride-hook.sh:response_has_after_goal (W504) and opencode's
 * responseHasAfterGoal (W793).
 *
 * Extracted into its own module so the test file can import the
 * detector and the env extractor without pulling in the
 * @mariozechner/pi-coding-agent runtime dependency required by index.ts.
 */

/**
 * Canonical env keys the server's `hook.env` carries for an `after_goal`
 * hook (see stride/skills/stride-workflow/hook-execution.md). Each is
 * exported defined-but-empty when the server omits it — never absent —
 * so `set -u` user commands referencing $GOAL_DESCRIPTION etc. do not
 * abort. HOOK_NAME is set by index.ts's buildHookEnv, not here.
 */
export const AFTER_GOAL_ENV_KEYS = [
  "GOAL_ID",
  "GOAL_IDENTIFIER",
  "GOAL_TITLE",
  "GOAL_DESCRIPTION",
  "BOARD_ID",
  "BOARD_NAME",
  "COLUMN_ID",
  "COLUMN_NAME",
  "AGENT_NAME",
] as const;

// Keys that must never be copied out of a parsed JSON object into an env
// map — copying them risks prototype pollution when the map is later
// spread into another object.
const PROTO_POLLUTION_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * Reads the canonical response file's raw text, or null when the file is
 * absent / empty / corrupt. Injected (rather than imported) so this module
 * stays free of the fs-backed after-goal-status module and remains testable
 * with a plain stub under `node --test` — index.ts wires the real
 * readCanonicalResponse.
 */
export type CanonicalReader = () => string | null;

/**
 * (D518) The text of a tool result's `content`. Pi hands it over as a list of
 * content blocks, not as a string, so a reader of the raw value finds nothing.
 * The text blocks are joined; a string is passed on; anything else is "".
 */
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

/**
 * The tool-output candidate strings to inspect, in priority order:
 * event.details.output (preferred, structured) then event.content
 * (the text toolResultText took from it). Exported so index.ts can pick
 * the first complete-JSON candidate to capture to the canonical file.
 */
export function toolOutputCandidates(content: string, details: unknown): string[] {
  const candidates: string[] = [];
  if (details && typeof details === "object") {
    const output = (details as { output?: unknown }).output;
    if (typeof output === "string" && output.length > 0) candidates.push(output);
  }
  if (typeof content === "string" && content.length > 0) candidates.push(content);
  return candidates;
}

/**
 * Build the candidate raw strings to inspect, in priority order. When a
 * canonical-response reader is supplied (D118 / W1609 read side), the
 * untruncated canonical file is consulted FIRST: the harness can truncate
 * event.content / details.output and drop the after_goal entry, but the file
 * (written by the agent's `| tee` or index.ts's capture) holds the complete
 * payload. The tool-output candidates remain the fallback for the back-compat
 * path where no file is present.
 */
function collectCandidates(
  content: string,
  details: unknown,
  canonicalReader?: CanonicalReader,
): string[] {
  const candidates: string[] = [];
  if (canonicalReader) {
    const fileText = canonicalReader();
    if (fileText) candidates.push(fileText);
  }
  candidates.push(...toolOutputCandidates(content, details));
  return candidates;
}

/**
 * JSON-parse a candidate string, peeling the Bash-tool
 * `{stdout: "<inner-json>"}` wrapper if present. Returns the parsed
 * payload, or null when the outer string is not JSON. When the inner
 * stdout string fails to parse, falls back to the outer parsed object.
 */
function parsePayload(raw: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (
    parsed &&
    typeof parsed === "object" &&
    typeof (parsed as { stdout?: unknown }).stdout === "string"
  ) {
    try {
      return JSON.parse((parsed as { stdout: string }).stdout);
    } catch {
      return parsed;
    }
  }

  return parsed;
}

/**
 * (W2998, port of stride W2993) Extract the env the server bundled with the
 * named phase's hook entry (e.g. `before_review` on a /complete response), so
 * the changed_files no-review gate can let the server's TASK_NEEDS_REVIEW
 * override the cached one. Scans the tool-output candidates only — the
 * canonical file is captured after the self-heal runs, so it could still hold
 * a previous call's payload. Looks in the `hooks` array and a single `hook`
 * object. Copies string values verbatim and booleans/numbers via String();
 * drops invalid and prototype-pollution keys, the locally computed
 * TASK_BASE_REF / TASK_BASE_REF_TRUSTED, and anything else. Returns `{}` when
 * there is no matching entry or env block — never throws.
 */
export function extractPhaseHookEnvFromResult(
  content: string,
  details: unknown,
  hookName: string,
): Record<string, string> {
  for (const raw of toolOutputCandidates(content, details)) {
    const payload = parsePayload(raw);
    if (!payload || typeof payload !== "object") continue;
    const root = payload as { hooks?: unknown; hook?: unknown };
    const entries: unknown[] = Array.isArray(root.hooks) ? [...root.hooks] : [];
    if (root.hook && typeof root.hook === "object" && !Array.isArray(root.hook)) {
      entries.push(root.hook);
    }
    const entry = entries.find(
      (h) => h && typeof h === "object" && (h as { name?: unknown }).name === hookName,
    );
    if (!entry) continue;
    const env = (entry as { env?: unknown }).env;
    if (!env || typeof env !== "object" || Array.isArray(env)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
      if (PROTO_POLLUTION_KEYS.has(key)) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (key === "TASK_BASE_REF" || key === "TASK_BASE_REF_TRUSTED") continue;
      if (typeof value === "string") result[key] = value;
      else if (typeof value === "number" || typeof value === "boolean") {
        result[key] = String(value);
      }
    }
    return result;
  }
  return {};
}

/**
 * Find the first `after_goal` entry in the response's `hooks` array,
 * scanning candidates in priority order. Returns the entry object (which
 * may carry an `env` block) or null when no after_goal entry is present.
 */
function findAfterGoalEntry(
  content: string,
  details: unknown,
  canonicalReader?: CanonicalReader,
): Record<string, unknown> | null {
  for (const raw of collectCandidates(content, details, canonicalReader)) {
    const payload = parsePayload(raw);
    if (!payload || typeof payload !== "object") continue;

    const hooks = (payload as { hooks?: unknown }).hooks;
    if (!Array.isArray(hooks)) continue;

    const entry = hooks.find(
      (h) =>
        h &&
        typeof h === "object" &&
        (h as { name?: unknown }).name === "after_goal",
    );
    if (entry) return entry as Record<string, unknown>;
  }

  return null;
}

/**
 * True when the response payload contains an `after_goal` entry in its
 * `hooks` array. Returns false on any parse failure — the after_goal
 * routing is additive, so any uncertainty falls back to "no after_goal
 * detected", preserving pre-W797 behavior for the four existing hooks.
 */
export function responseHasAfterGoal(
  content: string,
  details: unknown,
  canonicalReader?: CanonicalReader,
): boolean {
  return findAfterGoalEntry(content, details, canonicalReader) !== null;
}

/**
 * Extract the env the server bundled with the `after_goal` hook entry,
 * to be forwarded verbatim into the `## after_goal` child process.
 *
 * Contract (stride/skills/stride-workflow/hook-execution.md "GOAL_*
 * Forwarding Rule"): the server's `hook.env` is the single source of
 * truth. We copy its keys verbatim — never inventing, deriving, or
 * looking up GOAL_* client-side — and default every canonical key the
 * server omits to the empty string (defined-but-empty). Prototype-
 * pollution keys and non-string values are dropped defensively; the
 * Stride API bearer token is never injected here because it is not part
 * of `hook.env`.
 *
 * Returns a flat string map. When no after_goal entry (or no env block)
 * is present, returns the canonical keys all defaulted to "".
 */
export function extractGoalEnvFromResult(
  content: string,
  details: unknown,
  canonicalReader?: CanonicalReader,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of AFTER_GOAL_ENV_KEYS) result[key] = "";

  const entry = findAfterGoalEntry(content, details, canonicalReader);
  const env = entry?.env;
  if (!env || typeof env !== "object" || Array.isArray(env)) return result;

  for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
    if (PROTO_POLLUTION_KEYS.has(key)) continue;
    if (typeof value !== "string") continue;
    result[key] = value;
  }

  return result;
}
