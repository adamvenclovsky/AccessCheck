import { compileIntent, isIntentFile } from "./intent.js";
import { Back, Cancelled } from "./onboard-input.js";
import type { LiveSessions } from "./live-sessions.js";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Observation } from "./evaluation.js";
import { collectUI, isPageFailure } from "./ui-observation.js";
import { observationPlan, uiProject, type UIProject } from "./ui-project.js";

type Diagnostic = {
  code:string;
  level:"info" | "blocker";
  message:string;
  caseId?:string;
  profile?:string;
  element?:string;
  step?:string;
};
const labels:Record<string,string> = {
  identity:"Signed-in identity", ready:"Screen readiness", object:"Prepared object",
  context:"Active context", objectContext:"Object's owning context",
};

export async function inspectProject(project:UIProject, path:string, signal:AbortSignal,live?:LiveSessions):Promise<Diagnostic[]> {
  const observations = new Map<string,Observation>();
  const diagnostics:Diagnostic[] = [];
  const plans = observationPlan(project);
  const profiles = new Set(plans.flatMap(plan => [plan.rule.subject,...plan.steps.map(step => step.profile)]));
  for (const profile of project.profiles) {
    if (!profiles.has(profile.id) || signal.aborted || profile.authMode === "manual") continue;
    const file = profile.storageState ? await stat(resolve(dirname(path),profile.storageState)).catch(() => undefined) : undefined;
    if (!file?.isFile()) diagnostics.push({level:"blocker",code:"session_file_unavailable",profile:profile.id,
      message:`Profile ${profile.id}. Saved session file is unavailable. Check storageState or capture a new session.`});
  }
  try {
    await collectUI(project,path,plans,obs => observations.set(obs.caseId,obs),signal,"diagnose",live);
  } catch (error) {
    if (live && (error instanceof Cancelled || error instanceof Back)) throw error;
    if (!signal.aborted) diagnostics.push({level:"blocker",code:"diagnostics_incomplete",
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
        if (layer === "identity") explanation += " Check the account and capture a new session if necessary.";
      }
      diagnostics.push({level,code,caseId:obs.caseId,profile,element,step:row.step?.id,
        message:`Profile ${profile}${row.step ? ", step "+row.step.id : ""}. ${label}: ${explanation}`});
    }
  }
  if (signal.aborted) diagnostics.push({level:"blocker",code:"interrupted",message:"Readiness diagnostics interrupted."});
  return diagnostics;
}

export async function doctor(path:string, json:boolean, signal:AbortSignal) {
  let diagnostics:Diagnostic[];
  try {
    if (isIntentFile(path)) diagnostics = await inspectProject(await compileIntent(path),path,signal);
    else {
      const raw:unknown = JSON.parse(await readFile(path,"utf8"));
      const project = uiProject.safeParse(raw);
      diagnostics = project.success
        ? await inspectProject(project.data,path,signal)
        : project.error.issues.map(issue => ({level:"blocker",code:"invalid_configuration",
          message:`${issue.path.join(".") || "Project"}: ${issue.message} Doctor requires a version 3 UI observation project.`}));
    }
  } catch (error) {
    diagnostics = [{level:"blocker",code:"invalid_configuration",message:isIntentFile(path) && error instanceof Error ?
      error.message : "Could not read the project as JSON. Check the file path and syntax."}];
  }
  const ready = !diagnostics.some(d => d.level === "blocker");
  if (json) console.log(JSON.stringify({kind:"ui-readiness",schemaVersion:1,ready,diagnostics},null,2));
  else {
    for (const d of diagnostics) console.log(`[${d.code}] ${d.caseId ? d.caseId+" | " : ""}${d.message}`);
    console.log(ready ? "Readiness checks completed without blockers." : "Readiness checks incomplete or blocked.");
  }
  return ready ? 0 : 2;
}
