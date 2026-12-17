// (W3266) The environment a dispatched subagent runs with. Pi-free, so it is
// testable without the runtime.
//
// STRIDE_PI_SUBAGENT=1 tells the child's hook bridge (if it loads one) that it
// is a subagent: it never stores a session key of its own, so any session
// signal it sends goes out under its parent's key and the subagent never shows
// on /agents as a session of its own. The name matches SUBAGENT_ENV in
// ../hook-bridge/session-signal.ts.

export const SUBAGENT_ENV = "STRIDE_PI_SUBAGENT";

export function childEnv(
  parent: NodeJS.ProcessEnv,
  agentDir: string,
): NodeJS.ProcessEnv {
  return { ...parent, PI_CODING_AGENT_DIR: agentDir, [SUBAGENT_ENV]: "1" };
}
