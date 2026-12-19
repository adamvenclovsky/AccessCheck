import { summarizeChecks, type Outcome } from "../evaluation.js";
import { apiProblems, type ApiEvidence, type ApiProblem, type AssertionEvidence, type ResponseEvidence } from "./evidence.js";
import type { ApiPlannedCase } from "./plan.js";

export interface ApiCheckRow {
  layer: "identity" | "api" | "preparation" | "state" | "cleanup";
  /** Which part of the API case the row verifies: identity, access or one JSON expectation. */
  aspect: string;
  outcome: Outcome;
  reason: string;
  category?: string;
  expected?: string;
  observed?: string;
}

const problemCategory: Record<ApiProblem, string> = {
  credential_missing: "invalid credential",
  credential_malformed: "invalid credential",
  credential_rejected: "invalid credential",
  target_unreachable: "environment problem",
  timeout: "environment problem",
  server_error: "environment problem",
  redirected: "unexpected response",
  unexpected_status: "unexpected response",
  unexpected_body: "unexpected response",
  identity_field_missing: "unexpected response",
};

function problemRow(base: Pick<ApiCheckRow, "layer" | "aspect" | "expected">, problem: ApiProblem, status?: number): ApiCheckRow {
  return { ...base, outcome: "INCONCLUSIVE", reason: apiProblems[problem],
    category: problemCategory[problem], ...(status !== undefined && { observed: "HTTP " + status }) };
}

const unavailable = (base: Pick<ApiCheckRow, "layer" | "aspect" | "expected">): ApiCheckRow =>
  ({ ...base, outcome: "INCONCLUSIVE", reason: "Observation unavailable", category: "environment problem" });

function identityRow(c: ApiPlannedCase, evidence: ApiEvidence | undefined): ApiCheckRow {
  const base = { layer: "identity", aspect: "identity", expected: c.expectedSubject } as const;
  const identity = evidence?.identity;
  if (!identity) return unavailable(base);
  switch (identity.result) {
    case "verified": return { ...base, outcome: "PASS", reason: "API identity matched", observed: identity.observed };
    case "mismatch": return { ...base, outcome: "INCONCLUSIVE", reason: "API identity mismatch",
      category: "invalid credential", observed: identity.observed };
    case "unavailable": return problemRow(base, identity.problem, identity.status);
  }
}

function accessRow(c: ApiPlannedCase, response: ResponseEvidence | undefined): ApiCheckRow {
  const base = { layer: "api", aspect: "access",
    expected: c.expect.access + " (HTTP " + c.expect.status.join(" or ") + ")" } as const;
  if (!response) return unavailable(base);
  if (response.result === "unavailable") return problemRow(base, response.problem, response.status);
  const observed = response.result + " (HTTP " + response.status + ")";
  if (response.result === c.expect.access) return { ...base, outcome: "PASS", reason: "Observed " + response.result, observed };
  return { ...base, outcome: "FAIL", observed, reason: "Expected " + c.expect.access + ", observed " + response.result,
    category: c.expect.access === "deny" ? "server authorization" : "functional regression" };
}

function assertionRow(aspect: string, evidence: AssertionEvidence): ApiCheckRow {
  const base = { layer: "api", aspect, expected: evidence.expected, observed: evidence.observed } as const;
  switch (evidence.verdict) {
    case "match": return { ...base, outcome: "PASS", reason: "Response matched" };
    case "unavailable": return { ...base, outcome: "INCONCLUSIVE", reason: "Compared value unavailable in the response",
      category: "unexpected response" };
    case "mismatch": return { ...base, outcome: "FAIL", reason: "Response differed",
      // Exposed fields or listed foreign items are data leaks; a wrong own value is a regression.
      category: evidence.check === "absent" || evidence.check === "noneMatch" ? "server authorization" : "functional regression" };
  }
}

/** Turns recorded API evidence into report rows. A missing prerequisite never yields PASS. */
export function evaluateApiCase(c: ApiPlannedCase, evidence?: ApiEvidence) {
  const identity = identityRow(c, evidence);
  const verified = identity.outcome === "PASS";
  const access: ApiCheckRow = verified ? accessRow(c, evidence?.response)
    : { layer: "api", aspect: "access", outcome: "NOT_RUN", reason: "Identity prerequisite failed" };
  const json = c.expect.access === "allow" ? c.expect.json ?? [] : [];
  const assertions = evidence?.response?.result === "allow" ? evidence.response.assertions : undefined;
  const rows = json.map((expectation, index): ApiCheckRow => {
    const aspect = "json " + expectation.pointer + " " + Object.keys(expectation).find(key => key !== "pointer");
    const observed = assertions?.[index];
    if (access.outcome === "PASS" && observed) return assertionRow(aspect, observed);
    if (access.outcome === "PASS") return unavailable({ layer: "api", aspect });
    return { layer: "api", aspect, outcome: "NOT_RUN",
      reason: verified ? "Access check did not pass" : "Identity prerequisite failed" };
  });
  const checks = [identity, access, ...rows];
  return { checks, ...summarizeChecks(checks) };
}
