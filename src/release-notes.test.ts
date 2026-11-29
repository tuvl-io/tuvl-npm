import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const script = resolve("scripts/release-notes.mjs");
const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
const changelog = join(dir, "CHANGELOG.md");
writeFileSync(
  changelog,
  `# Changelog

## [Unreleased]

## [2.1.10] — 2027-01-01

ten

## [2.1.1] — 2026-11-28

Summary. See [releasing](CONTRIBUTING.md#releasing), [below](#211) and [the site](https://tuvl.dev).

---

## [2.1.0-beta.1] — 2026-11-10

beta
`,
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const notes = (tag: string, file = changelog) =>
  spawnSync(process.execPath, [script, tag, file], { encoding: "utf8" });

describe("release notes", () => {
  it("prints that release only, with links that work on a release page", () => {
    const base = "https://github.com/tuvl-io/tuvl-npm/blob/v2.1.1";
    expect(notes("v2.1.1").stdout).toBe(
      `Summary. See [releasing](${base}/CONTRIBUTING.md#releasing), [below](${base}/CHANGELOG.md#211) and [the site](https://tuvl.dev).\n`,
    );
    expect(notes("v2.1.0-beta.1").stdout).toBe("beta\n");
  });

  it.each(["v2.1.2", "vUnreleased", "v2\\.1\\.1", "v2.1.(1|10)", "v2.1.\\d", "v["])("fails when %s has no notes", (tag) => {
    const result = notes(tag);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("::error::");
  });

  it("reads the real changelog", () => {
    const result = spawnSync(process.execPath, [script, "v2.1.1"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("npm install @tuvl/client@2.1.1");
  });
});
