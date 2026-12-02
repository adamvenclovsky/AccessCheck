// Demo-only launcher. Keep fault selection out of the runner and evaluator.
const modes = new Map([
  ["correct", "results/demo.json"],
  ["unauthorized-update", "results/live-unauthorized-update.json"],
  ["denied-but-mutated", "results/live-denied-but-mutated.json"],
]);
const [mode = "correct", ...extra] = process.argv.slice(2);
if (!modes.has(mode) || extra.length) {
  console.error("Usage: node scripts/demo.mjs correct|unauthorized-update|denied-but-mutated");
  process.exitCode = 2;
} else {
  process.env.ACCESSCHECK_DEMO_MODE = mode;
  // Run the real CLI in this process, preserving its exit code and signal
  // handlers without shell-specific environment syntax or a second child.
  process.argv = [process.execPath, "dist/cli.js", "run", "examples/project.json", modes.get(mode)];
  await import("../dist/cli.js");
}
