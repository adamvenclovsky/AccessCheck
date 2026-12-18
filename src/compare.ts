import { createHash } from "node:crypto";
import { z } from "zod";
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
    rule, expectedSubject: c.expectedSubject, fixture: c.fixture,
    presentation: c.apiDefinitionHash ? undefined : c.presentation,
    screen: extra.screen, assertions: extra.assertions, prerequisites: extra.prerequisites, steps: extra.steps,
    apiDefinitionHash: c.apiDefinitionHash,
  };
  return createHash("sha256").update(JSON.stringify(canonical(definition))).digest("hex");
}

function lacksApiDefinition(report: Report, c: Case): boolean {
  return (report.projectSchemaVersion === 4 || c.mode === "api" || c.api !== undefined) &&
    !(typeof c.apiDefinitionHash === "string" && /^[a-f0-9]{64}$/u.test(c.apiDefinitionHash));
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
    if (lacksApiDefinition(before, b) || lacksApiDefinition(after, a) || testFingerprint(b) !== testFingerprint(a))
      return { ...base, change: "test-changed" };
    const change = transition(nb!.status, na!.status);
    return { ...base, change, ...(change === "newly-blocked" && nb!.status === "FAIL" && { lostMismatch: true }) };
  }).sort((x, y) => changeOrder.indexOf(x.change) - changeOrder.indexOf(y.change) || x.caseId.localeCompare(y.caseId));
  const summary = Object.fromEntries(changeOrder.map(c => [c, 0])) as Record<Change, number>;
  for (const e of entries) summary[e.change]++;
  return { entries, summary };
}

const checkSchema = z.looseObject({
  layer: z.string(),
  outcome: z.enum(["PASS", "FAIL", "INCONCLUSIVE", "NOT_RUN", "NOT_APPLICABLE"]),
  reason: z.string(),
});
const caseSchema = z.looseObject({
  rule: z.looseObject({
    subject: z.string(), operation: z.string(), required: z.array(z.string()), expect: z.record(z.string(), z.unknown()),
  }),
  checks: z.array(checkSchema),
  complete: z.boolean(),
  failed: z.boolean(),
  missing: z.array(z.string()).default([]),
});
const reportSchema = z.looseObject({
  schemaVersion: z.number().int(),
  runId: z.string(),
  mode: z.string(),
  complete: z.boolean(),
  failed: z.boolean(),
  environment: z.looseObject({ id: z.string(), target: z.string() }).optional(),
  cases: z.array(caseSchema),
});

/** Parses and validates a saved JSON report. Throws an Error that names the file and the first problems. */
export function parseReport(text: string, label: string): Report {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw Error(`${label} is not valid JSON.`); }
  const result = reportSchema.safeParse(data);
  if (!result.success) {
    const problems = result.error.issues.slice(0, 3).map(i => (i.path.join(".") || "report") + ": " + i.message).join("; ");
    throw Error(`${label} is not an AccessCheck report (${problems}).`);
  }
  return result.data as unknown as Report;
}

export interface Compatibility {
  /** The reports cannot be compared at all. */
  errors: string[];
  /** The reports can be compared, but the result needs care. */
  warnings: string[];
}

export const supportedSchemaVersion = 1;

export function compatibility(before: Report, after: Report): Compatibility {
  const errors: string[] = [], warnings: string[] = [];
  for (const [name, report] of [["earlier", before], ["later", after]] as const)
    if (report.schemaVersion !== supportedSchemaVersion)
      errors.push(`The ${name} report uses schema version ${report.schemaVersion}, but only version ${supportedSchemaVersion} is supported.`);
  if (errors.length) return { errors, warnings };
  const differs = (what: string, a: unknown, b: unknown) => {
    if ((a ?? "unknown") !== (b ?? "unknown")) warnings.push(`${what} differs: ${a ?? "unknown"} and ${b ?? "unknown"}.`);
  };
  differs("Environment", before.environment?.id, after.environment?.id);
  differs("Target", before.environment?.target, after.environment?.target);
  differs("Project schema version", before.projectSchemaVersion, after.projectSchemaVersion);
  differs("Adapter version", before.adapterVersion, after.adapterVersion);
  differs("Run mode", before.mode, after.mode);
  if (before.rulesHash !== after.rulesHash)
    warnings.push("The configuration file differs. Scenarios whose definition changed are reported as test changes.");
  if (before.mode === "replay" || after.mode === "replay")
    warnings.push("At least one report is a replay of saved evidence, not a live run.");
  for (const [name, report] of [["earlier", before], ["later", after]] as const) {
    if (report.error) warnings.push(`The ${name} run ended with an error, so its coverage may be incomplete.`);
    if (report.cases.some(c => lacksApiDefinition(report, c)))
      warnings.push(`The ${name} report lacks API test definitions for some scenarios. Matched scenarios without a definition are reported as test changes.`);
    const ids = report.cases.map(c => normalizeCase(c).caseId);
    if (new Set(ids).size !== ids.length) warnings.push(`The ${name} report repeats a scenario id. Only the last occurrence is compared.`);
  }
  const known = new Set(before.cases.map(c => normalizeCase(c).caseId));
  if (before.cases.length && after.cases.length && !after.cases.some(c => known.has(normalizeCase(c).caseId)))
    warnings.push("The reports have no scenario in common.");
  return { errors, warnings };
}

export interface RunInfo {
  runId: string;
  mode: string;
  startedAt?: string;
  environment?: { id: string; target: string };
  rulesHash?: string;
  adapterVersion?: string;
}

/** The saved JSON result of `compare`. It holds scenario ids, titles and statuses only. */
export interface ComparisonReport extends Comparison {
  schemaVersion: 1;
  kind: "comparison";
  before: RunInfo;
  after: RunInfo;
  warnings: string[];
}

const runInfo = (r: Report): RunInfo => ({
  runId: r.runId, mode: r.mode, startedAt: r.startedAt, environment: r.environment,
  rulesHash: r.rulesHash, adapterVersion: r.adapterVersion,
});

/** Changes after which the run is worse than the earlier one. */
export const regressions: readonly Change[] = ["new-mismatch", "newly-blocked"];
export const regressionCount = (c: Comparison) => regressions.reduce((sum, change) => sum + c.summary[change], 0);

export function buildComparison(before: Report, after: Report): ComparisonReport {
  const compat = compatibility(before, after);
  if (compat.errors.length) throw Error(compat.errors.join(" "));
  return { schemaVersion: 1, kind: "comparison", before: runInfo(before), after: runInfo(after),
    warnings: compat.warnings, ...compareReports(before, after) };
}
