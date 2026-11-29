// Print the CHANGELOG.md section of a release, for its GitHub release page.
//   node scripts/release-notes.mjs v2.1.1 [CHANGELOG.md]
import { readFileSync } from "node:fs";

const REPO = "tuvl-io/tuvl-npm";
const [tag, file = new URL("../CHANGELOG.md", import.meta.url)] = process.argv.slice(2);

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

if (!tag) fail("usage: node scripts/release-notes.mjs vX.Y.Z [CHANGELOG.md]");
const version = tag.replace(/^v/, "");
const lines = readFileSync(file, "utf8").split("\n");
// matched as plain text: a tag never becomes part of a pattern
const title = `## [${version}]`;
const start = lines.findIndex((line) => line.trimEnd() === title || line.startsWith(`${title} `));
if (start === -1) fail(`CHANGELOG.md has no '${title}' heading`);

const rest = lines.slice(start + 1);
const end = rest.findIndex((line) => line.startsWith("## "));
const body = (end === -1 ? rest : rest.slice(0, end))
  .join("\n")
  .trimEnd()
  .replace(/\n-{3,}$/, "")
  .trim();
if (!body) fail(`the '## [${version}]' section of CHANGELOG.md is empty`);

// A release page has no folder of its own, so relative links must point at the tagged files.
console.log(
  body.replace(/\]\((?![a-z][a-z0-9+.-]*:|\/\/)([^)\s]+)\)/g, (_, target) => {
    const path = target.startsWith("#") ? `CHANGELOG.md${target}` : target.replace(/^\.\//, "");
    return `](https://github.com/${REPO}/blob/${tag}/${path})`;
  }),
);
