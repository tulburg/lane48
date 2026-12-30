// A Chrome of its own for tests: an empty throwaway profile with the real extension loaded. Never
// touches the Chrome you use. The extension is loaded over a pipe, as Chrome requires.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createAllowed } from "../../ui/engines/local/allowed.js";
import { createBrowser } from "../../ui/engines/local/browser/browser.js";
import { createLink, prepare } from "../../ui/engines/local/browser/link.js";

// A test build of Chrome is preferred: macOS quits a windowless Google Chrome after 30 seconds.
const builds = join(homedir(), ".cache/puppeteer/chrome");
const TEST_BUILD = existsSync(builds) && [...new Bun.Glob("*/*/*.app/Contents/MacOS/Google Chrome for Testing").scanSync(builds)].map((path) => join(builds, path)).sort().at(-1);
const CHROME = (process.env.LANE48_TEST_CHROME !== "installed" && TEST_BUILD) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const hasChrome = existsSync(CHROME);

export async function startChrome() {
  const home = mkdtempSync(join(tmpdir(), "lane48-browser-test-"));
  const dir = join(home, "extension");
  const settings = await prepare(dir);
  let browser;
  const link = createLink(settings, (m) => browser?.onEvent(m));
  const allowed = createAllowed(join(home, "allowed.json"));
  browser = createBrowser({ link, allowed });
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", `--user-data-dir=${join(home, "profile")}`, "--no-first-run", "--no-default-browser-check", "--window-size=1280,900", "--host-resolver-rules=MAP *.test 127.0.0.1", "--use-mock-keychain", "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  let next = 1;
  const asks = new Map();
  let rest = "";
  chrome.stdio[4].setEncoding("utf8").on("data", (chunk) => {
    const all = (rest + chunk).split("\0");
    rest = all.pop();
    for (const m of all.map((x) => JSON.parse(x))) if (m.id) asks.get(m.id)?.(m), asks.delete(m.id);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => reject(new Error(`${method} got no answer`)), 20_000);
    asks.set(id, (m) => (clearTimeout(timer), m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
    chrome.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) })}\0`);
  });
  const { id } = await send("Extensions.loadUnpacked", { path: dir });
  if (!(await link.wait(20_000))) throw new Error("The extension did not connect.");
  return {
    browser, link, allowed, settings, extension: id, send, home,
    async close() {
      link.close();
      const gone = new Promise((r) => chrome.once("exit", r));
      await send("Browser.close").catch(() => chrome.kill());
      await Promise.race([gone, new Promise((r) => setTimeout(() => (chrome.kill("SIGKILL"), r()), 5000))]);
      rmSync(home, { recursive: true, force: true });
    },
  };
}
