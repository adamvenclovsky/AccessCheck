import type { Check, Rule } from "../core.js";
import { fillPath, type ApiExpectation, type ApiProject } from "./schema.js";

export interface ApiPlannedCase {
  caseId: string;
  /** Rule view shared with the other modes, so summaries and reports treat API cases alike. */
  rule: Rule;
  expectedSubject: string;
  missing: Check[];
  account: string;
  tokenEnv: string;
  request: { name: string; method: "GET"; template: string; path: string };
  object: "own" | "foreign";
  expect: ApiExpectation;
  presentation: { description: string; target: string; control: string };
}

/** Expands the selected scenarios. Expects a project that passed `apiProject` validation. */
export function apiPlan(project: ApiProject): ApiPlannedCase[] {
  return project.suite.map(caseId => {
    const scenario = project.scenarios.find(s => s.id === caseId)!;
    const account = project.accounts[scenario.account]!;
    const request = project.requests[scenario.request]!;
    const values = Object.values(scenario.params).join(", ");
    return {
      caseId,
      rule: { id: caseId, subject: scenario.account, operation: scenario.request,
        expect: { api: scenario.expect.access }, required: ["api"] },
      expectedSubject: account.expectedIdentity,
      missing: [],
      account: scenario.account,
      tokenEnv: account.tokenEnv,
      request: { name: scenario.request, method: request.method, template: request.path,
        path: fillPath(request.path, scenario.params) },
      object: scenario.object,
      expect: scenario.expect,
      presentation: {
        description: scenario.description ?? "API check · " + request.method + " " + request.path,
        target: scenario.object + " object" + (values ? " " + values : ""),
        control: scenario.request,
      },
    };
  });
}
