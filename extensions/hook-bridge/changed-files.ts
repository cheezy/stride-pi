/**
 * Per-file diff capture and upload for the after_doing hook.
 *
 * Mirrors stride/hooks/stride-hook.sh:capture_changed_files and
 * :finalize_after_doing byte-identically for the on-the-wire encoding:
 *   - 500-line per-file cap with the contract truncation marker
 *   - binary placeholder for files git reports as binary
 *   - working-tree diff (committed + staged + unstaged) for tracked paths
 *   - synthesized new-file patches for untracked paths via
 *     `git diff --no-index --no-color /dev/null <path>`
 *
 * The PUT sends the D61 transport-encoded envelope
 * `{ "changed_files": { "encoding": "base64", "data": "<b64>" } }` per
 * docs/api/put_tasks_id_changed_files.md so an edge request filter (WAF) does
 * not misread a unified code diff as an attack and drop the upload; the server
 * decodes it back to the same list. Capture and encoding errors degrade to a
 * silent no-op, and a failed upload is surfaced to stderr (never the token)
 * rather than thrown — errors must never block the agent's completion request.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { taskIdFromCommand } from "./curl-matcher.ts";
import { appendStateFile, readTextFile, writeStateFile } from "./state-file.ts";
import { STRIDE_AUTH_FILE, readStrideAuth } from "./stride-auth.ts";

export const TRUNC_MARKER = "[diff truncated at 500 lines]";
export const BIN_PLACEHOLDER = "[binary file — no diff captured]";
export const MAX_LINES = 500;

export interface ChangedFile {
  path: string;
  diff: string;
}

interface RunGitOk {
  ok: true;
  stdout: string;
}
interface RunGitErr {
  ok: false;
}
type RunGitResult = RunGitOk | RunGitErr;

function runGit(args: string[], cwd: string): RunGitResult {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: true, stdout };
  } catch {
    return { ok: false };
  }
}

function runGitAllowFail(args: string[], cwd: string): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err: unknown) {
    // git diff --no-index exits 1 when files differ — still capture stdout.
    const e = err as { stdout?: string | Buffer };
    if (e && e.stdout !== undefined) {
      return typeof e.stdout === "string" ? e.stdout : e.stdout.toString("utf-8");
    }
    return "";
  }
}

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: ["ignore", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

/**
 * Hash a working-tree file's current content (its git blob SHA). Returns
 * undefined on any failure (missing/deleted file, git error) so callers fail
 * OPEN — an un-hashable path is treated as "changed" and kept, never wrongly
 * dropped from the snapshot.
 */
function hashWorkingTreeFile(file: string, cwd: string): string | undefined {
  // git follows a link, and would wait forever on one to a named pipe.
  if (!statOf(file, cwd)?.isFile()) return undefined;
  const res = runGit(["hash-object", "--", file], cwd);
  if (!res.ok) return undefined;
  const hash = res.stdout.trim();
  return hash.length > 0 ? hash : undefined;
}

function resolveBase(baseRef: string, cwd: string): string | null {
  // This check also keeps out a base such as --output=<file>, which git diff
  // would take as an option.
  if (baseRef) {
    if (runGit(["rev-parse", "--verify", baseRef], cwd).ok) return baseRef;
  }
  if (runGit(["rev-parse", "--verify", "HEAD~1"], cwd).ok) return "HEAD~1";
  return null;
}

/**
 * (D142) Trust guard for the snapshot base ref. `TASK_BASE_REF` is supposed to
 * be the task branch point — the commit HEAD pointed at right after the
 * `## before_doing` section finished (post-pull). A value inherited from a
 * previous task or session can predate commits that arrived via the before_doing
 * pull; diffing from it would span ANOTHER clone's completed task (the
 * D132/W1678 incident). Rules, in order:
 *   1. empty or unresolvable base                → recompute from the branch point
 *   2. base is not an ancestor of HEAD           → recompute (e.g. rebased away)
 *   3. base is a STRICT ancestor of the task branch point (unmarked only) →
 *      recompute — the range base..HEAD would include commits pulled from
 *      origin. A plain is-ancestor-of-HEAD check cannot catch this: the D132
 *      stale base WAS an ancestor of HEAD.
 * "Task branch point" = merge-base of HEAD and the origin default branch. With
 * no origin branch there is no branch point to judge against (and no cross-clone
 * pull is possible), so the base passes through unchanged and captureChangedFiles
 * keeps its own HEAD~1 fallback. Rule 3 is gated on `trusted`: a base THIS
 * claim's post-before_doing capture wrote is the branch point by construction
 * (origin/main may legitimately have advanced past it when the workflow pushes
 * its own task commits before completing), so a marked base skips rule 3.
 * Recomputes are announced on stderr — never silently. Returns the base to use.
 */
export function resolveSnapshotBase(
  baseRef: string,
  cwd: string,
  trusted: boolean,
): string {
  if (!hasGit()) return baseRef;
  if (!runGit(["rev-parse", "--verify", "--quiet", "HEAD"], cwd).ok) {
    return baseRef;
  }
  let remoteHead = runGitAllowFail(
    ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    cwd,
  ).trim();
  if (remoteHead.startsWith("refs/remotes/")) {
    remoteHead = remoteHead.slice("refs/remotes/".length);
  }
  if (!remoteHead) {
    for (const cand of ["origin/main", "origin/master"]) {
      if (runGit(["rev-parse", "--verify", "--quiet", cand], cwd).ok) {
        remoteHead = cand;
        break;
      }
    }
  }
  if (!remoteHead) return baseRef;
  const branchPoint = runGitAllowFail(
    ["merge-base", "HEAD", remoteHead],
    cwd,
  ).trim();
  if (!branchPoint) return baseRef;

  let reason = "";
  let baseSha = "";
  if (baseRef) {
    baseSha = runGitAllowFail(
      ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`],
      cwd,
    ).trim();
  }
  if (!baseRef || !baseSha) {
    reason = "empty or unresolvable";
  } else if (!runGit(["merge-base", "--is-ancestor", baseSha, "HEAD"], cwd).ok) {
    reason = "not an ancestor of HEAD";
  } else if (
    !trusted &&
    baseSha !== branchPoint &&
    runGit(["merge-base", "--is-ancestor", baseSha, branchPoint], cwd).ok
  ) {
    reason =
      "older than the task branch point, so the diff would span commits pulled from origin";
  }
  if (!reason) return baseRef;

  console.error(
    `stride-hook: TASK_BASE_REF ${baseRef || "<empty>"} is not trustworthy (${reason}); recomputed the snapshot base from the task branch point: ${branchPoint}`,
  );
  return branchPoint;
}

/**
 * (D605) The credentials file, in any folder and any letter case, since macOS
 * and Windows open it whatever its case. git quotes a path with special
 * characters, so a closing quote may follow the name.
 */
const AUTH_PATH = /(^"?|\/)\.stride_auth\.md"?$/i;

/** The same file as a git pathspec, for the per-file diffs. */
const NO_AUTH_PATHSPEC = `:(exclude,top,icase,glob)**/${STRIDE_AUTH_FILE}`;

function statOf(file: string, cwd: string): fs.Stats | null {
  try {
    return fs.statSync(path.resolve(cwd, file));
  } catch {
    return null;
  }
}

const comparable = (file: string): string => file.normalize("NFC").toLowerCase();

/** The project paths a link leads through, whether or not they still exist. */
function linkTargets(link: string, root: string): string[] {
  const targets: string[] = [];
  let at = path.resolve(root, link);
  try {
    for (let i = 0; i < 40 && fs.lstatSync(at).isSymbolicLink(); i++) {
      at = path.resolve(fs.realpathSync(path.dirname(at)), fs.readlinkSync(at));
      const inProject = path.relative(root, at).split(path.sep).join("/");
      if (inProject && !inProject.startsWith("../")) targets.push(inProject);
    }
  } catch {
    // the end of the chain does not exist
  }
  return targets;
}

/**
 * Every credentials file, by its identity and, for a linked one, by the path
 * the link leads to: what is written there lands in the file it points at, so
 * that one is left out too, even after the task deleted it.
 */
function authFiles(cwd: string): { ids: Set<string>; targets: string[] } {
  const listed = runGitAllowFail(["ls-files", "-z", "--cached", "--others"], cwd).split("\0");
  const ids = new Set<string>();
  const targets: string[] = [];
  let root = cwd;
  try {
    root = fs.realpathSync(cwd);
  } catch {
    // no such folder: nothing is listed either
  }
  for (const file of [STRIDE_AUTH_FILE, ...listed.filter((f) => AUTH_PATH.test(f))]) {
    const st = statOf(file, cwd);
    if (st) ids.add(`${st.dev}:${st.ino}`);
    targets.push(...linkTargets(file, root));
  }
  return { ids, targets };
}

/**
 * A diff without the token, for a credentials file that is not found by its
 * name or link: a moved, copied or deleted one. The value on a line with the
 * file's token label goes, and the current token goes wherever it stands. This
 * runs before the line limit is applied.
 */
function withoutToken(diff: string, token: string): string {
  const text = diff.replace(/(API Token:).*/gi, "$1 [REDACTED]");
  return token.length < 8 ? text : text.replaceAll(token, "[REDACTED]");
}

function truncateDiff(diff: string): string {
  if (!diff) return diff;
  const lines = diff.split("\n");
  // Count newline-terminated lines the same way bash does (count of \n + 1).
  const lineCount = lines.length;
  if (lineCount <= MAX_LINES) return diff;
  const kept = lines.slice(0, MAX_LINES - 1).join("\n");
  return `${kept}\n${TRUNC_MARKER}`;
}

function parseNumstatBinaries(numstat: string): Set<string> {
  const binaries = new Set<string>();
  for (const line of numstat.split("\n")) {
    if (!line) continue;
    // Format: <added>\t<deleted>\t<path>
    const parts = line.split("\t");
    if (parts.length >= 3 && parts[0] === "-" && parts[1] === "-") {
      // Path may itself contain tabs in pathological cases; join the rest.
      const filePath = parts.slice(2).join("\t");
      if (filePath) binaries.add(filePath);
    }
  }
  return binaries;
}

export function captureChangedFiles(baseRef: string, cwd: string): ChangedFile[] {
  if (!hasGit()) return [];

  const base = resolveBase(baseRef, cwd);
  if (!base) return [];

  const tracked = runGit(["diff", "--name-only", base], cwd);
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], cwd);

  const trackedFiles = tracked.ok
    ? tracked.stdout.split("\n").filter((line) => line.length > 0)
    : [];
  const untrackedFiles = untracked.ok
    ? untracked.stdout.split("\n").filter((line) => line.length > 0)
    : [];
  const untrackedSet = new Set(untrackedFiles);

  // Exclude the hook's OWN bookkeeping artifacts (D67): the upload-state file
  // and the on-disk snapshot live at the repo root and otherwise pass both
  // nets — .stride-diff-upload-state as an untracked entry, and either of them
  // as a tracked diff once a project's after_doing auto-commit has staged them.
  // git's name-only / ls-files output is repo-root-relative, so the exact
  // whole-string match anchors to the ROOT artifacts only; a same-named file in
  // a subdirectory (e.g. sub/.stride-changed-files.json) has a path prefix and
  // is still captured.
  const HOOK_STATE_ARTIFACTS = new Set([
    DIFF_UPLOAD_STATE_FILE,
    CHANGED_FILES_SNAPSHOT_FILE,
    CLAIM_DIRTY_BASELINE_FILE,
    ENV_CACHE_FILE,
  ]);
  const auth = authFiles(cwd);
  const authTargets = new Set(auth.targets.map(comparable));
  const withoutAuth = [
    NO_AUTH_PATHSPEC,
    ...auth.targets.map((target) => `:(exclude,top,icase,literal)${target}`),
  ];

  const seen = new Set<string>();
  const allFiles: string[] = [];
  for (const f of [...trackedFiles, ...untrackedFiles]) {
    if (HOOK_STATE_ARTIFACTS.has(f)) continue;
    // W1641: everything under the .stride/ runtime dir — most notably the
    // canonical response file .stride/.last-api-response.json (D118) — is a
    // hook artifact, never part of the task's diff. git paths are
    // repo-root-relative, so the leading ".stride/" anchors to the root
    // runtime dir only (mirrors stride-hook.sh's `$0 !~ /^\.stride\//`).
    if (f.startsWith(".stride/")) continue;
    if (AUTH_PATH.test(f) || authTargets.has(comparable(f))) continue;
    const st = statOf(f, cwd);
    if (st && auth.ids.has(`${st.dev}:${st.ino}`)) continue;
    if (!seen.has(f)) {
      seen.add(f);
      allFiles.push(f);
    }
  }

  if (allFiles.length === 0) return [];

  // W1529: subtract files that were already dirty at claim time and remain
  // byte-identical now — the task never touched them, so they are not part of
  // the claim->completion delta and must not pollute the reviewer's diff. A file
  // dirty at claim AND further edited during the task (its working-tree blob SHA
  // differs from the claim-time SHA) stays, with its full diff against the base.
  // Fail-open: an empty baseline (git missing, first run, or a read failure) or
  // an un-hashable path keeps the file, preserving the prior capture-everything
  // behavior.
  const claimDirtyBaseline = readClaimDirtyBaseline(cwd);
  // (D142) Paths that differ between base and HEAD are COMMITTED task work — the
  // task's auto-commit contains them, so the dirty-baseline filter below must
  // never drop them. D137 silently lost tracked edits and an untracked migration
  // exactly this way: they were dirty at claim time, the auto-commit committed
  // that same content, and the unchanged-since-claim blob hash then excluded them
  // from the snapshot. Committed range = task work, by definition.
  const committedRange = new Set(
    runGitAllowFail(["diff", "--name-only", base, "HEAD"], cwd)
      .split("\n")
      .filter((line) => line.length > 0),
  );
  const files =
    Object.keys(claimDirtyBaseline).length === 0
      ? allFiles
      : allFiles.filter((file) => {
          const claimHash = claimDirtyBaseline[file];
          if (claimHash === undefined) return true; // clean at claim → keep
          if (committedRange.has(file)) return true; // (D142) committed = task work
          const currentHash = hashWorkingTreeFile(file, cwd);
          if (currentHash === undefined) return true; // un-hashable → fail-open keep
          return currentHash !== claimHash; // keep only if changed since claim
        });

  if (files.length === 0) return [];

  const numstatResult = runGit(["diff", "--numstat", base], cwd);
  const trackedBinaries = numstatResult.ok
    ? parseNumstatBinaries(numstatResult.stdout)
    : new Set<string>();

  const { token } = readStrideAuth(cwd);
  const results: ChangedFile[] = [];
  for (const file of files) {
    let isBinary = false;
    let diffText = "";

    if (untrackedSet.has(file)) {
      // For a folder, or a link to one, git reads the file named "null" inside
      // it, which .stride_auth.md can point at, and a link to a named pipe
      // would wait forever. Neither has text; a dangling link does.
      const st = statOf(file, cwd);
      if (!st || st.isFile()) {
        diffText = runGitAllowFail(
          ["diff", "--no-index", "--no-color", "--", "/dev/null", file],
          cwd,
        );
      }
      if (/(^|\n)Binary files .* differ(\n|$)/.test(diffText)) {
        isBinary = true;
      }
    } else if (trackedBinaries.has(file)) {
      isBinary = true;
    } else {
      // git reads a path as a pattern, so "*.md" would match the credentials
      // file: the path goes in as literal text, with that file excluded as
      // well. A submodule shows as its commit only.
      const tr = runGit(
        ["diff", "--submodule=short", base, "--", `:(literal)${file}`, ...withoutAuth],
        cwd,
      );
      diffText = tr.ok ? tr.stdout : "";
    }

    if (isBinary) {
      results.push({ path: file, diff: BIN_PLACEHOLDER });
    } else {
      results.push({ path: file, diff: truncateDiff(withoutToken(diffText, token)) });
    }
  }

  return results;
}

/** The limit on the whole upload. */
const UPLOAD_TIMEOUT_MS = 30_000;

/**
 * PUT the changed-files list to `/api/tasks/:id/changed_files`. Returns the
 * HTTP status, or `0` for missing prerequisites or a transport failure.
 *
 * (W2998, port of stride W2993) When `snapshotPath` is given, the local
 * `.stride-changed-files.json` snapshot is deleted after a 2xx — the server
 * holds the diff by then, so the working-tree copy has done its job. It is
 * kept on every other outcome (transport failure `0`, any non-2xx) so the
 * before_review retry still has it. Doing it here covers both callers.
 */
export async function putChangedFiles(
  apiBase: string,
  token: string,
  taskId: string,
  files: ChangedFile[],
  snapshotPath?: string,
): Promise<number> {
  if (!apiBase || !token || !taskId) return 0;
  const url = `${apiBase.replace(/\/+$/, "")}/api/tasks/${taskId}/changed_files`;
  // D61: send the transport-encoded envelope
  // {"changed_files":{"encoding":"base64","data":"<b64>"}} rather than the raw
  // array so an edge request filter does not misread a code diff as an attack
  // and drop the upload. The server decodes it back to the same list. Fall back
  // to the raw {"changed_files":[...]} object (never a bare array) if encoding
  // fails.
  let body: string;
  try {
    const b64 = Buffer.from(JSON.stringify(files), "utf8").toString("base64");
    body = JSON.stringify({ changed_files: { encoding: "base64", data: b64 } });
  } catch {
    body = JSON.stringify({ changed_files: files });
  }

  try {
    const resp = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body,
      // The token and the diff go to the configured server and nowhere else.
      redirect: "manual",
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!resp.ok) {
      // Surface a failed upload instead of dropping it silently. The diff is
      // non-fatal to completion, so we warn rather than throw.
      console.error(
        `stride-hook: changed_files upload failed (HTTP ${resp.status}) for task ${taskId}`,
      );
    } else if (snapshotPath) {
      // (W2998) 2xx: the server has the diff — drop the local copy.
      try {
        fs.rmSync(snapshotPath, { force: true });
      } catch {
        // best-effort: a leftover snapshot is gitignored and cleared at claim
      }
    }
    return resp.status;
  } catch {
    // fire-and-forget — never block completion on upload failure
    console.error(`stride-hook: changed_files upload failed for task ${taskId}`);
    return 0;
  }
}

/**
 * (W2998, port of stride W2993 `task_skips_diff_upload`) Decide whether the
 * changed_files capture and upload are skipped for the task being completed.
 * A task that needs no review has no reviewer to read its diff, so no diff is
 * captured or sent.
 *
 * Skips ONLY when the server-written `TASK_NEEDS_REVIEW` (the env cache from
 * the claim response, optionally overlaid with the server's hook env for the
 * phase — never task text) normalises to `false` or `0` AND that flag belongs
 * to `targetTaskId`, the task being completed (the /complete URL's id, or the
 * env-cache fallback). Normalising strips blanks and single quotes from BOTH
 * ENDS ONLY, never the middle, then lower-cases.
 *
 * Everything else means upload: an absent or empty flag (an older server never
 * sends it — treating absent as false would be a guess), any other value, and a
 * flag cached for another task (the cache holds one last-write-wins flag, so
 * after a nested or stale claim it can be another task's).
 *
 * "Belongs to" compares the target against the cached `TASK_ID` — the stride
 * reference's check — and also against the cached `TASK_IDENTIFIER`, because
 * this port's taskIdFromCommand also accepts an identifier URL (`W42`, D309)
 * while TASK_ID is numeric. Both values are written by the same claim as the
 * flag, so either match proves the flag is this task's. Pure; never throws.
 */
export function taskSkipsDiffUpload(
  targetTaskId: string | null | undefined,
  env: Record<string, string | undefined>,
): boolean {
  const raw = env.TASK_NEEDS_REVIEW;
  if (!raw) return false;
  if (!targetTaskId) return false;
  if (env.TASK_ID !== targetTaskId && env.TASK_IDENTIFIER !== targetTaskId) {
    return false;
  }
  const v = raw.replace(/^[ \t\n\r\v\f']+|[ \t\n\r\v\f']+$/g, "").toLowerCase();
  return v === "false" || v === "0";
}

export const CHANGED_FILES_SNAPSHOT_FILE = ".stride-changed-files.json";
export const DIFF_UPLOAD_STATE_FILE = ".stride-diff-upload-state";
export const CLAIM_DIRTY_BASELINE_FILE = ".stride-claim-dirty.json";
const ENV_CACHE_FILE = ".stride-env-cache";

/**
 * Capture the set of files already dirty relative to HEAD at claim time, mapping
 * each repo-root-relative path to its current working-tree blob SHA. Enumerates
 * the same two nets captureChangedFiles uses (tracked diff vs HEAD + untracked,
 * excluding gitignored paths). captureChangedFiles later subtracts any of these
 * paths whose content is unchanged at completion, so pre-claim edits the task
 * never touched do not pollute the after_doing snapshot.
 *
 * Best-effort and FAIL-OPEN (W1529 pitfall): git missing, not a repo, or any
 * enumeration/hash failure yields an empty map, which makes captureChangedFiles
 * fall back to its prior capture-everything behavior. A path that cannot be
 * hashed is simply omitted from the baseline (its later changes are captured
 * rather than dropped).
 */
export function captureClaimDirtyBaseline(cwd: string): Record<string, string> {
  const baseline: Record<string, string> = {};
  if (!hasGit()) return baseline;

  const tracked = runGit(["diff", "--name-only", "HEAD"], cwd);
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"], cwd);

  const paths = new Set<string>();
  if (tracked.ok) {
    for (const p of tracked.stdout.split("\n")) if (p.length > 0) paths.add(p);
  }
  if (untracked.ok) {
    for (const p of untracked.stdout.split("\n")) if (p.length > 0) paths.add(p);
  }

  for (const p of paths) {
    const hash = hashWorkingTreeFile(p, cwd);
    if (hash !== undefined) baseline[p] = hash;
  }
  return baseline;
}

/**
 * Persist the claim-time dirty baseline to `.stride-claim-dirty.json`.
 * Best-effort (never throws) and mode 0o600 like the other state artifacts — it
 * holds ONLY repo-root-relative paths and blob SHAs, never the API URL or bearer
 * token. Gitignore this file alongside the other `.stride-*` state artifacts.
 */
export function writeClaimDirtyBaseline(
  cwd: string,
  baseline: Record<string, string>,
): void {
  writeStateFile(path.join(cwd, CLAIM_DIRTY_BASELINE_FILE), JSON.stringify(baseline));
}

/**
 * Read `.stride-claim-dirty.json`, returning the path→blob-SHA baseline map. A
 * missing, unreadable, or malformed file (or any non-object JSON) degrades to an
 * empty map — which makes captureChangedFiles capture everything. Never throws.
 */
export function readClaimDirtyBaseline(cwd: string): Record<string, string> {
  const file = path.join(cwd, CLAIM_DIRTY_BASELINE_FILE);
  if (!fs.existsSync(file)) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(readTextFile(file));
  } catch {
    return {};
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/**
 * Persist the captured snapshot to `.stride-changed-files.json`. Best-effort:
 * a write failure (e.g. cwd does not exist) is swallowed, never thrown. Shared
 * by finalizeAfterDoing and selfHealChangedFilesUpload so both produce the
 * identical on-disk artifact.
 */
function writeSnapshot(cwd: string, snapshot: ChangedFile[]): void {
  writeStateFile(path.join(cwd, CHANGED_FILES_SNAPSHOT_FILE), JSON.stringify(snapshot));
}

/**
 * Record the outcome of a changed_files upload to `.stride-diff-upload-state`.
 *
 * The file holds ONLY the task id and the HTTP status code — never the API URL
 * or bearer token (W1094 security contract). Mirrors stride-hook.sh's
 * record_diff_upload_state byte-for-byte:
 *
 *   task_id=<id>
 *   http_code=<code>
 *
 * Best-effort: a write failure is swallowed. A missing state file means "no
 * healthy upload on record", which makes the before_review self-heal re-upload.
 */
export function recordDiffUploadState(
  cwd: string,
  taskId: string,
  httpCode: number,
  base?: string,
): void {
  // (D142) The trust-guard-resolved snapshot base rides along (a commit SHA
  // only — never a URL or token) so the before_review self-heal reuses the
  // after_doing-time judgment instead of re-resolving against origin refs the
  // section's own `git push` may have moved.
  const baseLine = base ? `base=${base}\n` : "";
  writeStateFile(
    path.join(cwd, DIFF_UPLOAD_STATE_FILE),
    `task_id=${taskId}\nhttp_code=${httpCode}\n${baseLine}`,
  );
}

/**
 * Read `.stride-diff-upload-state`, returning the recorded task id and HTTP
 * code. httpCode is returned as a string so callers can mirror the shell's
 * `case "$_state_code" in 2*)` prefix test. A missing file or missing keys
 * degrades to undefined; never throws.
 */
export function readDiffUploadState(cwd: string): {
  taskId: string | undefined;
  httpCode: string | undefined;
  base: string | undefined;
} {
  const file = path.join(cwd, DIFF_UPLOAD_STATE_FILE);
  if (!fs.existsSync(file)) {
    return { taskId: undefined, httpCode: undefined, base: undefined };
  }

  let text: string;
  try {
    text = readTextFile(file);
  } catch {
    return { taskId: undefined, httpCode: undefined, base: undefined };
  }

  let taskId: string | undefined;
  let httpCode: string | undefined;
  let base: string | undefined;
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (key === "task_id") taskId = value;
    else if (key === "http_code") httpCode = value;
    else if (key === "base") base = value; // (D142) resolved snapshot base
  }
  return { taskId, httpCode, base };
}

export interface FinalizeOptions {
  cwd: string;
  command: string;
  taskId: string | undefined;
  baseRef: string | undefined;
  /** (D142) Whether TASK_BASE_REF carries the TASK_BASE_REF_TRUSTED marker — a
   * base this claim's post-before_doing capture wrote, exempt from the trust
   * guard's branch-point rule. */
  trusted?: boolean;
  /** (W2998) The cached `TASK_NEEDS_REVIEW` written from the claim response —
   * the no-review gate's flag. Absent means upload. */
  needsReview?: string;
  /** (W2998) The cached `TASK_IDENTIFIER`, so the gate also recognises an
   * identifier-style /complete URL (`W42`) as this task. */
  identifier?: string;
  /** (W2998) The server's hook env for the phase (before_review), overlaid on
   * the cache for the gate — the server decides. Only TASK_NEEDS_REVIEW,
   * TASK_ID and TASK_IDENTIFIER are read from it. */
  hookEnv?: Record<string, string | undefined>;
}

/**
 * (W2998) The env the no-review gate reads: the cached claim values, with the
 * server's phase hook env (when supplied) overriding them key by key.
 */
function gateEnv(opts: FinalizeOptions): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    TASK_ID: opts.taskId,
    TASK_IDENTIFIER: opts.identifier,
    TASK_NEEDS_REVIEW: opts.needsReview,
  };
  const hook = opts.hookEnv ?? {};
  for (const key of ["TASK_ID", "TASK_IDENTIFIER", "TASK_NEEDS_REVIEW"]) {
    const value = hook[key];
    if (typeof value === "string" && value !== "") env[key] = value;
  }
  return env;
}

/**
 * (D142) Resolve the snapshot base for a finalize/self-heal pass, reusing the
 * judgment already persisted for THIS task when present. The early after_doing
 * capture resolves the base against the PRE-push origin refs and records it; a
 * later refresh (or the before_review self-heal) must reuse that value rather
 * than re-resolving against origin refs the section's own `git push` may have
 * moved (a correct base would look stale and recompute to HEAD, emptying the
 * snapshot). Falls back to a fresh trust-guard resolution only when no persisted
 * base exists for this task (e.g. the very first capture, or a host restart
 * before any PUT recorded one).
 */
function resolveWindowBase(
  opts: FinalizeOptions,
  targetId: string,
  state: { taskId: string | undefined; base: string | undefined },
): string {
  if (state.taskId === targetId && state.base !== undefined) {
    return state.base;
  }
  return resolveSnapshotBase(opts.baseRef ?? "", opts.cwd, opts.trusted ?? false);
}

/**
 * After-doing finalizer: capture diffs, persist the snapshot to
 * `.stride-changed-files.json`, fire-and-forget PUT it to the server, and
 * record the upload outcome (task id + HTTP code) to
 * `.stride-diff-upload-state` so the before_review self-heal can tell whether
 * the diff already landed.
 *
 * Every error path degrades to a no-op. Returns once the PUT settles (or
 * fails); callers may either await the promise or drop it on the floor —
 * either way the agent's completion request is unaffected.
 */
export async function finalizeAfterDoing(opts: FinalizeOptions): Promise<void> {
  const { cwd, command } = opts;

  // Target the upload by the /complete URL id (D127); the env-cache TASK_ID is
  // only a fallback for the claim path, whose URL carries no id. This removes
  // the dependency on the claim having seeded the cache with the correct id.
  const targetId = taskIdFromCommand(command) || opts.taskId;

  // (W2998, port of stride W2993) A task that needs no review sends no diff:
  // no base resolution, no capture, no snapshot file (remove one an earlier
  // attempt left), no PUT and no upload-state record. The flag comes only
  // from the server-written env cache, and an absent flag means upload.
  if (taskSkipsDiffUpload(targetId, gateEnv(opts))) {
    try {
      fs.rmSync(path.join(cwd, CHANGED_FILES_SNAPSHOT_FILE), { force: true });
    } catch {
      // best-effort; a leftover snapshot is gitignored and cleared at claim
    }
    return;
  }

  // (D142) Resolve the snapshot base through the trust guard once per task
  // window — the early pre-gate capture records it, later refreshes reuse it.
  const snapBase = resolveWindowBase(opts, targetId ?? "", readDiffUploadState(cwd));

  let snapshot: ChangedFile[] = [];
  try {
    snapshot = captureChangedFiles(snapBase, cwd);
  } catch {
    snapshot = [];
  }

  writeSnapshot(cwd, snapshot);

  if (!targetId) return;
  const { apiBase, token } = readStrideAuth(cwd);
  if (!apiBase || !token) return;

  // (W2998) A 2xx deletes the snapshot inside the helper.
  const code = await putChangedFiles(
    apiBase,
    token,
    targetId,
    snapshot,
    path.join(cwd, CHANGED_FILES_SNAPSHOT_FILE),
  );
  recordDiffUploadState(cwd, targetId, code, snapBase);
}

/**
 * Before-review self-heal: re-upload the changed-files snapshot when the
 * after_doing finalize never landed it. Ports stride-hook.sh's
 * self_heal_changed_files_upload (the HOOK_NAME gate lives in the caller, which
 * only invokes this on the before_review event).
 *
 * Re-uploads when the recorded state is missing, was written for a different
 * task, or carries a non-2xx HTTP code. When the state already shows a 2xx for
 * this task, it is a no-op (the diff is already on the server) and the existing
 * snapshot is left untouched. Credentials are resolved BEFORE re-capturing so a
 * missing token leaves the prior snapshot intact rather than clobbering it.
 *
 * Best-effort: every error path degrades to a no-op; never throws.
 */
export async function selfHealChangedFilesUpload(
  opts: FinalizeOptions,
): Promise<void> {
  const { cwd, command } = opts;

  // Target the upload by the /complete URL id (D127); fall back to the env-cache
  // TASK_ID only when the command URL carries no id. finalize and self-heal MUST
  // agree on the target id, so both resolve it the same way — otherwise the
  // finalize (URL-targeted) and this self-heal would disagree on which task the
  // recorded state belongs to.
  const targetId = taskIdFromCommand(command) || opts.taskId;
  if (!targetId) return;

  // (W2998, port of stride W2993) No diff for a no-review task. Not optional:
  // the skipped finalize wrote no upload-state record, and a missing record
  // otherwise reads as a failed upload, so the retry below would capture and
  // send the diff anyway. The server's before_review hook env overrides the
  // cache, so a cached `false` with a server `true` still uploads.
  if (taskSkipsDiffUpload(targetId, gateEnv(opts))) return;

  // Already healthy? A recorded 2xx for this exact task means the after_doing
  // upload landed — nothing to heal, and we must not overwrite the snapshot.
  const state = readDiffUploadState(cwd);
  if (state.taskId === targetId && (state.httpCode ?? "").startsWith("2")) {
    return;
  }

  // Resolve credentials before touching the snapshot so a missing token leaves
  // the prior (possibly stale) snapshot intact rather than clobbering it.
  const { apiBase, token } = readStrideAuth(cwd);
  if (!apiBase || !token) return;

  // (D142) Reuse the base finalizeAfterDoing resolved and persisted for THIS
  // task; only re-resolve fresh when no persisted judgment exists (process
  // killed before any PUT). Re-resolving unconditionally here would re-judge
  // against origin refs the after_doing section's own `git push` may have moved.
  const snapBase = resolveWindowBase(opts, targetId, state);

  let snapshot: ChangedFile[] = [];
  try {
    snapshot = captureChangedFiles(snapBase, cwd);
  } catch {
    snapshot = [];
  }

  writeSnapshot(cwd, snapshot);

  const code = await putChangedFiles(
    apiBase,
    token,
    targetId,
    snapshot,
    path.join(cwd, CHANGED_FILES_SNAPSHOT_FILE),
  );
  recordDiffUploadState(cwd, targetId, code, snapBase);

  // W1658: fail loud on a terminal upload failure. The before_review self-heal
  // is the LAST retry, so a non-2xx here means the diff is definitively lost for
  // this task. Emit a distinct (from putChangedFiles' per-attempt warning) signal
  // and mark the state file unresolved so the failure is queryable, not silent.
  // Fail-soft: never disturb the already-succeeded /complete. A later 2xx PUT
  // calls recordDiffUploadState, which truncates the state file and self-clears
  // the mark. A legitimately-empty diff that PUTs 2xx takes the success path.
  // Only the id + HTTP code are recorded — never the bearer token.
  if (!String(code).startsWith("2")) {
    console.error(
      `stride-hook: CHANGED_FILES UPLOAD UNRESOLVED for task ${targetId} (HTTP ${code}) after the before_review retry — the review will show NO file diffs. Re-run the changed_files PUT to recover.`,
    );
    appendStateFile(path.join(cwd, DIFF_UPLOAD_STATE_FILE), "unresolved=yes\n");
  }
}

/**
 * Reads the env cache file directly and returns TASK_ID and TASK_BASE_REF,
 * plus (W2998) TASK_NEEDS_REVIEW and TASK_IDENTIFIER for the no-review gate.
 * Mirrors loadEnvCache in index.ts but is intentionally independent — the
 * caller does not need TASK_BASE_REF to be in TASK_ENV_KEYS, and a missing
 * file or missing keys degrades to undefined rather than throwing.
 */
export function readFinalizerEnv(cwd: string): {
  taskId: string | undefined;
  baseRef: string | undefined;
  trusted: boolean;
  needsReview: string | undefined;
  identifier: string | undefined;
} {
  const empty = {
    taskId: undefined,
    baseRef: undefined,
    trusted: false,
    needsReview: undefined,
    identifier: undefined,
  };
  const file = path.join(cwd, ENV_CACHE_FILE);
  if (!fs.existsSync(file)) return empty;

  let text: string;
  try {
    text = readTextFile(file);
  } catch {
    return empty;
  }

  let taskId: string | undefined;
  let baseRef: string | undefined;
  let trusted = false;
  let needsReview: string | undefined;
  let identifier: string | undefined;
  for (const line of text.split("\n")) {
    const match = line.match(/^([A-Z_][A-Z0-9_]*)='((?:[^'\\]|\\.)*)'$/);
    if (!match) continue;
    const value = match[2].replace(/\\(.)/g, "$1");
    if (match[1] === "TASK_ID") taskId = value;
    else if (match[1] === "TASK_BASE_REF") baseRef = value;
    // (D142) TASK_BASE_REF_TRUSTED marks a base this claim's post-before_doing
    // capture wrote — exempt from resolveSnapshotBase's branch-point rule.
    else if (match[1] === "TASK_BASE_REF_TRUSTED") trusted = value === "1";
    // (W2998) The claim response's needs_review — the no-review gate's flag —
    // and the identifier the gate also matches an identifier URL against.
    else if (match[1] === "TASK_NEEDS_REVIEW") needsReview = value;
    else if (match[1] === "TASK_IDENTIFIER") identifier = value;
  }
  return { taskId, baseRef, trusted, needsReview, identifier };
}
