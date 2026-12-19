import { intentProject, isIntentFile, readIntent, readMappings } from "./intent.js";
import { projectOverview } from "./project-workflow.js";
import { Back, Cancelled, type TerminalSession } from "./onboard-input.js";
import type { LiveSessions } from "./live-sessions.js";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Observation } from "./evaluation.js";
import { collectUI, isPageFailure, Unavailable } from "./ui-observation.js";
import { observationPlan, uiProject, type UIProject } from "./ui-project.js";
import { apiPlan } from "./api/plan.js";
import { apiProblems } from "./api/evidence.js";
import { verifyApiIdentity } from "./api/runner.js";
import type { ApiProject } from "./api/schema.js";

export type Diagnostic = {
  code:string;
  level:"info" | "blocker";
  message:string;
  caseId?:string;
  profile?:string;
  element?:string;
  step?:string;
};

export async function inspectApiProject(project: ApiProject, signal: AbortSignal): Promise<Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];
  const accounts = new Map(apiPlan(project).map(c => [c.account, c]));
  for (const [profile, c] of accounts) {
    if (signal.aborted) {
      diagnostics.push({level:"blocker",code:"interrupted",message:"API readiness interrupted."});
      break;
    }
    const { evidence } = await verifyApiIdentity(project, c, signal);
    if (evidence.result === "verified") {
      diagnostics.push({level:"info",code:"identity_verified",profile,message:`Account ${profile}. API identity verified.`});
    } else {
      const code = evidence.result === "unavailable" ? evidence.problem : "identity_mismatch";
      const reason = evidence.result === "unavailable" ? apiProblems[evidence.problem] : "API identity differs from the configured identity";
      diagnostics.push({level:"blocker",code,profile,message:`Account ${profile}. ${reason}. Check ${c.tokenEnv} and the identity settings.`});
    }
  }
  return diagnostics;
}
const labels:Record<string,string> = {
  identity:"Signed-in identity", ready:"Screen readiness", object:"Prepared object",
  context:"Active context", objectContext:"Object's owning context",
};

export async function inspectProject(project:UIProject, path:string, signal:AbortSignal,live?:LiveSessions,nonInteractive = false,
  progress?:(message:string)=>void,terminal?:TerminalSession):Promise<Diagnostic[]> {
  const observations = new Map<string,Observation>();
  const diagnostics:Diagnostic[] = [];
  const plans = observationPlan(project);
  const profiles = new Set(plans.flatMap(plan => [plan.rule.subject,...plan.steps.map(step => step.profile)]));
  for (const profile of project.profiles) {
    if (!profiles.has(profile.id) || signal.aborted || (profile.authMode ?? "saved") !== "saved") continue;
    const file = profile.storageState ? await stat(resolve(dirname(path),profile.storageState)).catch(() => undefined) : undefined;
    if (!file?.isFile()) diagnostics.push({level:"blocker",code:"session_file_unavailable",profile:profile.id,
      message:`Profile ${profile.id}. Saved session file is unavailable. Check storageState or capture a new session.`});
  }
  try {
    await collectUI(project,path,plans,obs => observations.set(obs.caseId,obs),signal,"diagnose",live,nonInteractive,progress,terminal);
  } catch (error) {
    if (error instanceof Unavailable && error.code === "manual_login_required")
      diagnostics.push({level:"blocker",code:error.code,message:error.message});
    else if (live && (error instanceof Cancelled || error instanceof Back)) throw error;
    else if (!signal.aborted) diagnostics.push({level:"blocker",code:"diagnostics_incomplete",
      message:"Live checks could not finish. Check that Playwright Chromium is installed and can start."});
  }
  for (const obs of observations.values()) {
    for (const row of obs.uiChecks ?? []) {
      if (!row.diagnostic) continue;
      const {code,detail,profile,element} = row.diagnostic;
      const level = row.outcome === "PASS" ? "info" : "blocker";
      const layer = row.step ? row.layer.slice(("step."+row.step.id+".").length) : row.layer;
      const label = isPageFailure(code) ? "Prepared page or session" :
        labels[layer] ?? (row.group === "permission" ? "Element "+element : "Required condition "+element);
      let explanation = detail ?? row.observed ?? row.reason;
      if (code === "session_unavailable") explanation += " Check the saved session file.";
      if (code === "absent" && row.group === "prerequisite") explanation = "0 matches. Check the element and container.";
      if (code === "absent" && layer === "identity")
        explanation = (detail ? detail+" " : "")+"0 matches for the expected identity. Verify the signed-in account and check the identity locator and container.";
      if (code === "hidden" && level === "blocker")
        explanation = (detail ? detail+" " : "")+"The required evidence is currently hidden.";
      if (code === "text_mismatch") {
        const prefix = element+" text ";
        explanation = (detail ? detail+" " : "")+`expected ${JSON.stringify(row.expected.slice(prefix.length))}, observed ${JSON.stringify(row.observed)}.`;
        if (layer === "identity") explanation += project.profiles.find(p => p.id === profile)?.authMode === "form" ?
          " Check which account the configured environment variables sign in as." :
          " Check the account and capture a new session if necessary.";
      }
      diagnostics.push({level,code,caseId:obs.caseId,profile,element,step:row.step?.id,
        message:`Profile ${profile}${row.step ? ", step "+row.step.id : ""}. ${label}: ${explanation}`});
    }
  }
  if (signal.aborted) diagnostics.push({level:"blocker",code:"interrupted",message:"Readiness diagnostics interrupted."});
  return diagnostics;
}

export async function doctor(path:string, json:boolean, signal:AbortSignal,nonInteractive = false,terminal?:TerminalSession) {
  let diagnostics:Diagnostic[];
  const progress = console.error;
  try {
    progress("Loading project. Checking configuration and credential availability...");
    if (isIntentFile(path)) {
      const intent = await readIntent(path);
      const {mappings} = await readMappings(path);
      projectOverview(path,intent,mappings,progress,"Readiness checks only. Run checks to save permission reports.");
      diagnostics = await inspectProject(intentProject(intent,mappings),path,signal,undefined,nonInteractive,progress,terminal);
    }
    else {
      const raw:unknown = JSON.parse(await readFile(path,"utf8"));
      const project = uiProject.safeParse(raw);
      const apiChecks = typeof raw === "object" && raw !== null && (raw as {schemaVersion?:unknown}).schemaVersion === 4;
      diagnostics = apiChecks
        ? [{level:"blocker",code:"invalid_configuration",message:"Doctor checks UI observation projects only. "+
          "This is a version 4 API check project: use validate or plan to check it, then run."}]
        : project.success
        ? await inspectProject(project.data,path,signal,undefined,nonInteractive,progress,terminal)
        : project.error.issues.map(issue => ({level:"blocker",code:"invalid_configuration",
          message:`${issue.path.join(".") || "Project"}: ${issue.message} Doctor requires a version 3 UI observation project.`}));
    }
  } catch (error) {
    diagnostics = [{level:"blocker",code:"invalid_configuration",message:isIntentFile(path) && error instanceof Error ?
      error.message : "Could not read the project as JSON. Check the file path and syntax."}];
  }
  return readinessOutput(diagnostics,json);
}

export function readinessOutput(diagnostics:Diagnostic[],json:boolean,kind = "ui-readiness") {
  const ready = !diagnostics.some(d => d.level === "blocker");
  if (json) console.log(JSON.stringify({kind,schemaVersion:1,ready,diagnostics},null,2));
  else {
    for (const d of diagnostics) console.log(`[${d.code}] ${d.caseId ? d.caseId+" | " : ""}${d.message}`);
    console.log(ready ? "Readiness checks completed without blockers." : "Readiness checks incomplete or blocked.");
  }
  return ready ? 0 : 2;
}
