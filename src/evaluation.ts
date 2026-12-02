import { z } from "zod";
import { check, id, type Rule, type Check } from "./core.js";

export const observation = z.strictObject({
  caseId: z.string(),
  browserSubject: id.nullable(),
  apiSubject: id.nullable(),
  ui: z.enum(["enabled", "disabled"]).optional(),
  api: z.enum(["allow", "deny"]).optional(),
  uiTitle: z.enum(["original", "updated", "other"]).optional(),
  apiTitle: z.enum(["original", "updated", "other"]).optional(),
  cleanup: z.enum(["ok", "failed", "unnecessary"]),
});
export type Observation = z.infer<typeof observation>;
export type Outcome =
  "PASS" | "FAIL" | "INCONCLUSIVE" | "NOT_RUN" | "NOT_APPLICABLE";
type Result = {
  layer: string;
  outcome: Outcome;
  reason: string;
  category?: string;
};
export function evaluate(rule: Rule, missing: Check[], obs?: Observation) {
  const checks: Result[] = [];
  const verified =
    !!obs &&
    obs.browserSubject === rule.subject &&
    obs.apiSubject === rule.subject;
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
        const expected =
          rule.expect.state === "title_updated" ? "updated" : "original";
        assess("uiState", obs.uiTitle, expected, "functional regression");
        assess(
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
    complete:
      !!obs &&
      obs.cleanup !== "failed" &&
      checks.every((c) =>
        ["PASS", "FAIL", "NOT_APPLICABLE"].includes(c.outcome),
      ),
    failed: checks.some((c) => c.outcome === "FAIL"),
  };
}
