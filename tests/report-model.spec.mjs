import { test, expect } from "@playwright/test";
import { normalizeCase, normalizeReport, kindOf } from "../dist/report-model.js";

const rule = (required, extra = {}) => ({
  id: "r", subject: "alice", operation: "documents.read", required, expect: {}, ...extra,
});
const row = (layer, outcome, extra = {}) => ({ layer, outcome, reason: "x", ...extra });

test("layer names map to what they verify", () => {
  expect(["ui", "ui.2", "api", "state", "uiState", "apiState"].map(kindOf))
    .toEqual(["ui", "ui", "api", "state", "state", "state"]);
  expect(["identity", "ready", "context", "step.a.ui.1"].map(kindOf))
    .toEqual([undefined, undefined, undefined, undefined]);
});

test("a passing UI observation is UI-only and does not claim server evidence", () => {
  const c = normalizeCase({
    caseId: "viewer-draft", mode: "observe", rule: rule(["ui"]), complete: true, failed: false, missing: [],
    presentation: { description: "d", target: "Draft", control: "Archive" },
    checks: [
      row("identity", "PASS", { group: "prerequisite" }),
      row("ui.1", "PASS", { group: "permission" }),
      row("api", "NOT_APPLICABLE", { group: "scope" }),
      row("state", "NOT_APPLICABLE", { group: "scope" }),
    ],
  });
  expect(c).toMatchObject({ status: "PASS", uiOnly: true, required: ["ui"], evidenced: ["ui"],
    account: "alice", title: "Draft · Archive", mismatches: [], setupIssues: [], blocked: [] });
});

test("a demonstrated mismatch is separated from a setup problem", () => {
  const c = normalizeCase({
    caseId: "alice/documents.read", mode: "execute", rule: rule(["ui", "api"]), complete: false, failed: true, missing: [],
    checks: [
      row("identity", "PASS"),
      row("ui", "PASS"),
      row("api", "FAIL", { category: "server authorization" }),
      row("state", "INCONCLUSIVE", { category: "environment problem" }),
    ],
  });
  expect(c.status).toBe("FAIL");
  expect(c.uiOnly).toBe(false);
  expect(c.mismatches.map(r => r.layer)).toEqual(["api"]);
  expect(c.setupIssues.map(r => r.layer)).toEqual(["state"]);
  expect(c.evidenced).toEqual(["ui", "api"]);
});

test("a failed prerequisite blocks the permission check and is not a mismatch", () => {
  const c = normalizeCase({
    caseId: "bob/other", mode: "observe", rule: rule(["ui"]), complete: false, failed: false, missing: [],
    checks: [
      row("identity", "INCONCLUSIVE", { group: "prerequisite" }),
      row("ui.1", "NOT_RUN", { group: "permission" }),
    ],
  });
  expect(c.status).toBe("INCOMPLETE");
  expect(c.mismatches).toEqual([]);
  expect(c.setupIssues.map(r => r.layer)).toEqual(["identity"]);
  expect(c.blocked.map(r => r.layer)).toEqual(["ui.1"]);
  expect(c.evidenced).toEqual([]);
});

test("caseId falls back to subject/operation for old reports", () => {
  const [c] = normalizeReport({ runId: "x", mode: "run", complete: true, failed: false,
    cases: [{ rule: rule(["ui"]), complete: true, failed: false, missing: [], checks: [row("ui", "PASS")] }] });
  expect(c.caseId).toBe("alice/documents.read");
  expect(c.title).toBe("documents.read");
});
