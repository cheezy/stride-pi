/**
 * Task env-cache key set, type, and the pure claim-time merge policy.
 *
 * Extracted from index.ts so the claim-merge logic can be unit-tested without
 * pulling in the `@mariozechner/pi-coding-agent` runtime that index.ts imports
 * (same pattern as after-goal-detector.ts / hook-result.ts). The fs-backed
 * read/write helpers stay in index.ts; this module owns only the key set, the
 * type, and the pure decision of what to persist on a claim.
 */

export const TASK_ENV_KEYS = [
  "TASK_ID",
  "TASK_IDENTIFIER",
  "TASK_TITLE",
  "TASK_STATUS",
  "TASK_COMPLEXITY",
  "TASK_PRIORITY",
  // (W2998, port of stride W2993) The claim response's needs_review, as the
  // string "true"/"false". The changed_files no-review gate reads it; absent
  // (an older server) means upload.
  "TASK_NEEDS_REVIEW",
  "TASK_BASE_REF",
  // (D142) Marks a TASK_BASE_REF written by the post-before_doing capture (the
  // task branch point by construction). resolveSnapshotBase's branch-point rule
  // skips a marked base so a workflow that pushes its own task commits before
  // completing stays safe.
  "TASK_BASE_REF_TRUSTED",
  // (W3254, port of stride W3188) The claim response's root claim_id, which
  // the heartbeat posts. Written only from this claim's own output (see
  // applyClaimLiveness); no claim id means no heartbeat.
  "TASK_CLAIM_ID",
  // (W3254) The server's before_doing AGENT_NAME, sent as the heartbeat's
  // agent_name. stride's cache carries it the same way.
  "AGENT_NAME",
] as const;

export type TaskEnv = Partial<Record<(typeof TASK_ENV_KEYS)[number], string>>;

/**
 * Decide what to persist to the env cache when a claim curl is detected (G224 /
 * D142).
 *
 * (D142) This writes task IDENTITY only. `TASK_BASE_REF` is deliberately NOT
 * written at claim: the `## before_doing` section has not run yet, and its
 * `git pull` moves HEAD — a base captured now would anchor the after_doing diff
 * at the PRE-pull commit and span another clone's pulled work (D132/W1678).
 * {@link resolveFinalizeBeforeDoingEnv} writes the base (and the trust marker)
 * after the section finishes. Any inherited `TASK_BASE_REF` /
 * `TASK_BASE_REF_TRUSTED` is stripped so a stale value from a prior task or
 * session can never survive a claim. Returns the `TaskEnv` to write, or `null`
 * for a no-op (empty parse with nothing left to strip).
 *
 * Pure: never mutates its arguments and performs no IO.
 */
export function resolveClaimEnvCache(
  parsedTaskEnv: TaskEnv,
  existing: TaskEnv,
): TaskEnv | null {
  if (Object.keys(parsedTaskEnv).length > 0) {
    // Identity from the parsed claim response; strip any base/trust the parse
    // may have carried (writeEnvCache overwrites the whole file, so this also
    // drops any inherited base already on disk).
    const {
      TASK_BASE_REF: _b,
      TASK_BASE_REF_TRUSTED: _t,
      ...identity
    } = parsedTaskEnv;
    return identity;
  }
  // Empty parse: keep the existing TASK_ identity lines (a later completion can
  // still recover TASK_ID) but strip the inherited base + trust marker.
  // (W3254) Also strip TASK_CLAIM_ID and AGENT_NAME, as stride's keep_key
  // does: this claim could not be read, so a surviving claim id would belong
  // to the claim this one replaced, and the heartbeat would post for it.
  const {
    TASK_BASE_REF: _existingBase,
    TASK_BASE_REF_TRUSTED: _existingTrust,
    TASK_CLAIM_ID: _existingClaim,
    AGENT_NAME: _existingAgent,
    ...identity
  } = existing;
  return Object.keys(identity).length > 0 ? identity : null;
}

/**
 * (W3254) Add the claim's TASK_CLAIM_ID and AGENT_NAME (from
 * claimLivenessFromOutput) to the env {@link resolveClaimEnvCache} decided to
 * write. Only on the parsed branch — when that env names the claimed task —
 * so an empty parse never gains a claim id. An empty value adds nothing.
 * Pure: never mutates its arguments.
 */
export function applyClaimLiveness(
  resolved: TaskEnv | null,
  parsedTaskEnv: TaskEnv,
  liveness: { claimId: string; agentName: string },
): TaskEnv | null {
  if (!resolved || Object.keys(parsedTaskEnv).length === 0) return resolved;
  const out: TaskEnv = { ...resolved };
  if (liveness.claimId) out.TASK_CLAIM_ID = liveness.claimId;
  if (liveness.agentName) out.AGENT_NAME = liveness.agentName;
  return out;
}

/**
 * (W3254) Parse the shell-quoted env cache (`KEY='value'` records, with `\'`
 * and `\\` escapes, as writeEnvCache writes them). Quote-aware across lines,
 * as stride's awk reader is: a record starts only at the beginning of a line
 * that is outside an open value, so a line inside a multi-line value (a task
 * title) that looks like `TASK_ID='…'` is never read as a key. A line that is
 * not a record is skipped; an unterminated value ends the parse; the last
 * record of a key wins. Every key found is returned — callers filter.
 */
export function parseEnvCacheText(text: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  const head = /([A-Z_][A-Z0-9_]*)='/y;
  let i = 0;
  const n = text.length;
  while (i < n) {
    head.lastIndex = i;
    const m = head.exec(text);
    if (m) {
      let j = head.lastIndex;
      let value = "";
      let closed = false;
      while (j < n) {
        const c = text[j];
        if (c === "\\" && j + 1 < n) {
          value += text[j + 1];
          j += 2;
        } else if (c === "'") {
          closed = true;
          j += 1;
          break;
        } else {
          value += c;
          j += 1;
        }
      }
      if (!closed) break;
      const eol = text.indexOf("\n", j);
      const rest = text.slice(j, eol === -1 ? n : eol).replace(/\r$/, "");
      if (rest === "") out[m[1]] = value;
      i = eol === -1 ? n : eol + 1;
      continue;
    }
    const eol = text.indexOf("\n", i);
    i = eol === -1 ? n : eol + 1;
  }
  return out;
}

/**
 * (D142) Decide what to persist AFTER the `## before_doing` section runs. The
 * section's `git pull` has moved HEAD to the post-pull branch point, so
 * `baseRef` (the current HEAD) is the correct diff anchor. Preserves the
 * existing identity lines, replaces the base with `baseRef`, and stamps the
 * `TASK_BASE_REF_TRUSTED` marker. Returns `null` when there is no base to write
 * (e.g. a non-git directory) so the caller leaves the identity-only cache
 * intact. Pure: never mutates its arguments and performs no IO.
 */
export function resolveFinalizeBeforeDoingEnv(
  baseRef: string,
  existing: TaskEnv,
): TaskEnv | null {
  if (!baseRef) return null;
  const {
    TASK_BASE_REF: _b,
    TASK_BASE_REF_TRUSTED: _t,
    ...identity
  } = existing;
  return { ...identity, TASK_BASE_REF: baseRef, TASK_BASE_REF_TRUSTED: "1" };
}

// Maps the env keys that derive from the claim API response. (W2998: moved
// here from index.ts so the claim-time mapping, including TASK_NEEDS_REVIEW,
// is unit-testable without the Pi runtime.) TASK_BASE_REF is
// NOT here — it is computed locally from git at claim time (see captureBaseRef),
// not read from the task object.
export const TASK_FIELD_MAP = {
  TASK_ID: "id",
  TASK_IDENTIFIER: "identifier",
  TASK_TITLE: "title",
  TASK_STATUS: "status",
  TASK_COMPLEXITY: "complexity",
  TASK_PRIORITY: "priority",
  // (W2998) Boolean needs_review → "true"/"false" via String(); the
  // changed_files no-review gate reads it. Absent/null stays absent (upload).
  TASK_NEEDS_REVIEW: "needs_review",
} as const;

export function taskToEnv(task: Record<string, unknown>): TaskEnv {
  const env: TaskEnv = {};
  for (const [key, field] of Object.entries(TASK_FIELD_MAP)) {
    const value = task[field];
    if (value === undefined || value === null) continue;
    env[key as keyof typeof TASK_FIELD_MAP] = String(value);
  }
  return env;
}
