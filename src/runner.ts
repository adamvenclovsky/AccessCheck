import type { LiveSessions } from "./live-sessions.js";
import type { TerminalSession } from "./onboard-input.js";
import type { ApplicationAdapter, CaseSession, PlannedCase } from "./adapter-sdk.js";
import { ExecutionProblem, type Observation } from "./evaluation.js";
import { collectUI } from "./ui-observation.js";
import type { UIPlan, UIProject } from "./ui-project.js";
import { collectApi } from "./api/runner.js";
import type { ApiPlannedCase } from "./api/plan.js";
import type { ApiProject } from "./api/schema.js";

export type ExecutionPlan =
  | {mode:"observe"; project:UIProject; path:string; cases:UIPlan[]}
  | {mode:"execute"; adapter:ApplicationAdapter; cases:PlannedCase[]}
  | {mode:"api"; project:ApiProject; cases:ApiPlannedCase[]};

export function executePlan(plan:ExecutionPlan, runId:string, record:(obs:Observation)=>void, signal:AbortSignal, live?:LiveSessions,
  nonInteractive = false,progress?:(message:string)=>void,terminal?:TerminalSession,cancelRun?:()=>void):Promise<unknown> {
  switch (plan.mode) {
    case "observe": return collectUI(plan.project,plan.path,plan.cases,record,signal,"observe",live,nonInteractive,progress,terminal,cancelRun);
    case "execute": return collect(plan.adapter,plan.cases,runId,record,signal);
    case "api": return collectApi(plan.project,plan.cases,record,signal);
    default: return plan satisfies never;
  }
}

export async function collect(adapter: ApplicationAdapter, cases: PlannedCase[], runId: string,
  record: (observation: Observation) => void, signal: AbortSignal) {
  signal.throwIfAborted();
  const environment = await adapter.open(runId, signal);
  try {
    for (const {caseId, rule, missing, expectedSubject = rule.subject} of cases) {
      signal.throwIfAborted();
      const obs: Observation = {caseId, browserSubject:null, apiSubject:null, cleanup:"unnecessary"};
      record(obs);
      const note = (message: NonNullable<Observation["diagnostics"]>[number]) =>
        (obs.diagnostics ??= []).push(message);
      let session: CaseSession | undefined;
      try {
        session = environment.session(rule.subject, rule.operation);
        for (const channel of ["browser","api"] as const) {
          signal.throwIfAborted();
          const field = channel === "browser" ? "browserSubject" : "apiSubject";
          try {
            obs[field] = await session[field]();
            if (obs[field] === expectedSubject) continue;
            if (obs[field]) {
              note(channel === "browser" ? "Browser subject mismatch" : "API subject mismatch");
              continue;
            }
          } catch (error) {
            if (error instanceof ExecutionProblem) { note(error.diagnostic); continue; }
          }
          note(channel === "browser" ? "Browser identity unavailable" : "API identity unavailable");
        }
        if (obs.browserSubject !== expectedSubject || obs.apiSubject !== expectedSubject) continue;
        const needsState = rule.required.includes("state") && !missing.includes("state");
        for (const channel of ["ui","api"] as const) {
          signal.throwIfAborted();
          if ((!rule.required.includes(channel) && !needsState) ||
              missing.includes(channel) || !adapter.supports(rule.subject, rule.operation, channel)) continue;
          try {
            const fixture = await session.createFixture();
            obs[channel === "ui" ? "uiInitial" : "apiInitial"] = fixture.initial;
            signal.throwIfAborted();
            if (channel === "ui") {
              obs.ui = await fixture.inspectUI();
              if (!obs.ui) throw Error();
              signal.throwIfAborted();
              if (obs.ui === "enabled") await fixture.actUI();
              if (needsState) obs.uiState = await fixture.observe();
            } else {
              obs.api = await fixture.requestAPI();
              if (!obs.api) note("API execution or observation interrupted");
              if (needsState) obs.apiState = await fixture.observe();
            }
          } catch (error) {
            note(error instanceof ExecutionProblem ? error.diagnostic : channel === "ui" ? "UI execution or observation interrupted" :
              "API execution or observation interrupted");
          }
        }
      } catch {
        note("Case setup or execution interrupted");
      } finally {
        try {
          if (session) obs.cleanup = await session.close() ? "ok" : "failed";
        } catch {
          obs.cleanup = "failed";
        }
        adapter.legacyEvidence?.(rule.operation, obs);
      }
    }
  } finally {
    await environment.close();
  }
}
