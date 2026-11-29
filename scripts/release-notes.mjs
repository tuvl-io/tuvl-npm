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
const changelog = readFileSync(file, "utf8");
const heading = new RegExp(`^## \\[${version.replace(/[.+]/g, "\\$&")}\\].*$`, "m").exec(changelog);
if (!heading) fail(`CHANGELOG.md has no '## [${version}]' heading`);

const rest = changelog.slice(heading.index + heading[0].length);
const end = rest.search(/^## /m);
const body = (end === -1 ? rest : rest.slice(0, end))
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
