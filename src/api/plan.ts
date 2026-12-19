import { createHash } from "node:crypto";
import type { Check, Rule } from "../core.js";
import { fillPath, type ApiExpectation, type ApiProject } from "./schema.js";
import { mutationPhases, type MutationScenario } from "./mutation-schema.js";

export type ApiAccount = { account: string; tokenEnv: string; expectedSubject: string };

export interface ApiPlannedCase {
  caseId: string;
  /** Rule view shared with the other modes, so summaries and reports treat API cases alike. */
  rule: Rule;
  expectedSubject: string;
  missing: Check[];
  account: string;
  tokenEnv: string;
  params: Record<string, string>;
  request: { name: string; method: "GET" | "PATCH"; template: string; path: string };
  object: "own" | "foreign";
  expect: ApiExpectation;
  mutation?: MutationScenario;
  presentation: { description: string; target: string; control: string };
}

export function apiAccount(project: ApiProject, account: string): ApiAccount {
  const { tokenEnv, expectedIdentity } = project.accounts[account]!;
  return { account, tokenEnv, expectedSubject: expectedIdentity };
}

export function apiAccounts(project: ApiProject, cases: readonly ApiPlannedCase[]): ApiAccount[] {
  const ids = cases.flatMap(c => c.mutation ? mutationPhases.map(phase => c.mutation![phase].account) : [c.account]);
  return [...new Set(ids)].map(id => apiAccount(project,id));
}

/** Expands the selected scenarios. Expects a project that passed `apiProject` validation. */
export function apiPlan(project: ApiProject): ApiPlannedCase[] {
  return project.suite.map(caseId => {
    const scenario = project.scenarios.find(s => s.id === caseId)!;
    if (scenario.kind === "mutation") {
      const { action, prepare } = scenario;
      const object = action.account === prepare.account ? "own" : "foreign";
      return {
        caseId, ...apiAccount(project,action.account), missing: [], params: {},
        rule: { id:caseId, subject:action.account, operation:"mutation", expect:{api:action.expect.access}, required:["api","state"] },
        request: { name:"mutation", method:"PATCH", template:action.path, path:action.path },
        object, expect:action.expect, mutation:scenario,
        presentation: { description:scenario.description ?? "API mutation lifecycle", target:object+" temporary document", control:"PATCH" },
      };
    }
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
      params: scenario.params,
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

/** Identifies the selected test without storing config literals or reading credentials. */
export function apiDefinitionHash(project: ApiProject, c: ApiPlannedCase): string {
  if (c.mutation) {
    const { id: _id, description: _description, ...phases } = c.mutation;
    const definition = { identity:project.identity, phases, accounts:apiAccounts(project,[c]),
      origin:project.environment.baseURL, timeoutMs:project.environment.timeoutMs };
    return createHash("sha256").update(JSON.stringify(definition, (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : value)).digest("hex");
  }
  const definition = {
    version: 1,
    account: c.account,
    tokenEnv: c.tokenEnv,
    identity: [project.identity.path, project.identity.pointer, c.expectedSubject],
    request: c.request,
    params: Object.entries(c.params).sort(),
    object: c.object,
    access: c.expect.access,
    statuses: [...c.expect.status].sort((a, b) => a - b),
    // Order matters because report assertions are associated with evidence by position.
    json: c.expect.access === "allow" ? c.expect.json ?? [] : [],
  };
  return createHash("sha256").update(JSON.stringify(definition)).digest("hex");
}
