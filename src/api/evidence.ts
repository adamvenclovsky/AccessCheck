import type { Json } from "./json-pointer.js";

/**
 * What the HTTP client saw. Bodies are read only for success statuses and never leave
 * memory: inspection turns them into bounded evidence before anything is recorded.
 */
export type HttpResult =
  | { kind: "failed"; reason: "unreachable" | "timeout" }
  | { kind: "response"; status: number; body?: { kind: "json"; value: Json } | { kind: "unreadable" } };

/** Reasons an API observation could not establish an authorization decision. */
export const apiProblems = {
  credential_missing: "API token variable is not set",
  credential_malformed: "API token contains characters that cannot be sent in a header",
  credential_rejected: "API token rejected; the sign-in is invalid or expired",
  target_unreachable: "Target application unreachable",
  timeout: "Request timed out",
  server_error: "Server error; not an authorization decision",
  redirected: "Unexpected redirect; it was not followed",
  unexpected_status: "Unexpected HTTP status for this scenario",
  unexpected_body: "Response body is not readable JSON",
  identity_field_missing: "Identity field missing from the identity response",
} as const;
export type ApiProblem = keyof typeof apiProblems;

export type IdentityEvidence =
  | { result: "verified" | "mismatch"; observed: string }
  | { result: "unavailable"; problem: ApiProblem; status?: number };

export interface AssertionEvidence {
  pointer: string;
  check: "equals" | "absent" | "someMatch" | "noneMatch";
  expected: string;
  observed: string;
  verdict: "match" | "mismatch" | "unavailable";
}

export type ResponseEvidence =
  | { result: "allow" | "deny"; status: number; assertions?: AssertionEvidence[] }
  | { result: "unavailable"; problem: ApiProblem; status?: number };

/** Everything an API run records for one scenario: no tokens, headers or response bodies. */
export interface ApiEvidence {
  identity: IdentityEvidence;
  response?: ResponseEvidence;
}
