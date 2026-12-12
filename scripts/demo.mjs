// Demo-only launcher. Keep fault selection out of the runner and evaluator.
import { randomUUID } from "node:crypto";

const modes = new Map([
  ["correct", "demo"],
  ["editor", "editor"],
  ["unauthorized-update", "live-unauthorized-update"],
  ["denied-but-mutated", "live-denied-but-mutated"],
]);
const [mode = "correct", ...extra] = process.argv.slice(2);
if (!modes.has(mode) || extra.length) {
  console.error("Usage: node scripts/demo.mjs correct|editor|unauthorized-update|denied-but-mutated");
  process.exitCode = 2;
} else {
  const editor = mode === "editor";
  process.env.ACCESSCHECK_DEMO_MODE = editor ? "correct" : mode;
  // Run the real CLI in this process, preserving its exit code and signal
  // handlers without shell-specific environment syntax or a second child.
  process.argv = [process.execPath, "dist/cli.js", "run", editor ? "examples/editor.json" : "examples/project.json",
    `results/${modes.get(mode)}-${randomUUID()}.json`];
  await import("../dist/cli.js");
}
