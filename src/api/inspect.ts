import { resolvePointer, type Json } from "./json-pointer.js";
import type { ApiExpectation, JsonExpectation } from "./schema.js";
import type { ApiProblem, AssertionEvidence, HttpResult, IdentityEvidence, ResponseEvidence } from "./evidence.js";

const displayLimit = 120;

const bounded = (text: string) => text.length > displayLimit ? text.slice(0, displayLimit - 1) + "…" : text;

/** Mask the raw credential and its JSON-escaped spelling before applying any display limit. */
export function redactApiCredential(value: string, token?: string): string {
  if (!token) return value;
  const escaped = JSON.stringify(token).slice(1, -1);
  return (escaped === token ? value : value.replaceAll(escaped, "[redacted]")).replaceAll(token, "[redacted]");
}

/** A bounded, single-line rendering of a value the tester chose to compare. */
export function display(value: Json, token?: string): string {
  if (Array.isArray(value)) return "array of " + value.length;
  if (value !== null && typeof value === "object") return "object";
  const text = typeof value === "string" ? JSON.stringify(redactApiCredential(value, token)) :
    redactApiCredential(JSON.stringify(value), token);
  return bounded(text);
}

type Problem = { result: "unavailable"; problem: ApiProblem; status?: number };

function failure(http: Extract<HttpResult, { kind: "failed" }>): Problem {
  return { result: "unavailable", problem: http.reason === "timeout" ? "timeout" : "target_unreachable" };
}

/** Statuses that never express a permission decision for the tested resource. */
function statusProblem(status: number): Problem | undefined {
  if (status === 401) return { result: "unavailable", problem: "credential_rejected", status };
  if (status >= 500) return { result: "unavailable", problem: "server_error", status };
  if (status >= 300 && status < 400) return { result: "unavailable", problem: "redirected", status };
  return undefined;
}

export function inspectIdentity(http: HttpResult, pointer: string, expected: string, token?: string): IdentityEvidence {
  if (http.kind === "failed") return failure(http);
  const { status } = http;
  const problem = statusProblem(status);
  if (problem) return problem;
  if (status < 200 || status >= 300) return { result: "unavailable", problem: "unexpected_status", status };
  if (http.body?.kind !== "json") return { result: "unavailable", problem: "unexpected_body", status };
  const resolved = resolvePointer(http.body.value, pointer);
  if (!resolved.found || (typeof resolved.value !== "string" && typeof resolved.value !== "number"))
    return { result: "unavailable", problem: "identity_field_missing", status };
  const observed = String(resolved.value);
  return { result: observed === expected ? "verified" : "mismatch", observed: bounded(redactApiCredential(observed, token)) };
}

/**
 * Classifies a scenario response. Only a success status counts as granted access. For an
 * expected denial only a configured denial status counts as denied; when access is expected,
 * any remaining 4xx is a denial, so a lost permission is a finding even if the API hides
 * objects with 404. Server errors, rejected credentials and redirects leave the decision unknown.
 */
export function inspectResponse(expect: ApiExpectation, http: HttpResult, token?: string): ResponseEvidence {
  if (http.kind === "failed") return failure(http);
  const { status } = http;
  const problem = statusProblem(status);
  if (problem) return problem;
  if (status >= 200 && status < 300) {
    if (expect.access === "deny") return { result: "allow", status };
    if (!expect.status.includes(status)) return { result: "unavailable", problem: "unexpected_status", status };
    if (!expect.json?.length) return { result: "allow", status };
    if (http.body?.kind !== "json") return { result: "unavailable", problem: "unexpected_body", status };
    const body = http.body.value;
    return { result: "allow", status, assertions: expect.json.map(expectation => inspectJson(body, expectation, token)) };
  }
  const denied = expect.access === "deny" ? expect.status.includes(status) : status >= 400 && status < 500;
  if (denied) return { result: "deny", status };
  return { result: "unavailable", problem: "unexpected_status", status };
}

function matchCount(items: Json[], pointer: string, equals: Json) {
  const values = items.map(item => resolvePointer(item, pointer));
  return { comparable: values.some(v => v.found), count: values.filter(v => v.found && v.value === equals).length };
}

/** True when the object or array that would hold the pointer's last token exists. */
function parentExists(document: Json, pointer: string) {
  const parent = resolvePointer(document, pointer.slice(0, pointer.lastIndexOf("/")));
  return parent.found && parent.value !== null && typeof parent.value === "object";
}

export function inspectJson(document: Json, expectation: JsonExpectation, token?: string): AssertionEvidence {
  const { pointer } = expectation;
  const resolved = resolvePointer(document, pointer);
  if ("absent" in expectation) {
    // A forbidden field's value is never copied into the report.
    if (resolved.found) return { pointer, check: "absent", expected: "absent", observed: "present", verdict: "mismatch" };
    // A missing parent means a wrong pointer or a changed response shape, which proves nothing.
    if (!parentExists(document, pointer))
      return { pointer, check: "absent", expected: "absent", observed: "parent missing", verdict: "unavailable" };
    return { pointer, check: "absent", expected: "absent", observed: "absent", verdict: "match" };
  }
  if ("equals" in expectation) {
    const expected = display(expectation.equals, token);
    if (!resolved.found) return { pointer, check: "equals", expected, observed: "missing", verdict: "unavailable" };
    return { pointer, check: "equals", expected, observed: display(resolved.value, token),
      verdict: resolved.value === expectation.equals ? "match" : "mismatch" };
  }
  const [check, match] = "someMatch" in expectation
    ? ["someMatch", expectation.someMatch] as const
    : ["noneMatch", expectation.noneMatch] as const;
  const expected = (check === "someMatch" ? "some item with " : "no item with ") + match.pointer + " = " + display(match.equals, token);
  if (!resolved.found || !Array.isArray(resolved.value))
    return { pointer, check, expected, observed: resolved.found ? display(resolved.value, token) : "missing", verdict: "unavailable" };
  const { comparable, count } = matchCount(resolved.value, match.pointer, match.equals);
  // An empty list or items that all lack the compared field may come from a wrong pointer,
  // which must not pass as "no match". someMatch fails on an empty list as before.
  if (!resolved.value.length && check === "noneMatch")
    return { pointer, check, expected, observed: "empty list", verdict: "unavailable" };
  if (resolved.value.length && !comparable)
    return { pointer, check, expected, observed: "no item has " + match.pointer, verdict: "unavailable" };
  return { pointer, check, expected, observed: count + " of " + resolved.value.length + " items match",
    verdict: (count > 0) === (check === "someMatch") ? "match" : "mismatch" };
}
