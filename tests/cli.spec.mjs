import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { evaluate } from "../dist/evaluation.js";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const config = () => read("examples/project.json");
const evidence = () => read("examples/correct.json");
function cli(info, command, project, observations) {
  const path = info.outputPath("project.json");
  const report = info.outputPath(`report-${randomUUID()}.json`);
  writeFileSync(path, JSON.stringify(project));
  const args = [command, path];
  if (observations) {
    const file = info.outputPath("observations.json");
    writeFileSync(file, JSON.stringify(observations));
    args.push(file);
  }
  if (["run", "replay"].includes(command)) args.push(report);
  const process = spawnSync("node", ["dist/cli.js", ...args], {
    encoding: "utf8",
    timeout: 25000,
  });
  if (process.error) throw process.error;
  return {
    code: process.status,
    stdout: process.stdout,
    text: process.stdout + process.stderr,
    report: existsSync(report) ? read(report) : undefined,
  };
}
test("two complete live runs verify both identities on fresh fixtures", async ({}, info) => {
  let previous;
  for (let i = 0; i < 2; i++) {
    const r = cli(info, "run", config());
    expect(r.code, r.text).toBe(0);
    expect(r.report.runId).not.toBe(previous);
    previous = r.report.runId;
    expect(r.report.cases.map(c => c.observation.api)).toEqual(["deny","allow"]);
    expect(r.report.cases.map(c => c.observation.apiTitle)).toEqual(["original","updated"]);
    for (const c of r.report.cases) expect(c.observation.cleanup).toBe("ok");
    for (const c of r.report.cases) expect(c.checks.map((c) => [c.layer, c.outcome])).toEqual(
      ["identity", "ui", "api", "uiState", "apiState"].map((layer) => [
        layer,
        "PASS",
      ]),
    );
    expect(r.report.cases[0].observation.cleanup).toBe("ok");
  }
});
test("live plan and run expose the missing API capability", async ({}, info) => {
  const project = config();
  project.identities.push("unbound");
  project.rules[0].subject = project.suite[0].subject = "unbound";
  const planned = cli(info, "plan", project);
  expect(planned.code).toBe(2);
  expect(JSON.parse(planned.stdout)[0].missing).toContain("api");
  const r = cli(info, "run", project);
  expect(r.code).toBe(2);
  expect(r.report.cases[0].checks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ layer: "api", outcome: "NOT_RUN" }),
    ]),
  );
});
test("unknown demo identity cannot execute dependent checks", async ({}, info) => {
  const p = read("examples/editor.json");
  p.identities.push("unknown");
  p.rules[1].subject = p.suite[0].subject = "unknown";
  const r = cli(info, "run", p);
  expect(r.code).toBe(2);
  expect(r.report.cases[0].checks.map((c) => c.outcome)).toEqual([
    "INCONCLUSIVE",
    "NOT_RUN",
    "NOT_RUN",
    "NOT_RUN",
  ]);
});
for (const [file, code, api, state] of [
  ["correct", 0, "PASS", "PASS"],
  ["unauthorized-update", 1, "FAIL", "FAIL"],
  ["denied-but-mutated", 1, "PASS", "FAIL"],
])
  test("replay " + file, async ({}, info) => {
    const r = cli(info, "replay", config(), read("examples/" + file + ".json"));
    expect(r.code).toBe(code);
    const checks = r.report.cases[0].checks;
    expect(checks.find((c) => c.layer === "api").outcome).toBe(api);
    expect(checks.find((c) => c.layer === "apiState").outcome).toBe(state);
    expect(r.report.complete).toBe(true);
  });
test("report-write failure preserves a replayed authorization finding", async ({}, info) => {
  const blocker = info.outputPath("regular-file");
  writeFileSync(blocker, "original");
  const r = spawnSync(process.execPath, ["dist/cli.js", "replay", "examples/project.json",
    "examples/unauthorized-update.json", blocker + "/report.json"], {encoding:"utf8",timeout:10000});
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("Report write failed. Demonstrated mismatch: true");
  expect(r.stdout).toContain("Outcome FAIL");
  expect(r.stdout).not.toContain("JSON evidence saved");
  expect(readFileSync(blocker, "utf8")).toBe("original");
});

test("cleanup failure preserves a known mismatch and incompleteness", async ({}, info) => {
  const obs = read("examples/denied-but-mutated.json");
  obs.observations[0].cleanup = "failed";
  const r = cli(info, "replay", config(), obs);
  expect(r.code).toBe(1);
  expect(r.report).toMatchObject({ failed: true, complete: false });
  expect(r.report.cases[0].observation.cleanup).toBe("failed");
});
test("mismatched API identity prevents evaluation", async ({}, info) => {
  const obs = evidence();
  obs.observations[0].apiSubject = "editor";
  const r = cli(info, "replay", config(), obs);
  expect(r.code).toBe(2);
  expect(r.report.cases[0].checks.map((c) => c.outcome)).toEqual([
    "INCONCLUSIVE",
    "NOT_RUN",
    "NOT_RUN",
    "NOT_RUN",
  ]);
});
for (const [name, change, message] of [
  ["empty suite", (p) => (p.suite = []), /suite/],
  [
    "conflict",
    (p) => p.rules.push({ ...p.rules[0], id: "conflict" }),
    /Conflicting rules/,
  ],
  [
    "unknown operation",
    (p) => p.operations.push("unknown"),
    /Unknown operation/,
  ],
  [
    "missing expectation",
    (p) => delete p.rules[0].expect.api,
    /Missing api expectation/,
  ],
  ["misspelled field", (p) => (p.environmnt = {}), /unrecognized_keys/],
])
  test("rejects " + name, async ({}, info) => {
    const p = config();
    change(p);
    const r = cli(info, "run", p);
    expect(r.code).toBe(2);
    expect(r.text).toMatch(message);
    expect(r.report).toBeUndefined();
  });
test("missing required capability prevents PASS even with matching evidence", () => {
  const result = evaluate(config().rules[0], ["api"], evidence().observations[0]);
  expect(result).toMatchObject({complete:false,failed:false});
  expect(result.checks.find(c => c.layer === "api")).toMatchObject({
    outcome:"NOT_RUN",reason:"Missing capability",
  });
});
test("a missing observation does not erase a UI mismatch", () => {
  const obs = evidence().observations[0];
  obs.ui = "enabled";
  delete obs.apiTitle;
  const r = evaluate(config().rules[0], [], obs);
  expect(r).toMatchObject({ failed: true, complete: false });
  expect(r.checks.find((c) => c.layer === "ui").category).toBe("UI mismatch");
});
