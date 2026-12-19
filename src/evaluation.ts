import { z } from "zod";
import type { UIResult } from "./ui-observation.js";
import type { ApiEvidence } from "./api/evidence.js";
import type { ApiCheckRow } from "./api/evaluate.js";
import { check, id, stateFields, type Rule, type Check } from "./core.js";

const problems = z.enum(["Could not open browser session","Browser identity endpoint unavailable","API identity endpoint unavailable",
  "Browser session redirected","Browser session rejected","API credential rejected",
  "Browser identity unavailable","API identity unavailable","Browser subject mismatch","API subject mismatch",
  "Observer credential rejected","Observer read failed","Fixture management failed","API credential missing",
  "Observer credential missing","Fixture credential missing"]);
export class ExecutionProblem extends Error {
  constructor(readonly diagnostic: z.infer<typeof problems>) { super(diagnostic); }
}
export const observation = z.strictObject({
  caseId: z.string(),
  browserSubject: id.nullable(),
  apiSubject: id.nullable(),
  ui: z.enum(["enabled", "disabled"]).optional(),
  api: z.enum(["allow", "deny"]).optional(),
  uiTitle: z.enum(["original", "updated", "other"]).optional(),
  apiTitle: z.enum(["original", "updated", "other"]).optional(),
  uiInitial: stateFields.optional(),
  apiInitial: stateFields.optional(),
  uiState: stateFields.optional(),
  apiState: stateFields.optional(),
  diagnostics: z.array(z.union([problems,z.enum(["UI execution or observation interrupted",
    "API execution or observation interrupted", "Case setup or execution interrupted"])])).optional(),
  cleanup: z.enum(["ok", "failed", "unnecessary"]),
});
export type Observation = z.infer<typeof observation> & { uiChecks?: UIResult[]; interruptions?:{at:string;profile:string;code:string;restarted:boolean}[];
  apiEvidence?: ApiEvidence; apiMutation?: ApiCheckRow[] };
export type Outcome =
  "PASS" | "FAIL" | "INCONCLUSIVE" | "NOT_RUN" | "NOT_APPLICABLE";
type Result = {
  layer: string;
  outcome: Outcome;
  reason: string;
  category?: string;
};
export function caseOutcome(result:{complete:boolean;failed:boolean}) {
  return result.failed ? "FAIL" : result.complete ? "PASS" : "INCOMPLETE";
}

export function summarizeCases(cases:readonly {complete:boolean;failed:boolean;rule:{subject:string}}[]) {
  return {
    planned:cases.length,
    passed:cases.filter(c => caseOutcome(c) === "PASS").length,
    failed:cases.filter(c => caseOutcome(c) === "FAIL").length,
    incomplete:cases.filter(c => caseOutcome(c) === "INCOMPLETE").length,
    incompleteCoverage:cases.filter(c => !c.complete).length,
    accounts:new Set(cases.map(c => c.rule.subject)).size,
  };
}

export function summarizeChecks(checks: {outcome:Outcome}[], evidenceComplete = true) {
  return {
    complete:evidenceComplete && checks.every(c => ["PASS","FAIL","NOT_APPLICABLE"].includes(c.outcome)),
    failed:checks.some(c => c.outcome === "FAIL"),
  };
}
export function evaluate(rule: Rule, missing: Check[], obs?: Observation, expectedSubject = rule.subject) {
  const checks: Result[] = [];
  let stateCoverageComplete = true;
  const verified =
    !!obs &&
    obs.browserSubject === expectedSubject &&
    obs.apiSubject === expectedSubject;
  checks.push({
    layer: "identity",
    outcome: verified ? "PASS" : "INCONCLUSIVE",
    reason: verified
      ? "Both subjects matched"
      : "Missing or mismatched client identity",
    ...(!verified && { category: "environment problem" }),
  });
  for (const layer of check.options) {
    if (!rule.required.includes(layer)) {
      checks.push({
        layer,
        outcome: "NOT_APPLICABLE",
        reason: "Outside selected checks",
      });
    } else if (!verified || missing.includes(layer)) {
      checks.push({
        layer,
        outcome: "NOT_RUN",
        reason: verified
          ? "Missing capability"
          : "Identity prerequisite failed",
      });
    } else {
      const assess = (
        name: string,
        actual: string | undefined,
        expected: string | undefined,
        category: string,
      ) => {
        if (actual === undefined)
          checks.push({
            layer: name,
            outcome: "INCONCLUSIVE",
            reason: "Observation unavailable",
            category: "environment problem",
          });
        else if (actual === expected)
          checks.push({
            layer: name,
            outcome: "PASS",
            reason: "Observed " + actual,
          });
        else
          checks.push({
            layer: name,
            outcome: "FAIL",
            reason: "Expected " + expected + ", observed " + actual,
            category,
          });
      };
      if (layer === "state") {
        const skipState = (channel: "ui" | "api") => {
          if (!missing.includes(channel)) return false;
          checks.push({layer:channel + "State", outcome:"NOT_RUN", reason:"Missing " + channel + " capability"});
          return true;
        };
        if (typeof rule.expect.state === "object") {
          const expected = rule.expect.state.equals;
          for (const name of ["uiState", "apiState"] as const) {
            if (skipState(name === "uiState" ? "ui" : "api")) continue;
            const fields = obs[name];
            const entries = Object.entries(expected);
            const mismatch = entries.some(([k,v]) => fields && Object.hasOwn(fields,k) && fields[k] !== v);
            const available = entries.every(([k]) => fields && Object.hasOwn(fields,k));
            if (!available) stateCoverageComplete = false;
            const outcome = mismatch ? "FAIL" : available ? "PASS" : "INCONCLUSIVE";
            checks.push({layer:name, outcome, reason: mismatch && !available ? "Observed fields differ and some fields are unavailable" : mismatch ? "Observed fields differ" :
              available ? "Expected fields matched" : "Required state fields unavailable",
              ...(outcome !== "PASS" && {category: outcome === "INCONCLUSIVE" ? "environment problem" :
                name === "apiState" && obs.api === "deny" ? "response/state inconsistency" : "functional regression"})});
          }
          continue;
        }
        const expected =
          rule.expect.state === "title_updated" ? "updated" : "original";
        if (!skipState("ui")) assess("uiState", obs.uiTitle, expected, "functional regression");
        if (!skipState("api")) assess(
          "apiState",
          obs.apiTitle,
          expected,
          obs.api === "deny"
            ? "response/state inconsistency"
            : "functional regression",
        );
      } else {
        assess(
          layer,
          obs[layer],
          rule.expect[layer],
          layer === "ui"
            ? "UI mismatch"
            : rule.expect.api === "deny"
              ? "server authorization"
              : "functional regression",
        );
      }
    }
  }
  return {
    checks,
    ...summarizeChecks(checks, !!obs && stateCoverageComplete && !obs.diagnostics?.length && obs.cleanup !== "failed"),
  };
}
