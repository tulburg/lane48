// S-13 v2: the command Spill runs to wake a Lane48 session.
import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WAKE = join(import.meta.dir, "../scripts/lane48-wake");
const APP = mkdtempSync(join(tmpdir(), "wake-app-")) + "/Lane48.app";
require("node:fs").mkdirSync(APP);

function wake(args, env) {
  return spawnSync(WAKE, args, { env: { ...process.env, ...env }, encoding: "utf8" });
}

// S-13 v2: Spill's form, `lane48-wake spill SESSION APP`, with the message in the environment.
function spillHome() {
  const home = mkdtempSync(join(tmpdir(), "wake-home-"));
  require("node:fs").mkdirSync(join(home, "sessions"));
  writeFileSync(join(home, "sessions/ab-1.json"), "{}");
  return home;
}
const message = "Spill: the user acted on the board at /work\nS-1  answer  A \"quoted\" $title";

test("Spill's message is stored whole, a quit Lane48 is started, and it exits 0 once taken", () => {
  const home = spillHome();
  const file = join(home, "inbox/ab-1~41-7.wake");
  const start = `sleep 1; cat "${file}" > "${home}/taken"; rm "${file}"`;
  const r = wake(["spill", "ab-1", APP], { LANE48_HOME: home, LANE48_START: start, LANE48_WAIT: "10", SPILL_MESSAGE: message, SPILL_WAKE_ID: "41-7" });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(require("node:fs").readFileSync(join(home, "taken"), "utf8")).toBe(message);
  expect(readdirSync(join(home, "inbox"))).toEqual([]);
});

test("Spill is told when Lane48 has no such session, does not take the message, or the call is wrong", () => {
  const home = spillHome();
  const env = { LANE48_HOME: home, LANE48_START: "true", LANE48_WAIT: "1", SPILL_MESSAGE: message, SPILL_WAKE_ID: "41-8" };
  const gone = wake(["spill", "zz-9", APP], env);
  expect(gone.status).toBe(66);
  expect(gone.stderr).toContain("Lane48 has no session zz-9");
  expect(existsSync(join(home, "inbox"))).toBe(false);
  const late = wake(["spill", "ab-1", APP], env);
  expect(late.status).toBe(75);
  expect(late.stderr).toContain("did not take the message");
  expect(wake(["notes", "/bin/echo", APP, "message", "1"], env).status).toBe(64); // the bridge's old form
  expect(wake(["spill", "../ab-1", APP], env).status).toBe(64);
  expect(wake(["spill", "ab-1", "/bin"], env).status).toBe(64);
  expect(wake(["spill", "ab-1", APP], { ...env, SPILL_WAKE_ID: "a/b" }).status).toBe(64);
  expect(wake(["spill", "ab-1", APP], { ...env, SPILL_MESSAGE: "" }).status).toBe(64);
  const deleted = wake(["spill", "ab-1", APP], { ...env, SPILL_WAKE_ID: "41-9", LANE48_WAIT: "10", LANE48_START: `rm "${home}/sessions/ab-1.json" "${home}/inbox/ab-1~41-9.wake"` });
  expect(deleted.status).toBe(66);
});
