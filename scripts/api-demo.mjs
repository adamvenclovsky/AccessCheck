// Demo-only launcher: starts the fictional document API and runs examples/api-documents.json
// against it in a child process. Fault selection stays here, outside the runner and evaluator.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startApiTarget } from "./api-target.mjs";

// Paths are relative to the repository, so the demo works from any working directory.
const repo = path => fileURLToPath(new URL("../" + path, import.meta.url));
const faults = new Map([["correct", "none"], ["leak", "leak"], ["server-error", "server-error"]]);
const [mode = "correct", ...extra] = process.argv.slice(2);
if (!faults.has(mode) || extra.length) {
  console.error("Usage: node scripts/api-demo.mjs correct|leak|server-error");
  process.exitCode = 2;
} else {
  const target = await startApiTarget({ fault: faults.get(mode) });
  try {
    const config = JSON.parse(readFileSync(repo("examples/api-documents.json"), "utf8"));
    config.environment.baseURL = target.origin;
    const base = repo("results/api-" + mode + "-" + randomUUID());
    mkdirSync(repo("results"), { recursive: true });
    writeFileSync(base + ".project.json", JSON.stringify(config, null, 2));
    // A child process keeps this event loop free to serve the fictional API during the run.
    const env = { ...process.env, AC_API_ALICE: target.tokens.alice, AC_API_BOB: target.tokens.bob };
    const run = spawn(process.execPath, [repo("dist/cli.js"), "run", base + ".project.json", base + ".json", "--html", base + ".html"],
      { env, stdio: "inherit" });
    const [code] = await once(run, "close");
    process.exitCode = code ?? 2;
  } finally {
    await target.close();
  }
}
