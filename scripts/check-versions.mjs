// Fails when version strings in docs and demo drift from package.json.
// Usage: node scripts/check-versions.mjs
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
const { version } = pkg;

/** file -> strings it must contain */
const required = {
  "llms.txt": [`(v${version})`],
  "llms-full.txt": [`(v${version})`],
  "docs/GUIDE.md": [`v${version}`],
  "SECURITY.md": [`latest \`${version}\``],
  "demo/index.html": [`layout-scan@${version}`, `>v${version}<`],
  "src/core/version.ts": [`"${version}"`],
  "CHANGELOG.md": [`## [${version}]`],
};
// Any other pin of this package in these files is stale.
const pin = /(?:layout-scan@|layout-scan` v|layout-scan v)(\d+\.\d+\.\d+)/g;

const problems = [];
for (const [file, needles] of Object.entries(required)) {
  const text = read(file);
  for (const needle of needles) {
    if (!text.includes(needle)) problems.push(`${file}: missing "${needle}"`);
  }
  if (file === "CHANGELOG.md") continue;
  for (const [match, found] of text.matchAll(pin)) {
    if (found !== version) problems.push(`${file}: stale version ${match}`);
  }
}

// The MCP Registry checks the name and the length of the description.
const server = JSON.parse(read("server.json"));
if (server.version !== version || server.packages?.[0]?.version !== version) {
  problems.push(`server.json: version must be ${version}`);
}
if (server.name !== pkg.mcpName) problems.push("server.json: name must equal mcpName");
if (!(server.description?.length <= 100))
  problems.push("server.json: description over 100 characters");

if (problems.length > 0) {
  console.error(`check-versions: FAIL (package.json is ${version})\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`check-versions: OK (${version})`);
