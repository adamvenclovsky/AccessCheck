import { test, expect } from "@playwright/test";
import { compareReports, testFingerprint } from "../dist/compare.js";

const checks = { PASS: ["PASS"], FAIL: ["FAIL"], INCOMPLETE: ["NOT_RUN"] };
const mk = (caseId, status, { subject = "alice", expect: exp = { ui: "enabled" }, id = caseId, extra = {} } = {}) => ({
  caseId, mode: "observe", missing: [], expectedSubject: subject,
  rule: { id, subject, operation: "records.archive", required: ["ui"], expect: exp },
  complete: status !== "INCOMPLETE", failed: status === "FAIL",
  checks: checks[status].map(outcome => ({ layer: "ui.1", outcome, reason: "x", group: "permission" })),
  ...extra,
});
const report = (...cases) => ({ runId: "r", mode: "run", complete: true, failed: false, cases });
const changeOf = (before, after, caseId = "c") =>
  compareReports(report(...before), report(...after)).entries.find(e => e.caseId === caseId);

test("same test, every status transition", () => {
  for (const [before, after, expected] of [
    ["PASS", "FAIL", "new-mismatch"], ["INCOMPLETE", "FAIL", "new-mismatch"],
    ["FAIL", "FAIL", "persisting-mismatch"],
    ["FAIL", "PASS", "fixed"], ["INCOMPLETE", "PASS", "now-verified"], ["PASS", "PASS", "unchanged"],
    ["PASS", "INCOMPLETE", "newly-blocked"], ["FAIL", "INCOMPLETE", "newly-blocked"],
    ["INCOMPLETE", "INCOMPLETE", "still-incomplete"],
  ]) expect(changeOf([mk("c", before)], [mk("c", after)]).change, before + " -> " + after).toBe(expected);
});

test("a mismatch that was not verified this time is not reported as fixed", () => {
  const e = changeOf([mk("c", "FAIL")], [mk("c", "INCOMPLETE")]);
  expect(e).toMatchObject({ change: "newly-blocked", before: "FAIL", after: "INCOMPLETE", lostMismatch: true });
  expect(changeOf([mk("c", "PASS")], [mk("c", "INCOMPLETE")]).lostMismatch).toBeUndefined();
});

test("a removed scenario is never a fixed one, and an added failing scenario is only added", () => {
  expect(changeOf([mk("c", "FAIL")], [], "c")).toMatchObject({ change: "removed", before: "FAIL", after: undefined });
  expect(changeOf([], [mk("c", "FAIL")], "c")).toMatchObject({ change: "added", before: undefined, after: "FAIL" });
});

test("a changed expectation is a test change, not a fix and not a new mismatch", () => {
  const before = mk("c", "FAIL", { expect: { ui: "disabled" } });
  const after = mk("c", "PASS", { expect: { ui: "enabled" } });
  expect(changeOf([before], [after])).toMatchObject({ change: "test-changed", before: "FAIL", after: "PASS" });
  expect(changeOf([mk("c", "PASS")], [mk("c", "FAIL", { expect: { ui: "disabled" } })]).change).toBe("test-changed");
});

test("a changed object or assertion is a test change, a renamed rule is not", () => {
  const withAssertions = assertions => mk("c", "PASS", { extra: { fixture: "doc-a", assertions } });
  expect(changeOf([withAssertions([{ element: "x", check: "visible" }])], [withAssertions([{ element: "x", check: "hidden" }])]).change)
    .toBe("test-changed");
  expect(changeOf([mk("c", "PASS", { extra: { fixture: "doc-a" } })], [mk("c", "PASS", { extra: { fixture: "doc-b" } })]).change)
    .toBe("test-changed");
  expect(changeOf([mk("c", "PASS", { id: "old-name" })], [mk("c", "PASS", { id: "new-name" })]).change).toBe("unchanged");
  expect(testFingerprint(mk("c", "PASS", { extra: { assertions: [{ a: 1, b: 2 }] } })))
    .toBe(testFingerprint(mk("c", "FAIL", { extra: { assertions: [{ b: 2, a: 1 }] } })));
});

test("the same account on different objects is compared separately", () => {
  const c = compareReports(
    report(mk("alice-doc-a", "FAIL"), mk("alice-doc-b", "PASS")),
    report(mk("alice-doc-a", "PASS"), mk("alice-doc-b", "FAIL")));
  expect(c.entries.map(e => [e.caseId, e.change])).toEqual([["alice-doc-b", "new-mismatch"], ["alice-doc-a", "fixed"]]);
});

test("summary counts every change and entries put problems first", () => {
  const c = compareReports(
    report(mk("a", "PASS"), mk("b", "FAIL"), mk("c", "PASS"), mk("d", "FAIL")),
    report(mk("a", "FAIL"), mk("b", "PASS"), mk("c", "PASS"), mk("e", "PASS")));
  expect(c.summary).toMatchObject({ "new-mismatch": 1, fixed: 1, unchanged: 1, removed: 1, added: 1, "persisting-mismatch": 0 });
  expect(c.entries.map(e => e.change)).toEqual(["new-mismatch", "removed", "added", "fixed", "unchanged"]);
});
