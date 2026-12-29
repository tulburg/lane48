import { fileURLToPath } from "node:url";

// The environment Lane48 hands to what it starts (S-32). Lane48 launched from another agent's
// session inherits that agent's variables: its identity (CLAUDECODE made Spill call Lane48
// "claude-code") and its credentials (an API key every model written command could read).
// Neither belongs to Lane48, so both are left out. Everything else stays.

export const AGENT_VARIABLE = /^(CLAUDE|ANTHROPIC|OPENAI|CODEX|OPENCODE)|(_TOKEN|_API_KEY|_SECRET)$/i;

// A copy of `env` without the agent and credential variables.
export const cleanEnv = (env = process.env) =>
  Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && !AGENT_VARIABLE.test(name)));

const WAKE = fileURLToPath(new URL("../../../scripts/lane48-wake", import.meta.url));

// The command that wakes `session` with a message (S-13 v2), for the programs its agent runs to use:
// `spill agent wake NAME --command $LANE48_WAKE`. Spill takes it as separate words, so a path with a
// space cannot be given. None in a development build, which takes no messages.
export function wakeCommand(session, app = process.env.LANE48_APP) {
  const words = [WAKE, "spill", session, app];
  return session && app && words.every((w) => /^[^\s'"$`\\]+$/.test(w)) ? words.join(" ") : null;
}

// What a session's own commands start with.
export function commandEnv(session) {
  const { LANE48_WAKE, ...env } = cleanEnv();
  const wake = wakeCommand(session);
  return { ...env, ...(wake && { LANE48_WAKE: wake }) };
}

// Removes them from `env` itself (the engine's own process.env at start), so every process the
// engine starts, now or later, begins without them. Returns the names removed.
export function scrub(env = process.env) {
  const removed = Object.keys(env).filter((name) => AGENT_VARIABLE.test(name));
  for (const name of removed) delete env[name];
  return removed;
}
