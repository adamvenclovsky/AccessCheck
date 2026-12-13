import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { renderHTML } from "../dist/html.js";

const read = path => JSON.parse(readFileSync(path, "utf8"));

/** Runs the real CLI offline on supplied evidence and returns exit code, JSON report and HTML report. */
function replay(info, evidence) {
  const evidencePath = info.outputPath("evidence.json");
  const json = info.outputPath("report.json");
  const html = info.outputPath("report.html");
  writeFileSync(evidencePath, JSON.stringify(evidence));
  const r = spawnSync(process.execPath, ["dist/cli.js", "replay", "examples/project.json", evidencePath, json, "--html", html],
    { encoding: "utf8", timeout: 25000 });
  if (r.error) throw r.error;
  return { code: r.status, report: read(json), html: readFileSync(html, "utf8"), text: r.stdout + r.stderr };
}
const card = (html, kind) => html.slice(html.indexOf(`<article class="problem ${kind}">`), html.indexOf("</article>"));

test("a correct replay has no problems and shows full evidence in the matrix", async ({}, info) => {
  const r = replay(info, read("examples/correct.json"));
  expect(r.code, r.text).toBe(0);
  expect(r.html).toContain('<div class="card pass"><h2>Passed <span class="count">2</span>');
  expect(r.html).not.toContain("<h2>Problems</h2>");
  expect(r.html).not.toContain("UI only");
  expect(r.html).toContain("UI + API + State");
});

test("an unauthorized update is reported as a permission mismatch", async ({}, info) => {
  const r = replay(info, read("examples/unauthorized-update.json"));
  expect(r.code, r.text).toBe(1);
  expect(r.html).toContain('<div class="card fail"><h2>Demonstrated mismatches <span class="count">1</span>');
  const problem = card(r.html, "fail");
  expect(problem).toContain("Permission mismatch");
  expect(problem).toMatch(/<td>api<\/td><td>deny<\/td><td>allow<\/td>/);
  expect(problem).toContain("server authorization");
});

test("a response that denies but still changes data names only the state check", async ({}, info) => {
  const r = replay(info, read("examples/denied-but-mutated.json"));
  expect(r.code, r.text).toBe(1);
  const problem = card(r.html, "fail");
  expect(problem).toContain("response/state inconsistency");
  expect(problem).toContain("<td>apiState</td>");
  expect(problem).not.toContain("<td>api</td>");
});

test("a wrong API identity is a setup problem that blocks the dependent checks", async ({}, info) => {
  const evidence = read("examples/correct.json");
  evidence.observations[0].apiSubject = "editor";
  const r = replay(info, evidence);
  expect(r.code, r.text).toBe(2);
  const problem = card(r.html, "incomplete");
  expect(problem).toContain("Setup problem");
  expect(problem).not.toContain("Permission mismatch");
  for (const layer of ["ui", "api", "state"]) expect(problem).toContain(`<code>${layer}</code>`);
});

test("a report from an older UI run without optional fields still renders", () => {
  const html = renderHTML({
    runId: "old", mode: "run", complete: true, failed: false,
    cases: [{ mode: "observe", missing: [], complete: true, failed: false,
      rule: { id: "r", subject: "reader", operation: "records.read", required: ["ui"], expect: {} },
      checks: [{ layer: "ui.1", group: "permission", outcome: "PASS", reason: "ok", expected: "x visible", observed: "visible" }] }],
  });
  expect(html).toContain('<div class="card pass"><h2>Passed <span class="count">1</span>');
  expect(html).toContain("reader");
});

test("hostile text from the tested application is inert everywhere in the report", () => {
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>"\'';
  const html = renderHTML({
    runId: evil, mode: evil, complete: false, failed: true, error: evil,
    cases: [{ caseId: evil, mode: "observe", fixture: evil, missing: [evil], complete: false, failed: true,
      expectedSubject: evil,
      rule: { id: evil, subject: evil, operation: evil, required: ["ui"], expect: {} },
      presentation: { description: evil, target: evil, control: evil },
      observation: { browserSubject: evil, apiSubject: null, cleanup: "failed", diagnostics: [evil] },
      checks: [
        { layer: evil, group: "permission", outcome: "FAIL", reason: evil, category: evil, expected: evil, observed: evil },
        { layer: evil, group: "prerequisite", outcome: "INCONCLUSIVE", reason: evil,
          diagnostic: { code: evil, detail: evil, profile: evil, element: evil } },
        { layer: evil, group: "permission", outcome: "NOT_RUN", reason: evil },
      ] }],
  });
  expect(html).not.toMatch(/<(img|script|svg|iframe|a href="javascript)/i);
  expect(html).not.toMatch(/<[^>]*\son\w+=/i); // no event handler attribute inside any tag
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
});
