import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkills } from "../ui/engines/local/skills.js";

test("skill import copies files, persists metadata and scopes references to the installed copy", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lane48-skill-"));
  const source = join(temp, "source");
  const directory = join(temp, "managed");
  const skills = createSkills(directory);
  try {
    await mkdir(join(source, "reference"), { recursive: true });
    const text = "---\nname: release-notes\ndescription: Write release notes\n---\nRead [guidance](reference/guide.md) first.";
    await writeFile(join(source, "SKILL.md"), text);
    await writeFile(join(source, "reference", "guide.md"), "Use headings.");
    expect(await skills.install({ path: source })).toEqual([
      { name: "release-notes", description: "Write release notes", source: await realpath(source), enabled: true },
    ]);
    await expect(skills.install({ path: source })).rejects.toThrow("already installed");
    await writeFile(join(source, "reference", "guide.md"), "Source changed.");
    const reopened = createSkills(directory);
    const skill = await reopened.selected("release-notes");
    expect(skill.instructions).toContain("Read [guidance]");
    expect(await skill.read("reference/guide.md")).toBe("Use headings.");
    await expect(skill.read("../metadata.json")).rejects.toThrow("inside");
    await expect(skill.read("/etc/hosts")).rejects.toThrow("inside");
    await reopened.enable({ name: "release-notes", enabled: false });
    await expect(skills.selected("release-notes")).rejects.toThrow("disabled");
    await reopened.remove({ name: "release-notes" });
    expect(await skills.list()).toEqual([]);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("skill import rejects malformed metadata, outside references and symlinks", async () => {
  const temp = await mkdtemp(join(tmpdir(), "lane48-skill-"));
  const source = join(temp, "source");
  const skills = createSkills(join(temp, "managed"));
  try {
    await mkdir(source);
    const file = join(source, "SKILL.md");
    const header = "---\nname: demo\ndescription: A demonstration\n---\n";
    await writeFile(file, "---\nname: demo\n---\nHello.");
    await expect(skills.install({ path: source })).rejects.toThrow("description");
    await writeFile(file, header + "See [outside](../private.txt).");
    await expect(skills.install({ path: source })).rejects.toThrow("outside");
    await writeFile(file, header + "See the reference.");
    await symlink(file, join(source, "reference.md"));
    await expect(skills.install({ path: source })).rejects.toThrow("Symbolic links");
    expect(await skills.list()).toEqual([]);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
