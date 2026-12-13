import { createHash } from "node:crypto";
import { normalizeCase, type Case, type Report, type Status } from "./report-model.js";

export type Change =
  | "new-mismatch"        // not a demonstrated mismatch before, one now
  | "persisting-mismatch" // demonstrated mismatch in both runs
  | "newly-blocked"       // verified or failed before, not verified now
  | "test-changed"        // the scenario itself changed, so the results are not comparable
  | "removed"             // present before, missing now
  | "added"               // missing before, present now
  | "fixed"               // mismatch before, verified PASS now, same test
  | "now-verified"        // was not verified before, PASS now, same test
  | "still-incomplete"
  | "unchanged";

/** Display order: the changes that need attention come first. */
export const changeOrder: readonly Change[] = ["new-mismatch", "persisting-mismatch", "newly-blocked", "test-changed",
  "removed", "added", "fixed", "now-verified", "still-incomplete", "unchanged"];

export interface ChangeEntry {
  caseId: string;
  account: string;
  title: string;
  change: Change;
  before?: Status;
  after?: Status;
  /** Only for "newly-blocked": the earlier run had a mismatch that this run could not verify. It is not fixed. */
  lostMismatch?: boolean;
}

export interface Comparison {
  entries: ChangeEntry[];
  summary: Record<Change, number>;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, canonical(v)]));
  return value;
}

/**
 * Hash of what the scenario tests: account, operation, expectations, required checks,
 * object and context, and the UI assertions and prerequisites. It ignores results and the rule id,
 * so a changed expectation is detected while a renamed rule is not.
 */
export function testFingerprint(c: Case) {
  const extra = c as unknown as Record<string, unknown>;
  const { id: _ignored, ...rule } = c.rule;
  const definition = {
    rule, expectedSubject: c.expectedSubject, fixture: c.fixture, presentation: c.presentation,
    screen: extra.screen, assertions: extra.assertions, prerequisites: extra.prerequisites, steps: extra.steps,
  };
  return createHash("sha256").update(JSON.stringify(canonical(definition))).digest("hex");
}

/** Change of a scenario whose test definition is identical in both runs. */
function transition(before: Status, after: Status): Change {
  if (after === "FAIL") return before === "FAIL" ? "persisting-mismatch" : "new-mismatch";
  if (after === "PASS") return before === "FAIL" ? "fixed" : before === "INCOMPLETE" ? "now-verified" : "unchanged";
  return before === "INCOMPLETE" ? "still-incomplete" : "newly-blocked";
}

export function compareReports(before: Report, after: Report): Comparison {
  const index = (report: Report) => new Map(report.cases.map(c => [normalizeCase(c).caseId, c] as const));
  const old = index(before), now = index(after);
  const entries = [...new Set([...old.keys(), ...now.keys()])].map((caseId): ChangeEntry => {
    const b = old.get(caseId), a = now.get(caseId);
    const nb = b && normalizeCase(b), na = a && normalizeCase(a);
    const shown = (na ?? nb)!;
    const base = { caseId, account: shown.account, title: shown.title, before: nb?.status, after: na?.status };
    if (!b || !a) return { ...base, change: !b ? "added" : "removed" };
    if (testFingerprint(b) !== testFingerprint(a)) return { ...base, change: "test-changed" };
    const change = transition(nb!.status, na!.status);
    return { ...base, change, ...(change === "newly-blocked" && nb!.status === "FAIL" && { lostMismatch: true }) };
  }).sort((x, y) => changeOrder.indexOf(x.change) - changeOrder.indexOf(y.change) || x.caseId.localeCompare(y.caseId));
  const summary = Object.fromEntries(changeOrder.map(c => [c, 0])) as Record<Change, number>;
  for (const e of entries) summary[e.change]++;
  return { entries, summary };
}
