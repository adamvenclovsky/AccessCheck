import { randomUUID } from "node:crypto";
import { getJson, requestJson, type HttpClientOptions } from "./client.js";
import { apiProblems, type HttpResult, type IdentityEvidence } from "./evidence.js";
import type { ApiCheckRow } from "./evaluate.js";
import { inspectResponse } from "./inspect.js";
import { resolvePointer, type Json } from "./json-pointer.js";
import { mutationPhases, type MutationPhase, type MutationScenario } from "./mutation-schema.js";
import { fillPath } from "./schema.js";

type IdentityLookup = (account:string) => Promise<{ evidence:IdentityEvidence; token?:string }>;
type Scalar = Exclude<Json, object>;
type Row = Pick<ApiCheckRow,"layer"|"aspect">;

const response = {layer:"api", aspect:"PATCH response"} as const;
const preparation = {layer:"preparation", aspect:"Create fixture"} as const;
const initialState = {layer:"preparation", aspect:"Independent initial state"} as const;
const resultingState = {layer:"state", aspect:"Independent resulting state"} as const;
const cleanup = {layer:"cleanup", aspect:"Delete fixture"} as const;

export function mutationChecks(scenario: MutationScenario): ApiCheckRow[] {
  const identity = mutationPhases.map(phase => ({layer:"identity" as const,aspect:`${phase} identity (${scenario[phase].account})`}));
  return [...identity,preparation,initialState,response,resultingState,cleanup].map(row => ({
    ...row,outcome:"NOT_RUN",reason:"Lifecycle phase did not run",
  }));
}

function statusOf(result: HttpResult) {
  return result.kind === "response" ? "HTTP " + result.status : result.reason === "timeout" ? "Request timed out" : "Request unavailable";
}

function successBody(result: HttpResult) {
  return result.kind === "response" && result.status >= 200 && result.status < 300 && result.body?.kind === "json"
    ? result.body.value : undefined;
}

function fixtureId(document: Json | undefined, scenario: MutationScenario, marker: string): string | undefined {
  if (document === undefined) return;
  const binding = resolvePointer(document,scenario.prepare.markerPointer);
  const id = resolvePointer(document,scenario.prepare.idPointer);
  if (!binding.found || binding.value !== marker || !id.found) return;
  const value = typeof id.value === "string" ? id.value : Number.isSafeInteger(id.value) ? String(id.value) : "";
  if (!value || value.length > 512 || value === "." || value === "..") return;
  try { encodeURIComponent(value); return value; } catch { return; }
}

function stateOf(result: HttpResult, scenario: MutationScenario, marker: string, id: string): Scalar | undefined {
  const body = successBody(result);
  if (body === undefined || result.kind !== "response" || !scenario.verify.status.includes(result.status) ||
      fixtureId(body,scenario,marker) !== id) return;
  const value = resolvePointer(body,scenario.verify.pointer);
  if (value.found && (value.value === null || typeof value.value !== "object")) return value.value;
}

/** Runs only the fixed four-phase lifecycle. The marker and fixture ID stay in memory. */
export async function collectMutation(s: MutationScenario, client: HttpClientOptions, rows: ApiCheckRow[],
  identityOf: IdentityLookup, signal: AbortSignal) {
  const set = (row: Row, outcome: ApiCheckRow["outcome"], reason: string, observed?: string) =>
    Object.assign(rows.find(r => r.aspect === row.aspect)!,{outcome,reason,observed});
  const tokens = new Map<MutationPhase,string>();
  for (const [index,phase] of mutationPhases.entries()) {
    signal.throwIfAborted();
    const {evidence,token} = await identityOf(s[phase].account);
    if (evidence.result === "verified" && token) {
      tokens.set(phase,token);
      set(rows[index]!,"PASS","Configured API identity verified");
    } else {
      set(rows[index]!,"INCONCLUSIVE",evidence.result === "unavailable" ? apiProblems[evidence.problem] : "Configured API identity did not verify");
    }
  }
  if (tokens.size !== mutationPhases.length) return;
  const tokenFor = (phase: MutationPhase) => tokens.get(phase)!;
  const marker = "accesscheck-" + randomUUID();
  let id: string | undefined;
  let conflictingFixture = false;
  const itemPath = (phase: "action" | "verify" | "cleanup") => fillPath(s[phase].path,{fixtureId:id!});
  try {
    signal.throwIfAborted();
    set(preparation,"INCONCLUSIVE","Creation was interrupted. A temporary document may exist and its ID is unknown.");
    const created = await requestJson(client,s.prepare.path,tokenFor("prepare"),signal,
      {method:"POST",body:{...s.prepare.body,[s.prepare.markerField]:marker}});
    id = fixtureId(successBody(created),s,marker);
    if (!id) {
      set(preparation,"INCONCLUSIVE","Creation could not prove the fixture identity. A temporary document may exist. Creation was not retried.",statusOf(created));
      set(cleanup,"INCONCLUSIVE","Cleanup cannot target an unconfirmed fixture.");
      return;
    }
    if (created.kind !== "response" || !s.prepare.status.includes(created.status)) {
      set(preparation,"INCONCLUSIVE","Creation returned an unexpected status for the confirmed fixture.",statusOf(created));
      return;
    }
    set(preparation,"PASS","Created a temporary document with the generated marker.",statusOf(created));
    const before = await getJson(client,itemPath("verify"),tokenFor("verify"),signal);
    const beforeBody = successBody(before);
    if (beforeBody !== undefined && fixtureId(beforeBody,s,marker) !== id) conflictingFixture = true;
    const initial = stateOf(before,s,marker,id);
    if (initial === undefined) {
      set(initialState,"INCONCLUSIVE","The independent reader could not establish the original fixture state.",statusOf(before));
      return;
    }
    if ("equals" in s.verify.expect && initial === s.verify.expect.equals) {
      set(initialState,"INCONCLUSIVE","The fixture already has the configured target value. Use a distinct initial state.",statusOf(before));
      return;
    }
    set(initialState,"PASS","The independent reader established the original fixture state.",statusOf(before));
    signal.throwIfAborted();
    set(response,"INCONCLUSIVE","PATCH response unavailable.");
    const action = await requestJson(client,itemPath("action"),tokenFor("action"),signal,{method:"PATCH",body:s.action.body});
    const decision = inspectResponse(s.action.expect,action);
    if (decision.result === "unavailable")
      set(response,"INCONCLUSIVE",apiProblems[decision.problem],statusOf(action));
    else
      set(response,decision.result === s.action.expect.access ? "PASS" : "FAIL",
        `Expected ${s.action.expect.access}, observed ${decision.result}.`,statusOf(action));
    signal.throwIfAborted();
    const after = await getJson(client,itemPath("verify"),tokenFor("verify"),signal);
    const afterBody = successBody(after);
    if (afterBody !== undefined && fixtureId(afterBody,s,marker) !== id) conflictingFixture = true;
    const actual = stateOf(after,s,marker,id);
    if (actual === undefined) {
      set(resultingState,"INCONCLUSIVE","The independent reader could not establish the resulting fixture state.",statusOf(after));
      return;
    }
    const rejected = action.kind === "response" && action.status >= 400 && action.status < 500 && action.status !== 401;
    const unchanged = "unchanged" in s.verify.expect || rejected;
    const expected = unchanged ? initial : "equals" in s.verify.expect ? s.verify.expect.equals : initial;
    set(resultingState,actual === expected ? "PASS" : "FAIL",
      rejected && actual !== initial ? "PATCH was rejected but the selected state changed." :
        unchanged ? "The selected state " + (actual === initial ? "remained unchanged." : "changed unexpectedly.") :
          "The selected state " + (actual === expected ? "matched the configured value." : "differed from the configured value."),
      statusOf(after));
  } finally {
    if (conflictingFixture) {
      set(cleanup,"INCONCLUSIVE","The independent reader could not confirm the same fixture. Deletion was skipped.");
    } else if (id) {
      // Cancellation stops test operations. Cleanup gets its own request timeout and signal.
      const deleted = await requestJson({...client,timeoutMs:s.cleanup.timeoutMs},itemPath("cleanup"),
        tokenFor("cleanup"),new AbortController().signal,{method:"DELETE"});
      const complete = deleted.kind === "response" && s.cleanup.status.includes(deleted.status);
      set(cleanup,complete ? "PASS" : "INCONCLUSIVE",
        complete ? "Temporary document deleted." : "Cleanup did not confirm deletion of the temporary document.",statusOf(deleted));
    } else if (signal.aborted) {
      set(cleanup,"INCONCLUSIVE","Cleanup cannot target an unconfirmed fixture.");
    }
  }
}
