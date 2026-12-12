import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { credentialValue } from "./credentials.js";
import { caseBinding, intentName, intentProfile, mappingReady, type Intent, type IntentMappings } from "./intent.js";

export function unquotePath(input:string) {
  const value = input.trim();
  const first = value[0];
  return value.length > 1 && (first === '"' || first === "'") && value.at(-1) === first
    ? value.slice(1,-1) : value;
}

async function fileInfo(path:string) {
  try { return await stat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

export async function projectInput(input:string) {
  const location = resolve(unquotePath(input));
  const info = await fileInfo(location);
  if (!info?.isDirectory() && (info || extname(location))) return {path:location,folder:dirname(location),directory:false};
  const path = join(location,intentName);
  if (!(await fileInfo(path))?.isFile())
    throw Error(`Could not find checks.yaml in ${location}. To set up this folder, run npm.cmd run ac -- onboard "${location}".`);
  return {path,folder:location,directory:true};
}

export function reportPaths(folder:string) {
  const base = join(folder,"results","run-"+randomUUID());
  return {json:base+".json",html:base+".html"};
}

export function unusedSignInSettings(intent:Intent) {
  const usesForm = Object.values(intent.accounts).some(account => (account.sign_in ?? intent.application.sign_in) === "form");
  return Object.entries(intent.accounts).filter(([,account]) =>
    (account.sign_in ?? intent.application.sign_in) !== "form" && (account.credentials || intent.login && !usesForm))
    .map(([account]) => account);
}

const modeLabels = {
  manual:"manual (you sign in in a visible browser)",
  saved:"saved (AccessCheck tries to restore a saved session)",
  form:"automatic form (AccessCheck fills the mapped sign-in form)",
};

export function projectOverview(path:string,intent:Intent,mappings:IntentMappings,show:(line:string)=>void,reports?:string) {
  const accounts = Object.keys(intent.accounts);
  const used = new Set(intent.checks.map(check => check.account));
  const unused = unusedSignInSettings(intent);
  const workspaceBlocked = intent.checks.filter(check => caseBinding(intent,mappings,check)?.blocked === "workspace");
  const remaining = intent.checks.filter(check => !workspaceBlocked.includes(check));
  const mapped = remaining.filter(check => mappingReady(intent,mappings,check)).length;
  show(`Project: ${intent.name}\nFolder: ${dirname(path)}\nAccounts: ${accounts.length} | Checks: ${intent.sourceCheckCount} | Executable cases: ${intent.checks.length}`);
  show("Sign-in:");
  let hasForm = false;
  let hasLoginMapping = false;
  for (const id of accounts) {
    const profile = intentProfile(intent,mappings,id);
    const mode = profile.authMode ?? "manual";
    show(`  ${id} — ${modeLabels[mode]}${used.has(id) ? "" : " (unused in this plan)"}`);
    if (unused.includes(id))
      show(`    Form sign-in settings are unused for ${id}. Set accounts.${id}.sign_in to form in checks.yaml if you intended automatic login.`);
    if (!profile.form || !used.has(id)) continue;
    hasForm = true;
    hasLoginMapping ||= Boolean(profile.form.bindings);
    const missing = Object.values(profile.form.credentials).filter(name => !credentialValue(name)?.trim());
    show("    Credentials: "+(missing.length ? "missing "+missing.join(", ") : "variables available (sign-in verifies them)"));
  }
  show(`UI mappings: ${mapped} mapped, ${remaining.length-mapped} missing UI mappings, ${workspaceBlocked.length} saved as blocked by workspace mismatch.`);
  show("Login form mapping: "+(!hasForm ? "not needed" : hasLoginMapping ? "available" : "missing"));
  if (reports) show("Reports: "+reports);
}
