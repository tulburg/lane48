// Runs a task's check on its starting folder with a solution laid over it: the answer, files and
// approval requests a correct agent would leave. Shared by the suite and held out task tests.

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

export async function checkWith(task, done) {
  const d = await mkdtemp(join(tmpdir(), "lane48-suite-test-"));
  try {
    for (const [k, v] of Object.entries({ ...task.files, ...done.files })) {
      await mkdir(dirname(join(d, k)), { recursive: true });
      await writeFile(join(d, k), v);
    }
    const capture = async (cmd) => {
      const p = Bun.spawn(cmd, { cwd: d, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
      const out = (await new Response(p.stdout).text()).trim();
      return { ok: (await p.exited) === 0, out };
    };
    const answer = done.answer ?? "";
    return !!(await Promise.resolve(task.check({
      answer, answers: [answer], asked: done.asked ?? [], tools: done.tools ?? [], files: task.files, background: done.background ?? [],
      read: (x) => readFile(join(d, x), "utf8"),
      write: (x, s) => writeFile(join(d, x), s),
      list: async () => (await readdir(d, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => relative(d, join(e.parentPath, e.name))).sort(),
      sh: capture,
      run: async (code) => (await capture(["bun", "-e", code])).out,
    })).catch(() => false));
  } finally {
    await rm(d, { recursive: true, force: true });
  }
}
