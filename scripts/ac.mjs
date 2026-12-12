import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

console.error("Preparing AccessCheck. Building the application...");
const require = createRequire(import.meta.url);
const root = new URL("../",import.meta.url);
const options = {cwd:fileURLToPath(root),stdio:"inherit"};
const build = spawnSync(process.execPath,[require.resolve("typescript/bin/tsc")],options);
if (build.error) console.error("Could not start the build. Run npm ci and try again.");
if (build.status !== 0) {
  process.exitCode = build.status ?? 2;
} else {
  const cli = fileURLToPath(new URL("dist/cli.js",root));
  const child = spawnSync(process.execPath,[cli,...process.argv.slice(2)],options);
  if (child.error) console.error("Could not start AccessCheck.");
  process.exitCode = child.status ?? 2;
}
