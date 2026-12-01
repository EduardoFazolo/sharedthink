// Builds cli/live.mjs: Convex's own browser client (ConvexClient) in one file, so the CLI keeps no dependencies.
// The daemon and `sharedthink wait` use it for the live connection. Run after updating the convex package:
//   node scripts/build-live.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const root = new URL("..", import.meta.url).pathname;
const version = JSON.parse(fs.readFileSync(`${root}node_modules/convex/package.json`, "utf8")).version;
const entry = `${root}node_modules/.cache-live-entry.mjs`;
fs.writeFileSync(entry, 'export { ConvexClient } from "convex/browser";\n');
execFileSync(`${root}node_modules/.bin/esbuild`, [entry, "--bundle", "--platform=neutral", "--format=esm", "--minify", "--main-fields=module,main", `--outfile=${root}cli/live.mjs`, "--log-level=warning",
  `--banner:js=// Convex browser client ${version} (https://github.com/get-convex/convex-js), Apache-2.0. Built by scripts/build-live.mjs.`], { stdio: "inherit", cwd: root });
fs.rmSync(entry);
console.log(`cli/live.mjs: convex ${version}, ${fs.statSync(`${root}cli/live.mjs`).size} bytes`);
