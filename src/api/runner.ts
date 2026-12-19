import { credentialValue } from "../credentials.js";
import type { Observation } from "../evaluation.js";
import { getJson, type HttpClientOptions } from "./client.js";
import type { IdentityEvidence } from "./evidence.js";
import { inspectIdentity, inspectResponse } from "./inspect.js";
import type { ApiPlannedCase } from "./plan.js";
import type { ApiProject } from "./schema.js";

export interface ApiRunDependencies {
  fetch?: typeof fetch;
  /** Resolves a token variable. Defaults to process environment, then the project's credentials.env. */
  credential?: (name: string) => string | undefined;
}

type IdentityCheck = { evidence: IdentityEvidence; token?: string };

/** Visible ASCII only: anything else cannot travel in an HTTP header unchanged. */
const headerSafe = /^[\x21-\x7E]+$/u;

function redactToken(value: string, token: string): string {
  const escaped = JSON.stringify(token).slice(1,-1);
  return escaped === token ? value.replaceAll(token,"[redacted]") :
    value.replaceAll(escaped,"[redacted]").replaceAll(token,"[redacted]");
}

export async function verifyApiIdentity(project: ApiProject, c: ApiPlannedCase, signal: AbortSignal,
  dependencies: ApiRunDependencies = {}): Promise<IdentityCheck> {
  const token = (dependencies.credential ?? credentialValue)(c.tokenEnv)?.trim();
  if (!token) return { evidence: { result: "unavailable", problem: "credential_missing" } };
  if (!headerSafe.test(token)) return { evidence: { result: "unavailable", problem: "credential_malformed" } };
  const http = await getJson({ baseURL: project.environment.baseURL, timeoutMs: project.environment.timeoutMs,
    fetch: dependencies.fetch }, project.identity.path, token, signal);
  const evidence = inspectIdentity(http, project.identity.pointer, c.expectedSubject);
  if ("observed" in evidence) evidence.observed = redactToken(evidence.observed,token);
  return { evidence, token };
}

/**
 * Runs the planned API cases without a browser. Each account's identity is verified once per run
 * and every request of an unverified account is skipped. Tokens stay in memory: the recorded
 * evidence holds statuses and bounded compared values only.
 */
export async function collectApi(project: ApiProject, cases: readonly ApiPlannedCase[],
  record: (observation: Observation) => void, signal: AbortSignal, dependencies: ApiRunDependencies = {}) {
  const client: HttpClientOptions = { baseURL: project.environment.baseURL,
    timeoutMs: project.environment.timeoutMs, fetch: dependencies.fetch };
  const identities = new Map<string, Promise<IdentityCheck>>();

  const identityOf = (c: ApiPlannedCase) => {
    let check = identities.get(c.account);
    if (!check) identities.set(c.account, check = verifyApiIdentity(project, c, signal, dependencies));
    return check;
  };

  for (const c of cases) {
    signal.throwIfAborted();
    const observation: Observation = { caseId: c.caseId, browserSubject: null, apiSubject: null, cleanup: "unnecessary" };
    record(observation);
    const { evidence: identity, token } = await identityOf(c);
    observation.apiEvidence = { identity: { ...identity } };
    if (identity.result !== "verified" || !token) continue;
    signal.throwIfAborted();
    const http = await getJson(client, c.request.path, token, signal);
    const response = inspectResponse(c.expect, http);
    if (response.result === "allow") {
      for (const assertion of response.assertions ?? []) {
        assertion.expected = redactToken(assertion.expected,token);
        assertion.observed = redactToken(assertion.observed,token);
      }
    }
    observation.apiEvidence.response = response;
  }
}

/** Token variables that are unset or blank, one entry per variable, so a run can warn before it starts. */
export function unsetTokens(cases: readonly ApiPlannedCase[], credential: (name: string) => string | undefined = credentialValue) {
  const unset = new Map<string, string[]>();
  for (const c of cases)
    if (!credential(c.tokenEnv)?.trim()) unset.set(c.tokenEnv, [...new Set([...(unset.get(c.tokenEnv) ?? []), c.account])]);
  return [...unset].map(([tokenEnv, accounts]) => ({ tokenEnv, accounts }));
}
