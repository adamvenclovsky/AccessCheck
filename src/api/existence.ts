import { randomUUID } from "node:crypto";
import { getJson, requestJson, type HttpClientOptions } from "./client.js";
import { apiProblems, type HttpResult, type IdentityEvidence } from "./evidence.js";
import type { ApiCheckRow } from "./evaluate.js";
import { inspectResponse } from "./inspect.js";
import { resolvePointer, type Json } from "./json-pointer.js";
import { lifecycleSteps, type ExistenceScenario, type MutationPhase } from "./mutation-schema.js";
import { fillPath } from "./schema.js";

type IdentityLookup = (account:string) => Promise<{evidence:IdentityEvidence;token?:string}>;
type Row = Pick<ApiCheckRow,"layer"|"aspect">;
type Fixture = {id:string;matchesValues:boolean};
type Lookup = {fixtures:Fixture[]} | {reason:string};
const baseline = {layer:"preparation",aspect:"Marker absent before write"} as const;
const preparation = {layer:"preparation",aspect:"Prepare and identify fixture"} as const;
const resultingState = {layer:"state",aspect:"Independent resulting state"} as const;
const cleanup = {layer:"cleanup",aspect:"Cleanup and confirm absence"} as const;

const responseRow = (scenario:ExistenceScenario) => ({layer:"api" as const,aspect:scenario.action.method+" response"});
const identityRow = (phase:MutationPhase,account:string) => ({layer:"identity" as const,aspect:`${phase} identity (${account})`});

export function existenceChecks(scenario:ExistenceScenario): ApiCheckRow[] {
  const identities = lifecycleSteps(scenario).map(({phase,step}) => identityRow(phase,step.account));
  return [...identities,baseline,...(scenario.kind === "delete" ? [preparation] : []),
    responseRow(scenario),resultingState,cleanup].map(row => ({...row,outcome:"NOT_RUN",reason:"Lifecycle phase did not run"}));
}

function statusOf(result:HttpResult) {
  return result.kind === "response" ? "HTTP "+result.status : result.reason === "timeout" ? "Request timed out" : "Request unavailable";
}

function safeId(value:Json) {
  const text = typeof value === "string" ? value : Number.isSafeInteger(value) ? String(value) : "";
  if (!text || text.length > 512 || text === "." || text === ".." ||
      /[\u0000-\u001f\u007f/\\%?#]/u.test(text)) return;
  try { encodeURIComponent(text); return text; } catch { return; }
}

/** The endpoint must return a complete, exact match envelope. Empty valid results are evidence. */
async function lookup(s:ExistenceScenario, client:HttpClientOptions, token:string, marker:string,
  signal:AbortSignal, fixtureId?:string):Promise<Lookup> {
  const verify = s.verify;
  const path = s.kind === "delete" && fixtureId !== undefined
    ? fillPath(s.verify.byIdPath,{fixtureId}) : fillPath(verify.path,{marker});
  const reply = await getJson(client,path,token,signal);
  if (reply.kind !== "response" || !verify.status.includes(reply.status) || reply.body?.kind !== "json")
    return {reason:"Lookup did not return an accepted JSON response ("+statusOf(reply)+")."};
  const body = reply.body.value;
  const items = resolvePointer(body,verify.itemsPointer), total = resolvePointer(body,verify.totalPointer);
  const complete = resolvePointer(body,verify.completePointer);
  if (!complete.found || complete.value !== true || !items.found || !Array.isArray(items.value) ||
      !total.found || total.value !== items.value.length)
    return {reason:"Lookup did not establish a complete result with a matching total."};
  const fixtures = new Map<string,Fixture>();
  for (const item of items.value) {
    const key = resolvePointer(item,verify.idPointer), tag = resolvePointer(item,verify.markerPointer);
    const id = key.found ? safeId(key.value) : undefined;
    if (!id || !tag.found || tag.value !== marker || fixtures.has(id) || fixtureId !== undefined && id !== fixtureId)
      return {reason:"Lookup returned missing, conflicting, or duplicate fixture identity."};
    const matchesValues = s.kind === "delete" || s.verify.values.every(assertion => {
      const field = resolvePointer(item,assertion.pointer);
      return field.found && field.value === assertion.equals;
    });
    fixtures.set(id,{id,matchesValues});
  }
  return {fixtures:[...fixtures.values()]};
}

export async function collectExistence(s:ExistenceScenario,client:HttpClientOptions,rows:ApiCheckRow[],
  identityOf:IdentityLookup,signal:AbortSignal) {
  const set = (row:Row,outcome:ApiCheckRow["outcome"],reason:string,observed?:string) =>
    Object.assign(rows.find(r => r.aspect === row.aspect)!,{outcome,reason,observed});
  const tokens = new Map<MutationPhase,string>();
  const steps = lifecycleSteps(s);
  for (const {phase,step} of steps) {
    signal.throwIfAborted();
    const {evidence,token} = await identityOf(step.account);
    if (evidence.result === "verified" && token) {
      tokens.set(phase,token);
      set(identityRow(phase,step.account),"PASS","Configured API identity verified");
    } else {
      set(identityRow(phase,step.account),"INCONCLUSIVE",evidence.result === "unavailable"
        ? apiProblems[evidence.problem] : "Configured API identity did not verify");
    }
  }
  if (tokens.size !== steps.length) return;
  const marker = "accesscheck-"+randomUUID();
  const read = (readSignal:AbortSignal,id?:string) => lookup(s,client,tokens.get("verify")!,marker,readSignal,id);
  const before = await read(signal);
  if ("reason" in before || before.fixtures.length) {
    set(baseline,"INCONCLUSIVE","reason" in before ? before.reason : "Marker already exists. The scenario made no changes.");
    return;
  }
  set(baseline,"PASS","A complete independent lookup found no object with the marker.");

  let writeStarted = false, writeUncertain = false;
  let fixtureId: string | undefined;
  let after:Lookup | undefined;
  const response = responseRow(s);
  try {
    if (s.kind === "delete") {
      signal.throwIfAborted();
      writeStarted = writeUncertain = true;
      set(preparation,"INCONCLUSIVE","Preparation response unavailable.");
      const created = await requestJson(client,s.prepare.path,tokens.get("prepare")!,signal,
        {method:"POST",body:{...s.prepare.body,[s.prepare.markerField]:marker},readBody:false});
      if (created.kind !== "response" || !s.prepare.status.includes(created.status)) {
        set(preparation,"INCONCLUSIVE","Preparation did not return an accepted response. Creation was not retried.",statusOf(created));
        return;
      }
      writeUncertain = false;
      const identified = await read(signal);
      if ("reason" in identified || identified.fixtures.length !== 1) {
        set(preparation,"INCONCLUSIVE","reason" in identified ? identified.reason : "Preparation did not identify exactly one fixture.");
        return;
      }
      fixtureId = identified.fixtures[0]!.id;
      const confirmed = await read(signal,fixtureId);
      if ("reason" in confirmed || confirmed.fixtures.length !== 1) {
        set(preparation,"INCONCLUSIVE","reason" in confirmed ? confirmed.reason : "The independent ID lookup did not confirm the fixture.");
        return;
      }
      set(preparation,"PASS","The independent reader confirmed the prepared ID and marker.");
    }

    signal.throwIfAborted();
    writeStarted = writeUncertain = true;
    set(response,"INCONCLUSIVE","The action response was unavailable or interrupted.");
    const reply = s.kind === "create"
      ? await requestJson(client,s.action.path,tokens.get("action")!,signal,
        {method:"POST",body:{...s.action.body,[s.action.markerField]:marker},readBody:false})
      : await requestJson(client,fillPath(s.action.path,{fixtureId:fixtureId!}),tokens.get("action")!,signal,{method:"DELETE"});
    const decision = inspectResponse(s.action.expect,reply);
    const pending = reply.kind === "response" && reply.status === 202;
    writeUncertain = decision.result === "unavailable" || pending;
    if (decision.result === "unavailable" || pending)
      set(response,"INCONCLUSIVE",pending ? "HTTP 202 does not establish a synchronous action result." :
        decision.result === "unavailable" ? apiProblems[decision.problem] : "Action response unavailable.",statusOf(reply));
    else
      set(response,decision.result === s.action.expect.access ? "PASS" : "FAIL",
        `Expected ${s.action.expect.access}, observed ${decision.result}.`,statusOf(reply));

    after = await read(signal,fixtureId);
    if ("reason" in after) {
      set(resultingState,"INCONCLUSIVE",after.reason);
      return;
    }
    const count = after.fixtures.length;
    const observed = `${count} matching object(s)`;
    const rejected = reply.kind === "response" && reply.status >= 400 && reply.status < 500 && reply.status !== 401;
    const successful = reply.kind === "response" && reply.status >= 200 && reply.status < 300 && !pending;
    const changed = s.kind === "create" ? count > 0 : count === 0;
    if ((rejected && changed) || (successful && !changed) || (changed && s.action.expect.access === "deny")) {
      set(resultingState,"FAIL",rejected && changed ? "The action was rejected but the resulting state changed." :
        successful && !changed ? "The action reported success but the resulting state did not change." :
          "The independent reader observed a change that the scenario forbids.",observed);
      return;
    }
    if (pending || (writeUncertain && !successful && !rejected && !changed)) {
      set(resultingState,"INCONCLUSIVE","The write may still finish. The lookup could not establish a final state.",observed);
      return;
    }
    const expectedCount = (s.kind === "create") === (s.action.expect.access === "allow") ? 1 : 0;
    const matches = count === expectedCount && (s.kind === "delete" || after.fixtures.every(fixture => fixture.matchesValues));
    set(resultingState,matches ? "PASS" : "FAIL",matches ?
      "The complete independent lookup matched the expected state." : "The object count or configured values differed from the expectation.",observed);
  } finally {
    if (writeStarted) {
      const budget = AbortSignal.timeout(s.cleanup.timeoutMs);
      const cleanupClient = {...client,timeoutMs:s.cleanup.timeoutMs};
      const reread = (id?:string) => lookup(s,cleanupClient,tokens.get("verify")!,marker,budget,id);
      set(cleanup,"INCONCLUSIVE","Cleanup did not establish the final fixture state.");
      try {
        const found = after && "fixtures" in after ? after : await reread(fixtureId);
        if ("reason" in found) {
          set(cleanup,"INCONCLUSIVE","Cleanup skipped because identity or completeness was unconfirmed. "+found.reason);
        } else if (!found.fixtures.length) {
          set(cleanup,writeUncertain && fixtureId === undefined ? "INCONCLUSIVE" : "NOT_APPLICABLE",
            writeUncertain && fixtureId === undefined ? "No fixture is visible. An uncertain write may still finish later." :
              "The complete lookup confirmed no fixture to delete.");
        } else {
          let deletionConfirmed = true;
          for (const fixture of found.fixtures) {
            const deleted = await requestJson(cleanupClient,fillPath(s.cleanup.path,{fixtureId:fixture.id}),
              tokens.get("cleanup")!,budget,{method:"DELETE"});
            deletionConfirmed &&= deleted.kind === "response" && s.cleanup.status.includes(deleted.status);
          }
          const remaining = await reread(fixtureId);
          if (deletionConfirmed && "fixtures" in remaining && remaining.fixtures.length === 0)
            set(cleanup,"PASS","Cleanup responses and a complete lookup confirmed absence.");
          else
            set(cleanup,"INCONCLUSIVE","Cleanup could not confirm deletion and absence.");
        }
      } catch (error) {
        if (!budget.aborted) throw error;
        set(cleanup,"INCONCLUSIVE","Cleanup exceeded its time budget.");
      }
    }
  }
}
