import { test, expect } from "@playwright/test";
import { renderHTML } from "../dist/html.js";

const row = (layer, outcome, extra = {}) => ({ layer, outcome, reason: "x", ...extra });
const observeCase = (caseId, subject, outcome, extra = {}) => ({
  caseId, mode: "observe", missing: [], fixture: "f",
  rule: { id: caseId, subject, operation: "op", required: ["ui"], expect: {} },
  presentation: { description: "d", target: "Doc", control: "Archive" },
  complete: outcome !== "INCONCLUSIVE", failed: outcome === "FAIL",
  checks: [row("identity", "PASS", { group: "prerequisite" }),
    row("ui.1", outcome === "INCONCLUSIVE" ? "NOT_RUN" : outcome, { group: "permission" })],
  ...extra,
});
const report = cases => ({
  runId: "run-1", mode: "run", durationMs: 1000,
  complete: cases.every(c => c.complete), failed: cases.some(c => c.failed), cases,
});
const executeCase = (caseId, subject, failed) => ({
  caseId, mode: "execute", missing: [], complete: true, failed,
  rule: { id: caseId, subject, operation: "documents.read", required: ["ui", "api"], expect: { ui: "enabled", api: "allow" } },
  checks: [row("identity", "PASS"), row("ui", "PASS"), row("api", failed ? "FAIL" : "PASS")],
});

test("overview groups scenarios and links to their details", () => {
  const html = renderHTML(report([
    observeCase("a", "alice", "PASS"), observeCase("b", "bob", "FAIL"), observeCase("c", "carol", "INCONCLUSIVE"),
  ]));
  expect(html).toContain('<div class="card pass"><h2>Passed <span class="count">1</span>');
  expect(html).toContain('<div class="card fail"><h2>Demonstrated mismatches <span class="count">1</span>');
  expect(html).toContain('<div class="card incomplete"><h2>Incomplete <span class="count">1</span>');
  for (const i of [0, 1, 2]) {
    expect(html).toContain(`href="#case-${i}"`);
    expect(html).toContain(`<section id="case-${i}">`);
  }
  expect(html).toContain("1 check not run");
});

test("a UI-only pass is marked as not verifying the server", () => {
  const html = renderHTML(report([observeCase("a", "alice", "PASS")]));
  expect(html).toContain("1 of the passed scenarios verify only the UI.");
  expect(html).toContain("UI only &mdash; server enforcement not verified");
  expect(html).toContain("UI checked");
  expect(html).not.toContain("API checked");
});

test("a scenario with an API check shows API evidence and no UI-only warning", () => {
  const html = renderHTML(report([executeCase("alice/documents.read", "alice", false)]));
  expect(html).toContain("UI checked");
  expect(html).toContain("API checked");
  expect(html).not.toContain("verify only the UI");
  expect(html).not.toContain("server enforcement not verified");
});

test("a mismatch with incomplete coverage stays a mismatch", () => {
  const c = observeCase("b", "bob", "FAIL", { complete: false });
  const html = renderHTML(report([c]));
  expect(html).toContain('<div class="card fail"><h2>Demonstrated mismatches <span class="count">1</span>');
  expect(html).toContain("(coverage incomplete)");
});

test("unconfigured API checks are shown as not checked", () => {
  const c = executeCase("alice/documents.read", "alice", false);
  c.checks = [row("identity", "INCONCLUSIVE"), row("ui", "NOT_RUN"), row("api", "NOT_RUN")];
  c.complete = false;
  const html = renderHTML(report([c]));
  expect(html).toContain("UI not checked");
  expect(html).toContain("API not checked");
});

test("text from the tested application is escaped in the overview and badges", () => {
  const c = observeCase("x", "<img src=x onerror=alert(1)>", "PASS", {
    presentation: { description: "d", target: "<script>alert(1)</script>", control: "\"><b>" },
  });
  const html = renderHTML(report([c]));
  expect(html).not.toContain("<script");
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
});

test("the report needs no script, network or external resource", () => {
  const html = renderHTML(report([observeCase("a", "alice", "PASS")]));
  expect(html).toContain("default-src 'none'");
  expect(html).not.toMatch(/<script|src=|<link|https?:\/\//i);
});
