import { caseOutcome } from "./evaluation.js";
import type { Rule } from "./core.js";
import type { Observation, evaluate } from "./evaluation.js";

/** One scenario as stored in `cases[]` of the JSON report. */
export type Case = ReturnType<typeof evaluate> & {
  caseId?: string;
  mode?: string;
  fixture?: string;
  rule: Rule;
  expectedSubject?: string;
  presentation?: { description: string; target: string; control: string };
  observation?: Observation;
  missing: string[];
  /** Present on HTTP API checks (project version 4). */
  api?: { account: string; method: string; path: string; object: string; mutation?: boolean };
  apiDefinitionHash?: string;
};

/** The JSON report as written by `run` and `replay`. */
export interface Report {
  cases: Case[];
  runId: string;
  mode: string;
  schemaVersion?: number;
  projectSchemaVersion?: number;
  environment?: { id: string; target: string };
  rulesHash?: string;
  adapterVersion?: string;
  startedAt?: string;
  complete: boolean;
  failed: boolean;
  error?: string;
  durationMs?: number;
}

/** One row of `Case.checks`. UI observation rows carry extra fields such as `group`. */
export type CheckRow = Case["checks"][number];

/** What a check examines: the interface, the server response or the resulting data. */
export type Kind = "ui" | "api" | "state";
export const kinds: readonly Kind[] = ["ui", "api", "state"];

/** Same vocabulary as the CLI: a demonstrated mismatch wins over incomplete coverage. */
export type Status = "PASS" | "FAIL" | "INCOMPLETE";

export interface NormalizedCase {
  caseId: string;
  /** The account (profile) that is being tested. */
  account: string;
  /** Short human title: target and control, or the operation name. */
  title: string;
  /** Prepared object or context the scenario ran against (UI observation only). */
  fixture?: string;
  /** Same key for the same control on the same object and context, whatever the account. */
  scenarioKey: string;
  status: Status;
  complete: boolean;
  /** Check kinds the scenario was configured to verify. */
  required: Kind[];
  /** Check kinds that actually produced a PASS or FAIL. */
  evidenced: Kind[];
  /** True when nothing beyond the UI is verified, so the server was not tested. */
  uiOnly: boolean;
  /** Demonstrated differences between expectation and observation. */
  mismatches: CheckRow[];
  /** Checks that could not be evaluated because of the environment or preparation. */
  setupIssues: CheckRow[];
  /** Checks that never ran because an earlier prerequisite did not pass. */
  blocked: CheckRow[];
}

type RowClass = "pass" | "mismatch" | "setup" | "blocked" | "not-applicable";

/** Maps a check layer name from any report version to what it verifies. */
export function kindOf(layer: string): Kind | undefined {
  if (layer === "ui" || layer.startsWith("ui.")) return "ui";
  if (layer === "api") return "api";
  if (layer === "state" || layer === "uiState" || layer === "apiState") return "state";
  return undefined;
}

function isPrerequisite(row: CheckRow) {
  return row.layer === "identity" || ("group" in row && row.group === "prerequisite");
}

/**
 * Separates a demonstrated permission mismatch from a preparation problem.
 * Only a FAIL outside the prerequisites counts as a mismatch. INCONCLUSIVE and
 * NOT_RUN never count as a pass or as a mismatch.
 */
function classify(row: CheckRow): RowClass {
  switch (row.outcome) {
    case "PASS": return "pass";
    case "NOT_APPLICABLE": return "not-applicable";
    case "NOT_RUN": return "blocked";
    case "FAIL": return isPrerequisite(row) ? "setup" : "mismatch";
    default: return "setup";
  }
}

export function normalizeCase(c: Case): NormalizedCase {
  const rows = c.checks as CheckRow[];
  const required = kinds.filter(kind => c.rule.required.includes(kind));
  const evidenced = kinds.filter(kind => rows.some(row =>
    kindOf(row.layer) === kind && !isPrerequisite(row) && ["PASS", "FAIL"].includes(row.outcome)));
  const title = [c.presentation?.target, c.presentation?.control ?? c.rule.operation].filter(Boolean).join(" · ");
  return {
    caseId: c.caseId ?? c.rule.subject + "/" + c.rule.operation,
    account: c.rule.subject,
    title,
    fixture: c.fixture,
    scenarioKey: title + "|" + (c.fixture ?? ""),
    status: caseOutcome(c),
    complete: c.complete,
    required,
    evidenced,
    // UI observation cases always have required = ["ui"]; execution cases are UI-only
    // when they do not require an API or state check.
    uiOnly: !c.rule.required.includes("api") && !c.rule.required.includes("state"),
    mismatches: rows.filter(row => classify(row) === "mismatch"),
    setupIssues: rows.filter(row => classify(row) === "setup"),
    blocked: rows.filter(row => classify(row) === "blocked"),
  };
}

export function normalizeReport(report: Report) {
  return report.cases.map(normalizeCase);
}
