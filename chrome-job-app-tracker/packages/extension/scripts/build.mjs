// Bundle the extension. The build id goes into the bundles and, last, into
// dist/build-id.txt: the running copy compares the two to spot a newer build
// on disk and reload itself (see reloadIfRebuilt in src/background.ts).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const extDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const entries = ["content", "popup", "background", "dashboard", "linkedin-early"];

async function bundle(buildId, write) {
  const result = await Bun.build({
    entrypoints: entries.map((e) => path.join(extDir, "src", `${e}.ts`)),
    outdir: write ? path.join(extDir, "dist") : undefined,
    format: "iife",
    minify: true,
    define: { __JAT_BUILD_ID__: JSON.stringify(buildId) },
  });
  if (!result.success) throw new AggregateError(result.logs, "build failed");
  return Promise.all(result.outputs.map((o) => o.text()));
}

// Same sources, same id: a rebuild that changes nothing reloads nothing.
const hash = createHash("sha256");
for (const code of await bundle("", false)) hash.update(code);
for (const file of readdirSync(extDir)
  .filter((f) => /\.html$|^manifest\.json$/.test(f))
  .sort())
  hash.update(readFileSync(path.join(extDir, file)));
const buildId = hash.digest("hex").slice(0, 16);

await bundle(buildId, true);
writeFileSync(path.join(extDir, "dist", "build-id.txt"), `${buildId}\n`);
console.log(`extension build ${buildId}`);
