import { PickerClosed, retryControlSelection, ruleFor, select } from "./onboard-picker.js";
import { bindingKey, caseBinding, expectedLabels, intentEnvironment, intentName, loginKey, intentProfile, intentProject, intentTemplate,
  mappingName, mappingReady, readIntent, readMappings, scopeKey, sessionKey, workspaceBinding, workspaceBindingKey, type Intent, type IntentMappings } from "./intent.js";
import { inspectLoginForm, missingLoginMapping, unavailableLoginCredentials, type RecoverLoginPage } from "./form-login.js";
import { LiveSessions } from "./live-sessions.js";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { z } from "zod";
import { id } from "./core.js";
import { inspectProject } from "./doctor.js";
import { Back, Cancelled, Prompts, type OnboardIO } from "./onboard-input.js";
import { mapContainer, mapElement } from "./onboard-locators.js";
import { identityRecovery, ReviewIdentity, visualElement, visualIdentity } from "./onboard-visual.js";
import { save, saveText } from "./reporting.js";
import { credentialFileStatus, missingCredentials, reloadProjectCredentials, withProjectCredentials, writeCredentialTemplate } from "./credentials.js";
import { projectOverview, reportPaths, unquotePath, unusedSignInSettings } from "./project-workflow.js";
import { browserContext, checkPage, diagnosticURL, fragmentOnly, identityVisibleOn, identityVisit, isPageFailure, launchUI, navigate, navigationProblem,
  reader, Unavailable, verifyIdentity, visitDetail } from "./ui-observation.js";
import { element, locator, observationPlan, uiProject, uiShape, targetPath, validOrigin, validUIPath, type LoginBindings, type Screen, type UIProject } from "./ui-project.js";

const checks = ["enabled","disabled","notVisible","visible","hidden","absent"] as const;
const behavior = {visible:"Visible",enabled:"Visible and usable",disabled:"Visible but unavailable",
  notVisible:"Not visible to this user",hidden:"Present in the page but hidden",absent:"Not present in the page"};
const explainedBehavior = {visible:"Visible (the control can be seen, regardless of enabled state)",
  enabled:"Visible and usable (the control can be seen and is enabled)",
  disabled:"Visible but unavailable (the control can be seen and is disabled)",
  notVisible:"Not visible to this user (the control is hidden or absent)",
  hidden:"Present but hidden (advanced, an element must exist)",absent:"Absent (advanced, no element may match)"};

export { targetPath } from "./ui-project.js";

function applicationOrigin(input:string) {
  const candidate = /^https?:\/\//iu.test(input) ? input : "https://"+input;
  if (!URL.canParse(candidate)) return;
  const url = new URL(candidate);
  if (url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password && validOrigin(url.origin)) return url.origin;
}
const profileSchema = uiShape.shape.profiles.element;
const draftSchema = z.strictObject({
  version:z.literal(1),
  environment:uiShape.shape.environment,
  profiles:z.array(profileSchema.partial({storageState:true})).max(2),
  landingPath:z.string().optional(),
  target:z.strictObject({path:z.string(),kind:z.enum(["page","item"]).optional(), workspace:z.boolean().optional(),inList:z.boolean().optional(),
    objectText:z.string().min(1).optional(),contextText:z.string().min(1).optional()}).optional(),
  containers:z.array(z.strictObject({id,locator})),
  readyText:z.string().optional(),
  elements:z.array(element),
  operation:id.optional(),
  controlLabel:z.string().optional(),
  controlSource:id.optional(),
  expectations:z.array(z.enum(checks)).max(2),
  prerequisites:z.enum(["simple","advanced"]).optional(),
});
type Draft = z.infer<typeof draftSchema>;
type DraftProfile = Draft["profiles"][number];
type Run = (project:string, json:string, html:string, live:LiveSessions) => Promise<number>;
type IntentAction = {kind:"run"} | {kind:"map";caseId:string} | {kind:"refresh";account:string};
type LaunchBrowser = () => Promise<Browser>;
const candidateName = "advanced-candidate.json";
const projectName = "project.json";
const restored = "fresh restored context";
const original = "original login context";

class ReloadWorkspaceIntent extends Error {
  constructor(readonly intent:Intent) { super("Workspace intent reloaded"); }
}
class LoginFieldsMapped extends Error {}

async function prepareCredentials(prompts:Prompts,folder:string,profiles:DraftProfile[],required:Set<string>,reloaded:(names:Set<string>)=>void) {
  const formProfiles = profiles.filter(profile => profile.form);
  const names = [...new Set(formProfiles.flatMap(profile => Object.values(profile.form!.credentials)))];
  const path = join(folder,"credentials.env");
  prompts.show(`Open ${path} in your editor. Keep it beside checks.yaml. CI can supply the same variables through its environment.`);
  prompts.show("Use single or double quotes around values that contain # or spaces. Do not enter credentials at AccessCheck prompts.");
  for (;;) {
    const affected = formProfiles.filter(profile => unavailableLoginCredentials(profile));
    for (const profile of affected) {
      const required = missingCredentials(profile.form!.credentials);
      prompts.show(`Account ${profile.id} cannot sign in until these variables have values: ${required.join(", ")}.`);
      if (required.some(name => process.env[name] !== undefined))
        prompts.show("An empty process environment variable takes precedence over the file. Set it before launching AccessCheck or unset it in the parent shell and reopen this project.");
    }
    const status = await credentialFileStatus(folder,names);
    const write = !status.exists ? "create" : status.missingNames.length ? "append" : undefined;
    const options = [...(write ? [write] : []),"reload",...(affected.some(profile => required.has(profile.id)) ? [] : ["continue"]),"finish"];
    const action = await prompts.choose("intent.credentials","Prepare credentials for automatic sign-in",options,"finish",true,{
      create:"Create credentials.env with the required variable names",
      append:"Append missing variable names to credentials.env",
      reload:"I have edited credentials.env — reload and check",
      continue:"Return to project setup",
      finish:"Save progress and exit",
    });
    if (action === "finish") return false;
    if (action === "continue") return true;
    try {
      if (action === "create" || action === "append") {
        await writeCredentialTemplate(folder,names,action === "append");
        prompts.show(`Fill in the empty entries in ${path}, save it, then choose reload.`);
      } else {
        reloaded(await reloadProjectCredentials(folder,names));
        if (!formProfiles.some(profile => required.has(profile.id) && unavailableLoginCredentials(profile))) {
          prompts.show("Credentials available for the configured checks; availability alone does not verify sign-in. A local file is optional when the environment supplies the values.");
          return true;
        }
      }
    } catch {
      prompts.show("AccessCheck could not update or reload credentials.env. Check that the file is readable and writable, then try again.");
    }
  }
}

class PreparedFailure extends Unavailable {
  constructor(readonly profile:string, readonly url:string, error:Unavailable) {
    super(error.message,error.code,error.detail);
  }
}

async function exists(path:string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function privateDirectory(input:string) {
  const checkout = await realpath(fileURLToPath(new URL("../",import.meta.url)));
  const directory = resolve(unquotePath(input));
  function inside(path:string) {
    const sub = relative(checkout,path);
    return !sub || (!isAbsolute(sub) && sub !== ".." && !sub.startsWith(".."+sep));
  }
  for (let parent = directory;; parent = resolve(parent,"..")) {
    if (await exists(parent)) {
      if (inside(resolve(await realpath(parent),relative(parent,directory))))
        throw Error("Choose a private directory outside the AccessCheck checkout.");
      break;
    }
    if (parent === resolve(parent,"..")) throw Error("The selected drive or directory is unavailable.");
  }
  await mkdir(directory,{recursive:true,mode:0o700});
  const actual = await realpath(directory);
  if (inside(actual)) throw Error("Choose a private directory outside the AccessCheck checkout.");
  return actual;
}

async function updateFile(path:string, previous:string, content:unknown) {
  const lockPath = path+".lock";
  const lock = await open(lockPath,"wx",0o600).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw Error("Another write holds "+lockPath+". Reopen onboarding after that write completes.");
  });
  try {
    if (!(await exists(path))?.isFile() || await readFile(path,"utf8") !== previous)
      throw Error("The file changed during onboarding. Reopen onboarding to use the latest version of "+path+".");
    const text = JSON.stringify(content,null,2)+"\n";
    await saveText(path,text);
    return text;
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

async function saveIntentMappings(path:string, previous:string|undefined, mappings:IntentMappings) {
  const file = join(dirname(path),mappingName);
  if (previous !== undefined) return updateFile(file,previous,mappings);
  await save(file,mappings,true);
  return readFile(file,"utf8");
}

async function pickIntentLogin(prompts:Prompts,page:Page,profile:DraftProfile,saveBindings:(bindings:LoginBindings)=>Promise<void>,allowSignIn = true) {
  prompts.show("Chromium is open for visual mapping. Select the username or email input, password input and sign-in button on the same page.");
  const bindings = {} as LoginBindings;
  for (const field of ["username","password","submit"] as const) {
    for (;;) {
      const node = await select(prompts,page,`login-${field}`,undefined,undefined,profile.expectedIdentity);
      try {
        const binding = await ruleFor(page,page,node,field === "submit");
        if (!binding) throw new Unavailable(`Could not uniquely map the login ${field}. Select a more specific field.`,"login_mapping_invalid");
        bindings[field] = binding;
        if (field === "submit") await inspectLoginForm(page,profile,bindings);
        break;
      } catch (error) {
        if (field !== "submit" || !(error instanceof Unavailable) ||
            error.code !== "login_mapping_invalid") throw error;
        prompts.show(error.message);
        await retryControlSelection(prompts);
      } finally { await node.dispose(); }
    }
  }
  prompts.signal.throwIfAborted();
  await saveBindings(bindings);
  if (!allowSignIn || unavailableLoginCredentials(profile)) {
    prompts.show("Login fields mapped; credentials still needed. Prepare or reload credentials.env to continue.");
    throw new LoginFieldsMapped();
  }
  const next = await prompts.choose("intent.login.submit",
    `AccessCheck can now fill and submit the form for ${profile.id} using the configured credentials.`,
    ["submit","finish"],"finish",true,{submit:"Sign in with the mapped form",finish:"Save the mapping and exit"});
  if (next === "finish") throw new Cancelled();
  return bindings;
}

export async function recoverIntentLogin(prompts:Prompts,path:string,intent:Intent,
  run:(sessions:LiveSessions)=>Promise<number>,launch:LaunchBrowser = () => launchUI(false)):Promise<number|"menu"> {
  class LeaveSetup extends Error { constructor(readonly destination:"menu"|"finish") { super(); } }
  class ReloadSetup extends Error { constructor(readonly updated:Intent) { super(); } }
  prompts.show("Automatic sign-in is selected, but AccessCheck does not yet know which fields contain the username and password or which button signs you in. Your existing permission-check mappings are preserved.");
  const labels = {map:"Map the sign-in form now",retry:"Retry login setup",menu:"Return to the main menu",finish:"Save and exit",run:"Run the requested checks"};
  try {
    const choice = await prompts.choose("run.login-missing","How would you like to continue?",
      ["map","menu","finish"],"finish",true,labels);
    if (choice !== "map") return choice === "menu" ? "menu" : 0;
    let reloads = 0;
    const navigationSettings = (value:Intent) => JSON.stringify([intentEnvironment(value).baseURL,
      intentEnvironment(value).ignoreHTTPSErrors,value.login?.page,value.login?.timeout_ms]);
    const recoverNavigation:RecoverLoginPage = async (failure,page,available) => {
      prompts.show(failure.detail ?? failure.message);
      if (!page.isClosed()) await page.bringToFront().catch(() => {});
      if (!available.retry) prompts.show("The navigation retry is unavailable or has already been used.");
      const navigationLabels = {...labels,retry:"Retry opening the configured sign-in page",
        reload:"I have edited checks.yaml — reload and retry",recheck:"Recheck the application tab and continue if the login form is visible"};
      for (;;) {
        const action = await prompts.choose("run.login-navigation","Inspect the open application tab if available. How would you like to continue?",
          [...(available.retry ? ["retry"] : []),...(reloads < 2 ? ["reload"] : []),
            ...(available.recheck ? ["recheck"] : []),"menu","finish"],"finish",true,navigationLabels);
        if (action === "retry" || action === "recheck") return action;
        if (action === "reload") {
          let updated:Intent;
          try { updated = await readIntent(path); }
          catch (error) {
            prompts.show(error instanceof Error ? error.message : "Could not read checks.yaml.");
            continue;
          }
          if (navigationSettings(updated) === navigationSettings(intent)) {
            prompts.show("The login address, timeout and HTTPS settings are unchanged. Use the available retry or choose another action.");
            continue;
          }
          if (!updated.checks.some(check => (updated.accounts[check.account]?.sign_in ?? updated.application.sign_in) === "form")) {
            prompts.show("The updated checks no longer use form sign-in. Return to the menu or reopen the project to use the new mode.");
            continue;
          }
          throw new ReloadSetup(updated);
        }
        throw new LeaveSetup(action === "menu" ? "menu" : "finish");
      }
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const environment = intentEnvironment(intent);
      const accounts = [...new Set(intent.checks.map(check => check.account))];
      const {mappings,snapshot} = await readMappings(path);
      const profiles = accounts.map(account => intentProfile(intent,mappings,account));
      const profile = profiles.find(missingLoginMapping) ?? profiles.find(account => account.authMode === "form")!;
      const identity = identityVisit(intentProject(intent,mappings),profile.id);
      let mapped = !missingLoginMapping(profile);
      const sessions = new LiveSessions(prompts,launch);
      try {
        try {
          await sessions.page(environment,profile,page => pickIntentLogin(prompts,page,profile,async bindings => {
            (mappings.loginForms ??= {})[loginKey(intent)] = bindings;
            await saveIntentMappings(path,snapshot,mappings);
            mapped = true;
          }),recoverNavigation,identity &&
            (page => identityVisibleOn(page,new URL(identity.path,environment.baseURL).href,identity.screen,profile.expectedIdentity)));
          const current = await readIntent(path);
          const updated = (await readMappings(path)).mappings;
          if (current.checks.some(check => missingLoginMapping(intentProfile(current,updated,check.account)))) {
            mapped = false;
            throw new Unavailable("The current project is missing a login form mapping. Review any changes to checks.yaml and reopen the project.",
              "login_mapping_missing");
          }
        } catch (error) {
          if (error instanceof LeaveSetup) return error.destination === "menu" ? "menu" : 0;
          if (error instanceof ReloadSetup) {
            intent = error.updated;
            reloads++;
            attempt = -1;
            continue;
          }
          if (prompts.signal.aborted || error instanceof Cancelled || error instanceof Back && !(error instanceof PickerClosed)) throw error;
          prompts.show(error instanceof Unavailable ? error.detail ?? error.message : error instanceof PickerClosed ? error.message :
            "The login mapping could not be completed. Check the browser and whether the project files changed.");
          const canRetry = !attempt && !(error instanceof Unavailable && error.code === "login_unsupported");
          if (error instanceof Unavailable && error.code === "login_unsupported")
            prompts.show("Review the sign-in page and mapping, or use manual sign-in for this flow.");
          else if (canRetry) prompts.show("You can retry login setup once. Your existing permission-check mappings are preserved.");
          else prompts.show("Login setup remains unresolved. Your existing permission-check mappings are preserved.");
          const action = await prompts.choose("run.login-recovery","How would you like to continue?",
            [...(canRetry ? ["retry"] : []),...(mapped && !(error instanceof Unavailable && error.code === "login_unsupported") ? ["run"] : []),"menu","finish"],"finish",true,labels);
          if (action === "retry") continue;
          if (action === "run") return await run(sessions);
          return action === "menu" ? "menu" : 0;
        }
        prompts.show("The sign-in form mapping is saved and available for the requested run.");
        const action = await prompts.choose("run.login-ready","The requested run is ready to start.",
          ["run","menu","finish"],"finish",true,labels);
        if (action === "run") return await run(sessions);
        return action === "menu" ? "menu" : 0;
      } finally { await sessions.close(); }
    }
    return 0;
  } catch (error) {
    if (!(error instanceof Cancelled || error instanceof Back || prompts.signal.aborted)) throw error;
    prompts.show("Login mapping stopped. Previously saved files are preserved.");
    return 0;
  }
}

class Onboarding {
  private readonly live:LiveSessions;
  private mapLogin?: (page:Page,profile:DraftProfile)=>Promise<LoginBindings>;
  private browser?:Browser;
  private draftSnapshot = "";
  private saveIntentProgress?: (draft:Draft)=>Promise<void>;
  private readonly recoveryAttempts = new Set<string>();
  private readonly stop = () => { void this.browser?.close().catch(() => {}); };
  constructor(private readonly prompts:Prompts, private readonly directory:string, private readonly run:Run,
    private readonly launch:LaunchBrowser,private readonly visual:boolean) { this.live = new LiveSessions(prompts,launch); }

  private get signal() { return this.prompts.signal; }
  private get projectPath() { return join(this.directory,projectName); }
  private get draftPath() { return join(this.directory,"onboarding-draft.json"); }

  private async open(environment:UIProject["environment"], storageState?:string) {
    this.signal.throwIfAborted();
    if (!this.browser) {
      try { this.browser = await this.launch(); }
      catch { throw Error("Could not start Chromium. Install it with Playwright and check that this desktop can launch a headed browser."); }
      this.signal.addEventListener("abort",this.stop,{once:true});
    }
    this.signal.throwIfAborted();
    try { return await browserContext(this.browser,environment,storageState && resolve(this.directory,storageState)); }
    catch {
      this.signal.throwIfAborted();
      throw new Unavailable("Browser context could not be opened",storageState ? "session_unavailable" : "browser_unavailable",
        storageState ? "The saved session could not be opened. Check the file or recapture." : "Chromium could not open a fresh context.");
    }
  }

  private async useContext<T>(environment:UIProject["environment"], storageState:string | undefined,
    visit:(page:Page, context:BrowserContext)=>Promise<T>) {
    const context = await this.open(environment,storageState);
    try { return await visit(await context.newPage(),context); }
    finally { await context.close().catch(error => { if (!this.signal.aborted) throw error; }); }
  }

  private async onPreparedPage<T>(environment:UIProject["environment"], profile:DraftProfile, url:string,
    visit:(page:Page)=>Promise<T>) {
    if (profile.authMode === "manual" || profile.authMode === "form") {
      try {
        const page = await this.live.page(environment,profile,this.mapLogin ? page => this.mapLogin!(page,profile) : undefined);
        const verification = profile.authMode === "form" ? "automatic form sign-in" : "manual sign-in window";
        if (profile.form && page.url() === url && new URL(profile.form.page,environment.baseURL).href === url)
          await checkPage(page,url,verification,"not evaluated");
        else await navigate(page,url,verification);
        return await visit(page);
      } catch (error) {
        this.signal.throwIfAborted();
        if (this.live.unavailable(environment,profile))
          throw new PreparedFailure(profile.id,url,new Unavailable("The account window closed","window_closed"));
        if (error instanceof Unavailable) throw new PreparedFailure(profile.id,url,error);
        throw error;
      }
    }
    this.prompts.show("AccessCheck will briefly open a separate window to check your saved sign-in. You do not need to interact with that window.");
    try {
      return await this.useContext(environment,profile.storageState,async page => {
        await navigate(page,url,restored);
        return visit(page);
      });
    } catch (error) {
      if (!(error instanceof Unavailable) || !isPageFailure(error.code)) throw error;
      throw new PreparedFailure(profile.id,url,error.code === "session_unavailable" || error.code === "browser_unavailable" ?
        new Unavailable(error.message,error.code,visitDetail(url,"",restored,error.message,"not evaluated")) : error);
    }
  }

  private async capture(environment:UIProject["environment"], profile:DraftProfile, path?:string, screen?:Screen) {
    const url = new URL(path ?? "/",environment.baseURL).href;
    return this.useContext(environment,undefined,async (page,context) => {
      try { await page.goto(environment.baseURL,{waitUntil:"domcontentloaded",timeout:15000}); }
      catch (error) {
        this.signal.throwIfAborted();
        throw navigationProblem(error,page,environment.baseURL,original);
      }
      this.prompts.show(`This is the interactive sign-in window. It stays open until you confirm completion in the terminal. Sign in as ${profile.expectedIdentity} (${profile.id}) in the browser. Open the application's sign-in page if needed. Enter credentials there and leave the tab open.`);
      await this.prompts.choose("login."+profile.id,"Continue after you have signed in",["done"],undefined,true,{done:"I have signed in"});
      this.signal.throwIfAborted();
      if (path) {
        await navigate(page,url,original);
        if (screen) await verifyIdentity(page,url,screen,profile.expectedIdentity,environment.timeoutMs,this.signal,original);
        this.prompts.show(visitDetail(url,page.url(),original,"prepared page verified",screen ? "verified" : "not evaluated"));
      }
      const state = await context.storageState({indexedDB:true}).catch(() => {
        this.signal.throwIfAborted();
        const reason = "Browser session could not be captured";
        throw new Unavailable(reason,"session_capture_failed",visitDetail(path ? url : page.url(),page.url(),original,
          reason,screen ? "verified" : "not evaluated"));
      });
      this.signal.throwIfAborted();
      return {state,landingPath:targetPath(page.url(),environment.baseURL)};
    });
  }

  private async recapture(environment:UIProject["environment"], profile:DraftProfile, path?:string, screen?:Screen, draft?:Draft) {
    let url = new URL(path ?? "/",environment.baseURL).href;
    const file = `session-${profile.id}-${randomUUID()}.json`;
    try {
      const {state} = await this.capture(environment,profile,path,screen);
      this.signal.throwIfAborted();
      await save(join(this.directory,file),state,true);
    } catch (error) {
      if (error instanceof Unavailable) throw new PreparedFailure(profile.id,url,error);
      throw error;
    }
    if (!path) return file;
    const candidate = {...profile,storageState:file};
    const verify = () => this.onPreparedPage(environment,candidate,url,async page => {
      if (screen) await verifyIdentity(page,url,screen,profile.expectedIdentity,environment.timeoutMs,this.signal,restored);
      this.prompts.show(visitDetail(url,page.url(),restored,"prepared page verified",screen ? "verified" : "not evaluated"));
    });
    try {
      try { await verify(); }
      catch (error) {
        if (!(error instanceof PreparedFailure) || error.code !== "fragment_changed" || !draft?.target || draft.target.path !== path) throw error;
        this.showPreparedFailure(error);
        this.prompts.show("The login tab passed. The restored tab changed only the fragment before identity verification. Inspect the newly captured session.");
        const accepted = await this.inspectFragment(draft,error,candidate);
        if (!accepted) throw new Cancelled();
        url = new URL(accepted,environment.baseURL).href;
        await verify();
        draft.target.path = accepted;
      }
      return file;
    } catch (error) {
      await unlink(join(this.directory,file));
      this.signal.throwIfAborted();
      if (error instanceof Unavailable) {
        if (error.code === "fragment_changed") this.prompts.show("The restored address differs only after #. Authentication remains unverified.");
        else this.prompts.show("The prepared page worked in the original login context, but verification failed in the fresh restored context. The captured session did not reproduce the original visit. The specific cause is unresolved.");
        throw new PreparedFailure(profile.id,url,error);
      }
      throw error;
    }
  }

  private async refreshFile(path:string) {
    if (!(await exists(path))?.isFile()) throw Error("The configuration path must be a regular file.");
    const before = await readFile(path,"utf8");
    const raw = JSON.parse(before);
    const project = uiProject.safeParse(raw);
    if (!project.success) throw Error("An existing project.json was found. Use validate and edit it directly. Onboarding can refresh sessions in valid version 3 projects.");
    const profileId = await this.prompts.choose("existing.profile","Which profile needs a new session?",project.data.profiles.map(p => p.id));
    const visit = identityVisit(project.data,profileId);
    if (!visit) throw Error("This profile is unused by the selected suite. Select a scenario or prerequisite that uses it before refreshing here.");
    const profile = project.data.profiles.find(p => p.id === profileId)!;
    if (profile.authMode === "manual" || profile.authMode === "form") {
      this.prompts.show(`Account ${profile.expectedIdentity} signs in at the start of doctor or run. Open the saved project with either command in PowerShell.`);
      return 0;
    }
    let storageState:string;
    try { storageState = await this.recapture(project.data.environment,profile,visit.path,visit.screen); }
    catch (error) {
      if (!(error instanceof PreparedFailure)) throw error;
      this.showPreparedFailure(error);
      this.prompts.show("Session replacement is unresolved. Review the prepared address or check access in the browser. The saved project and session reference are preserved.");
      return 2;
    }
    if (await this.prompts.choose("existing.save","Update the configuration to use the verified session?",["update","finish"],"finish") === "finish") return 0;
    const replacement = raw.profiles.find((p:DraftProfile) => p.id === profileId);
    replacement.storageState = storageState;
    uiProject.parse(raw);
    this.signal.throwIfAborted();
    await updateFile(path,before,raw);
    this.prompts.show("Updated the session reference in "+path+".");
    return 0;
  }

  private async existing() {
    this.prompts.show("Found an existing project. You can refresh a session in a valid version 3 project. Edit scenarios and advanced settings in JSON.");
    if (await this.prompts.choose("existing","Resume with session replacement or finish?",["refresh","finish"],"finish") === "finish") return 0;
    return this.refreshFile(this.projectPath);
  }

  private async enterEnvironment(current?:UIProject["environment"]) {
    return this.prompts.form(async () => {
      const name = await this.prompts.ask("name","Give this check a short project name, for example reading-room",current?.id,
        v => id.safeParse(v).success,"Use letters, digits, dots, underscores or hyphens, for example reading-room.");
      let baseURL:string;
      for (;;) {
        const input = await this.prompts.ask("origin","Application site address, for example https://reading-room.example",
          current?.baseURL,value => Boolean(applicationOrigin(value)),
          "Enter just the site, for example https://reading-room.example or http://127.0.0.1:4175. Leave out the page path.");
        baseURL = applicationOrigin(input)!;
        if (/^https?:\/\//iu.test(input) || await this.prompts.choose("origin.confirm",`Use ${baseURL} as the application site?`,
          ["confirm","revise"]) === "confirm") break;
      }
      const tls = await this.prompts.choose("tls","Has your team told you to allow an untrusted HTTPS certificate for this test site?",
        ["yes","no"],current?.ignoreHTTPSErrors ? "yes" : "no");
      return {id:name,target:"browser-observation" as const,baseURL,ignoreHTTPSErrors:tls === "yes",timeoutMs:current?.timeoutMs ?? 3000};
    });
  }

  private async loadDraft():Promise<Draft> {
    if (await exists(this.draftPath)) {
      if (!(await exists(this.draftPath))?.isFile()) throw Error("The existing draft path must be a regular file.");
      this.draftSnapshot = await readFile(this.draftPath,"utf8");
      const draft = draftSchema.parse(JSON.parse(this.draftSnapshot));
      if (!this.visual && draft.target?.kind)
        throw Error("This draft uses visual selection. Resume it with npm.cmd run onboard.");
      if (!validOrigin(draft.environment.baseURL) || (draft.target && !validUIPath(draft.target.path,draft.environment.baseURL)) ||
          (draft.landingPath && !validUIPath(draft.landingPath,draft.environment.baseURL)))
        throw Error("The draft has an invalid origin or target path.");
      this.draftSummary(draft);
      const action = await this.prompts.choose("resume","Found saved answers. Continue or correct an earlier answer?",
        ["resume","edit","finish"],"resume");
      if (action === "finish") throw new Cancelled();
      if (action === "edit") {
        await this.recover(draft);
      }
      return draft;
    }
    this.prompts.show("B. Set up the application site");
    const draft:Draft = {
      version:1,environment:await this.enterEnvironment(),
      profiles:[],containers:[],elements:[],expectations:[],
    };
    this.draftSnapshot = JSON.stringify(draft,null,2)+"\n";
    await saveText(this.draftPath,this.draftSnapshot,true);
    this.prompts.show("Draft saved in "+this.directory);
    return draft;
  }

  private async checkpoint(draft:Draft) {
    if (this.saveIntentProgress) return this.saveIntentProgress(draft);
    this.signal.throwIfAborted();
    this.draftSnapshot = await updateFile(this.draftPath,this.draftSnapshot,draft);
  }

  private async enterTarget(draft:Draft) {
    this.prompts.show("D. Open the page to check");
    const previous = draft.target;
    const account = draft.profiles[0];
    if (!account || !account.storageState && account.authMode !== "manual") throw new Back();
    const review = async (page:Page) => {
      const url = new URL(previous?.path ?? draft.landingPath ?? "/",draft.environment.baseURL).href;
      try { await page.goto(url,{timeout:15000,waitUntil:"domcontentloaded"}); }
      catch {
        this.signal.throwIfAborted();
        this.prompts.show(visitDetail(url,page.url(),restored,"page could not be opened for review","not evaluated"));
      }
      this.prompts.show("In the same browser tab, open an existing document, record or other item. Find the page with the button or link you want to check. Leave the tab open.");
      return this.prompts.form(async () => {
        const mode = await this.prompts.choose("target.page","Use the page currently open in the browser or paste its address?",
          ["current","address"],"current",true,{current:"Use the current page in Chromium",address:"Enter a page address"});
        let path = mode === "current" ? targetPath(page.url(),draft.environment.baseURL) : undefined;
        if (!path) {
          if (mode === "current") this.prompts.show("Open a stable item page on the application site, or enter its address here. Sign-in callbacks cannot be used as targets.");
          const previousAddress = previous && !/[?#]/u.test(previous.path) ? previous.path : undefined;
          const input = await this.prompts.ask("target.path","Item page address, for example /documents/7",previousAddress,
            value => Boolean(targetPath(value,draft.environment.baseURL)),
            "Use the same application site. For example, enter /documents/7 or its full address on that site.");
          path = targetPath(input,draft.environment.baseURL)!;
        }
        this.prompts.show(`You are preparing a check on ${diagnosticURL(new URL(path,draft.environment.baseURL).href)}. Use the page containing the control you want to test.`);
        if (this.visual) {
          const samePage = previous?.path === path;
          const kind = await this.prompts.choose("target.kind","What does the control belong to?",["page","item"],previous?.kind ?? (previous?.objectText ? "item" : "page"),true,
            {page:"This page (for example Create document on the document list)",item:"One particular item (for example Archive for document D-7)"});
          const inList = kind === "item" && await this.prompts.choose("target.layout","How is this item shown?",["detail","list"],
            previous?.inList ? "list" : "detail",true,{detail:"On its own page",list:"In a list or grid with other items"}) === "list";
          const workspace = await this.prompts.choose("target.workspace","Does this check require a particular workspace, team or organization?",
            ["yes","no"],previous?.workspace || previous?.contextText ? "yes" : "no",true,
            {yes:"Yes, select the active workspace name",no:"No, skip the workspace check"}) === "yes";
          return {path,kind,inList,workspace,objectText:kind === "item" && samePage ? previous.objectText : undefined,
            contextText:workspace && samePage ? previous.contextText : undefined};
        }
        const objectText = await this.prompts.ask("target.object","What short name or number on the page identifies this item, for example D-7?",
          previous?.path === path ? previous.objectText : undefined,undefined,"Copy a visible name or number, for example D-7.");
        const usesContext = await this.prompts.choose("target.context","Does this check require a specific workspace, team or organization?",
          ["yes","no"],previous?.contextText ? "yes" : "no");
        const contextText = usesContext === "yes" ? await this.prompts.ask("target.contextText",
          "What workspace name is visible on the page?",previous?.contextText) : undefined;
        return {path,objectText,contextText};
      });
    };
    const next = account.authMode === "manual" ? await review(await this.live.page(draft.environment,account)) :
      await this.useContext(draft.environment,account.storageState,review);
    if (previous?.path !== next.path) {
      this.clearMapping(draft,this.visual);
      if (previous) draft.expectations = [];
    }
    else {
      const itemChanged = (previous.kind ?? "item") !== (next.kind ?? "item") || previous.objectText !== next.objectText;
      draft.elements = draft.elements.filter(e =>
        (!itemChanged || e.id !== "object" && (e.id !== "control" || e.within !== "item-row")) &&
        (!("inList" in next) || Boolean(previous.inList) === next.inList || e.id !== "control") &&
        (e.id !== "context" || previous.contextText === next.contextText));
    }
    draft.target = next;
    await this.checkpoint(draft);
  }

  private async enterExpectations(draft:Draft, revise = false) {
    for (const [index,profile] of draft.profiles.entries()) {
      if (!revise && draft.expectations[index]) continue;
      draft.expectations[index] = await this.prompts.choose("expectation."+profile.id,
        `What should ${profile.expectedIdentity} see for ${draft.controlLabel ?? draft.operation}? Use your test requirement.`,
        checks,draft.expectations[index],true,explainedBehavior);
      await this.checkpoint(draft);
    }
  }

  private clearMapping(draft:Draft,keepAccount = false) {
    delete draft.readyText;
    draft.containers = draft.containers.filter(c => keepAccount && c.id === "account");
    draft.elements = draft.elements.filter(e => keepAccount && e.id === "identity");
  }

  private mode(account:string,current:"manual"|"saved" = "saved") {
    return this.prompts.choose("auth.mode","How should "+account+" sign in?",["saved","manual"] as const,current,true,{
      saved:"Reuse saved sign-in. Verify a saved session in a new window. Supports unattended checks while valid.",
      manual:"Sign in manually for each run. Keep one window for this account throughout setup and checks."});
  }

  private async enterAccount(draft:Draft,index:number,edit = false) {
    const previous = draft.profiles[index];
    if (!previous || edit) {
      draft.profiles[index] = await this.prompts.form(async () => {
        const other = draft.profiles[1-index];
        const name = await this.prompts.ask("profile."+index,"Give this test account a nickname",previous?.id ?? (index ? "reader" : "editor"),
          value => id.safeParse(value).success && other?.id !== value,"Use a different short name, for example reader.");
        const expectedIdentity = await this.prompts.ask("identity."+index,"What name or account ID does the application show when this person is signed in?",
          previous?.expectedIdentity,value => Boolean(value) && other?.expectedIdentity !== value,"Enter the visible name for this account, for example Morgan Vale.");
        const authMode = await this.mode(name,previous?.authMode === "form" ? undefined : previous?.authMode);
        return {id:name,expectedIdentity,authMode,storageState:previous?.expectedIdentity === expectedIdentity ? previous.storageState : undefined};
      });
      if (index === 0 && previous && previous.expectedIdentity !== draft.profiles[index].expectedIdentity) {
        if (this.visual) draft.elements = draft.elements.filter(element => element.id !== "identity");
        else this.clearMapping(draft);
      }
      await this.checkpoint(draft);
    }
    const profile = draft.profiles[index]!;
    if (edit) return;
    if (profile.authMode === "manual") {
      try {
        const page = await this.live.page(draft.environment,profile);
        if (index && draft.target && draft.elements.some(e => e.id === "identity")) {
          const url = new URL(draft.target.path,draft.environment.baseURL).href;
          await navigate(page,url,"manual sign-in window");
          await verifyIdentity(page,url,this.screen(draft),profile.expectedIdentity,draft.environment.timeoutMs,this.signal,"manual sign-in window");
        }
        if (!index && !draft.target) draft.landingPath = targetPath(page.url(),draft.environment.baseURL);
      } catch (error) {
        if (error instanceof Unavailable) throw new PreparedFailure(profile.id,new URL(draft.target?.path ?? "/",draft.environment.baseURL).href,error);
        throw error;
      }
      return;
    }
    if (profile.storageState) return;
    if (index === 0) {
      const file = `session-${profile.id}-${randomUUID()}.json`;
      const {state,landingPath} = await this.capture(draft.environment,profile).catch(error => {
        if (error instanceof Unavailable) throw new PreparedFailure(profile.id,new URL("/",draft.environment.baseURL).href,error);
        throw error;
      });
      await save(join(this.directory,file),state,true);
      draft.landingPath = landingPath;
      profile.storageState = file;
    } else {
      profile.storageState = await this.recapture(draft.environment,profile,draft.target!.path,this.screen(draft),draft);
    }
    await this.checkpoint(draft);
  }

  private async enterControl(draft:Draft) {
    const previous = draft.operation;
    draft.operation = await this.prompts.ask("control.id","Which button, link or other element do you want to check? Give it a short report name, for example Archive",
      previous,v => id.safeParse(v).success && !["identity","ready","object","context"].includes(v),
      "Use a short name without spaces, for example archiveDocument.");
    if (previous !== draft.operation) {
      draft.elements = draft.elements.filter(e => e.id !== "control");
      draft.expectations = [];
      await this.checkpoint(draft);
    }
  }

  private async describeControl(draft:Draft) {
    const previous = draft.controlLabel;
    draft.controlLabel = await this.prompts.ask("control.description","Which control do you want to check? Example: Create document",
      previous,value => Boolean(value) && value.length <= 80,"Use a short visible name or description, up to 80 characters.");
    if (previous !== draft.controlLabel) {
      draft.elements = draft.elements.filter(element => element.id !== "control");
      draft.expectations = [];
      await this.checkpoint(draft);
    }
  }

  private screen(draft:Draft):Screen {
    return {id:"target",containers:draft.containers,elements:draft.elements,identity:"identity",ready:"ready",readyText:draft.readyText,
      object:draft.target?.kind === "page" ? undefined : "object",context:draft.target?.contextText ? "context" : undefined};
  }

  private async keepSelection(draft:Draft,mapping:Awaited<ReturnType<typeof visualIdentity>>,source?:string) {
    const {container,element,text} = mapping;
    if (element.id === "ready") draft.readyText = text;
    if (this.saveIntentProgress && element.id === "object") {
      const expected = draft.target?.objectText;
      if (expected !== text) {
        this.prompts.show(`Select the ${element.id === "object" ? "item" : "workspace"} named ${expected} in the YAML.`);
        throw new Unavailable("The selected item differs from the YAML expectation.","item_mismatch");
      }
    }
    if (container) draft.containers = [...draft.containers.filter(c => c.id !== container.id),container];
    draft.elements = [...draft.elements.filter(e => e.id !== element.id),element];
    if (element.id === "object") draft.target!.objectText = text;
    if (element.id === "context" && !this.saveIntentProgress) draft.target!.contextText = text;
    if (element.id === "control") {
      const reportName = draft.controlLabel?.replace(/[^a-z0-9._-]+/giu,"-").replace(/^[^a-z\d]+/iu,"");
      draft.operation = reportName && !["identity","ready","object","context"].includes(reportName) ? reportName : "selected-control";
      draft.controlSource = source;
      draft.expectations = [];
    }
    await this.checkpoint(draft);
  }

  private async checkWorkspace(page:Page,draft:Draft,profile:DraftProfile,url:string,reload:()=>Promise<Intent>) {
    const expected = draft.target!.contextText!;
    const screen = this.screen(draft);
    for (;;) {
      const element = await reader(page,screen,profile.expectedIdentity)("context");
      if (!element || !await element.isVisible())
        throw new Unavailable("The mapped workspace indicator is missing or hidden.","workspace_mapping_unavailable");
      const observed = (await element.innerText({timeout:1000})).trim();
      if (observed === expected) return true;
      this.prompts.show(`Workspace does not match this check.
Expected in checks.yaml: ${expected}
Observed on the page: ${observed}
The selected element was found, but its value differs.
Check the YAML expectation or the application's active workspace.`);
      for (;;) {
        const action = await this.prompts.choose("workspace.mismatch","How would you like to continue?",
          ["reload","application","block","finish"],"finish",true,{
            reload:"I have edited the YAML \u2014 reload and validate",
            application:"Return to application to correct the workspace",
            block:"Keep the expectation and continue with this case blocked",
            finish:"Save progress and exit",
          });
        if (action === "finish") throw new Cancelled();
        if (action === "block") return false;
        if (action === "reload") {
          let updated:Intent;
          try { updated = await reload(); }
          catch (error) {
            this.prompts.show(error instanceof Error ? error.message : "Could not read checks.yaml. Save the file and try again.");
            continue;
          }
          throw new ReloadWorkspaceIntent(updated);
        }
        await page.bringToFront();
        await this.prompts.choose("workspace.recheck","Correct the workspace in the application, then return here to recheck this page.",
          ["recheck"],"recheck",true,{recheck:"Recheck workspace"});
        await verifyIdentity(page,url,screen,profile.expectedIdentity,draft.environment.timeoutMs,this.signal,
          profile.authMode === "manual" ? "manual sign-in window" : restored);
        break;
      }
    }
  }

  private async mapVisual(draft:Draft,profile:DraftProfile, alternatives?:DraftProfile[],reload?:()=>Promise<Intent>) {
    this.prompts.show("AccessCheck uses a visible Chromium window to map UI elements.");
    const target = draft.target!;
    const url = new URL(target.path,draft.environment.baseURL).href;
    const verification = profile.authMode === "form" ? "automatic form sign-in" :
      profile.authMode === "manual" ? "manual sign-in window" : restored;
    const ready = await this.onPreparedPage(draft.environment,profile,url,async page => {
      this.prompts.show(`You are preparing a check on ${diagnosticURL(url)}. Use the page containing the control you want to test.`);
      if (!draft.elements.some(e => e.id === "identity"))
        await this.keepSelection(draft,await visualIdentity(this.prompts,page,profile.expectedIdentity));
      try { await verifyIdentity(page,url,this.screen(draft),profile.expectedIdentity,draft.environment.timeoutMs,this.signal,verification); }
      catch (error) {
        this.signal.throwIfAborted();
        if (!(error instanceof Unavailable) || isPageFailure(error.code) ||
            (profile.authMode === "manual" || profile.authMode === "form") && error.code === "text_mismatch") throw error;
        const explanation = error.code === "container_ambiguous" || error.code === "element_ambiguous" ?
          "It now matches more than one place." : error.code === "text_mismatch" ?
            "The selected area shows a different signed-in name." : "The name or its surrounding area is missing or hidden.";
        this.prompts.show("The saved account selection could not be verified after reopening this page. "+explanation);
        this.prompts.show(`[${error.code}] ${error.detail ?? error.message}`);
        await identityRecovery(this.prompts,false,error.code === "text_mismatch");
        await this.keepSelection(draft,await visualIdentity(this.prompts,page,profile.expectedIdentity));
        await verifyIdentity(page,url,this.screen(draft),profile.expectedIdentity,draft.environment.timeoutMs,this.signal,verification);
      }
      if (profile.authMode === "form") {
        this.live.markVerified(draft.environment,profile);
        this.prompts.show(`Signed-in identity verified for ${profile.id}; continuing with UI mapping.`);
      }
      const tasks = ["ready",...(target.workspace || target.contextText ? ["context" as const] : []),
        ...(target.kind !== "page" ? ["object" as const] : [])] as const;
      for (const task of tasks) {
        if (alternatives && draft.elements.some(e => e.id === task)) {
          const selected = await reader(page,this.screen(draft),profile.expectedIdentity)(task).catch(() => undefined);
          const expected = task === "context" ? target.contextText : task === "object" ? target.objectText : draft.readyText;
          if (!selected || !await selected.isVisible() || task !== "context" && expected !== undefined && (await selected.innerText({timeout:1000})).trim() !== expected)
            draft.elements = draft.elements.filter(e => e.id !== task);
        }
        if (!draft.elements.some(e => e.id === task)) {
          await this.keepSelection(draft,await visualElement(this.prompts,page,task,this.screen(draft),profile.expectedIdentity));
        }
        if (task === "context" && reload && !await this.checkWorkspace(page,draft,profile,url,reload)) return false;
      }
      if (draft.elements.some(e => e.id === "control")) return;
      if (!draft.controlLabel) await this.describeControl(draft);
      const otherName = alternatives?.length ? "another configured account" : draft.profiles[1]?.expectedIdentity;
      const source = await this.prompts.choose("control.source",
        `You are currently using ${profile.expectedIdentity}. Can you see ${draft.controlLabel} on this page? A greyed-out or disabled control still counts as visible.`,
        ["here","other","back-step"],"here",true,
        {here:`Yes: select it using ${profile.expectedIdentity}`,
          other:otherName ? `No: use ${otherName} if that account can see it` :
            (alternatives ? "No: explain how to add a mapping account to the YAML" : "No: add another account in the next step to select it"), "back-step":"Go back"});
      if (source === "back-step") throw new Back();
      if (source === "here")
        await this.keepSelection(draft,await visualElement(this.prompts,page,"control",this.screen(draft),profile.expectedIdentity,target.objectText,target.inList,draft.controlLabel),profile.id);
    });
    if (ready === false) return false;
    if (!draft.elements.some(e => e.id === "control")) {
      if (alternatives && !alternatives.length) {
        this.prompts.show("Add an account that can see the control under accounts in your YAML, then resume. The tested expectation stays with the original account.");
        throw new Cancelled();
      }
      const mappingAccount = alternatives ? await this.prompts.choose("control.mapping-account",
        "Choose an account that can see the control. This supplies the mapping only.",alternatives.map(p => p.id)) : undefined;
      let other = alternatives ? alternatives.find(p => p.id === mappingAccount)! : undefined;
      if (other) await this.prepareIntentAccount(draft,other);
      else { await this.enterAccount(draft,1); other = draft.profiles[1]!; }
      await this.onPreparedPage(draft.environment,other,url,async page => {
        const verification = other.authMode === "form" ? "automatic form sign-in" :
          other.authMode === "manual" ? "manual sign-in window" : restored;
        const screen = this.screen(draft);
        try {
          await verifyIdentity(page,url,screen,other.expectedIdentity,draft.environment.timeoutMs,this.signal,verification);
        } catch (error) {
          if (!alternatives || !(error instanceof Unavailable) || isPageFailure(error.code) || error.code === "text_mismatch") throw error;
          this.prompts.show("Select the signed-in name for the mapping account. The tested account keeps its own identity mapping.");
          const identity = await visualIdentity(this.prompts,page,other.expectedIdentity);
          const sourceScreen = {...screen,elements:screen.elements.map(e => e.id === screen.identity ? identity.element : e),
            containers:identity.container ? [...screen.containers.filter(c => c.id !== identity.container!.id),identity.container] : screen.containers};
          await verifyIdentity(page,url,sourceScreen,other.expectedIdentity,draft.environment.timeoutMs,this.signal,verification);
        }
        if (alternatives) {
          const read = reader(page,screen,other.expectedIdentity);
          for (const [task,expected] of [["context",target.contextText],["object",target.objectText]] as const) {
            if (!expected) continue;
            const found = await read(task).catch(() => undefined);
            if (found && await found.isVisible() && (await found.innerText()).trim() === expected) continue;
            this.prompts.show(`Confirm ${expected} in the mapping account's page before selecting the control.`);
            const selected = await visualElement(this.prompts,page,task,screen,other.expectedIdentity);
            if (selected.text !== expected) throw new Unavailable(`The mapping account must show ${expected}.`);
          }
        }
        this.prompts.show(`You are currently using ${other.expectedIdentity} to select ${draft.controlLabel}.`);
        await this.keepSelection(draft,await visualElement(this.prompts,page,"control",this.screen(draft),other.expectedIdentity,target.objectText,target.inList,draft.controlLabel),other.id);
      });
    }
    return true;
  }

  private async map(draft:Draft, profile:DraftProfile) {
    const url = new URL(draft.target!.path,draft.environment.baseURL).href;
    await this.onPreparedPage(draft.environment,profile,url,async page => {
      this.prompts.show(`You are preparing a check on ${diagnosticURL(url)}. Use the page containing the control you want to test.`);
      for (const [key,message] of [["account","Map a visible region containing the signed-in identity."],
        ["detail","Choose the part of the page showing the item and its controls, such as the main content area."]]) {
        if (draft.containers.some(c => c.id === key)) continue;
        const locator = await mapContainer(this.prompts,page,key!,message!);
        draft.containers.push({id:key!,locator});
        await this.checkpoint(draft);
      }
      const fields = [
        {key:"identity",scope:"account",message:"We need to find the signed-in account name in the account area. Finding the same text elsewhere on the page is not enough."},
        {key:"ready",scope:"detail",message:"What heading or text appears when the item page has finished loading? This tells AccessCheck when to start checking."},
        {key:"object",scope:"detail",message:`Find the place where the page shows the item's name or number (${draft.target!.objectText}).`},
        ...(draft.target!.contextText ? [{key:"context",scope:"account",message:"Map the active workspace or context indicator."}] : []),
        {key:"control",scope:"detail",message:`Map the ${draft.operation} control. AccessCheck will only observe it.`},
      ];
      for (const {key,scope,message} of fields) {
        if (!draft.elements.some(e => e.id === key && (key !== "identity" || e.within === "account"))) {
          const element = await mapElement(this.prompts,page,this.screen(draft),key,profile.expectedIdentity,message,
            {defaultScope:scope,allowAbsent:key === "control",requireVisible:key !== "control"});
          draft.elements = [...draft.elements.filter(e => e.id !== key),element];
          await this.checkpoint(draft);
        }
        if (key === "identity")
          await verifyIdentity(page,url,this.screen(draft),profile.expectedIdentity,draft.environment.timeoutMs,this.signal,profile.authMode === "manual" ? "manual sign-in window" : restored);
        if (key === "object" || key === "context") {
          const found = await reader(page,this.screen(draft),profile.expectedIdentity)(key);
          const expected = key === "object" ? draft.target!.objectText : draft.target!.contextText;
          if (!found || !await found.isVisible() || (await found.innerText({timeout:1000})).trim() !== expected)
            throw new Unavailable("Check the item or workspace answer","evidence_mismatch",
              `The selected ${key === "object" ? "item identifier" : "workspace"} does not show the value you entered. Review the page and item answers or choose a different element.`);
        }
      }
    });
  }

  private build(draft:Draft) {
    const target = draft.target!;
    const screen = this.screen(draft);
    screen.elements = screen.elements.map(e => e.id === "control" ? {...e,id:draft.operation!} : e);
    const scenarios = draft.profiles.map((profile,i) => ({
      id:profile.id+"-check",profile:profile.id,fixture:"prepared",mode:"observe",operation:draft.operation,
      assertions:[{element:draft.operation,check:draft.expectations[i]}],
    }));
    return uiProject.parse({schemaVersion:3,environment:draft.environment,profiles:draft.profiles,screens:[screen],
      fixtures:[{id:"prepared",screen:"target",path:target.path,objectText:target.objectText,contextText:target.contextText,
        scope:target.kind === "page" ? "page" : undefined,preconditions:[]}],scenarios,suite:scenarios.map(x => x.id)});
  }

  private async recover(draft:Draft) {
    const options = ["environment",...(draft.profiles.length ? ["accounts","authentication"] : []),
      ...(draft.profiles[0]?.storageState || draft.profiles[0]?.authMode === "manual" ? ["target","refresh"] : []),
      ...(draft.containers.length ? ["remap"] : []),...(draft.target ? ["control"] : []),
      ...(draft.operation && draft.profiles.length === 2 ? ["expectations"] : []),"finish"] as const;
    switch (await this.prompts.choose("recovery","Which earlier answer would you like to review?",options,"finish",true,
      {environment:"Application site and HTTPS",accounts:"Test account names",authentication:"Change how accounts sign in",target:"Page, item identifier and workspace",
        refresh:"Sign in again",remap:"How an element is found",control:"Button, link or other element to check",
        expectations:"Expected behavior",finish:"Save progress and exit"})) {
      case "finish": throw new Cancelled();
      case "environment": {
        const next = await this.enterEnvironment(draft.environment);
        if (next.baseURL !== draft.environment.baseURL) {
          draft.profiles.forEach(p => { delete p.storageState; });
          delete draft.target;
          delete draft.landingPath;
          this.clearMapping(draft);
        }
        draft.environment = next;
        await this.checkpoint(draft);
        break;
      }
      case "authentication": {
        for (const profile of draft.profiles) profile.authMode = await this.mode(profile.expectedIdentity,profile.authMode === "form" ? undefined : profile.authMode);
        const candidate = join(this.directory,candidateName);
        if (draft.prerequisites === "advanced" && await exists(candidate)) {
          const before = await readFile(candidate,"utf8");
          const raw = JSON.parse(before);
          for (const profile of raw.profiles) {
            const updated = draft.profiles.find(p => p.id === profile.id);
            if (updated) profile.authMode = updated.authMode;
          }
          await updateFile(candidate,before,raw);
        }
        await this.checkpoint(draft);
        break;
      }
      case "accounts": {
        const account = await this.prompts.choose("edit.account","Which test account?",draft.profiles.map(p => p.id));
        await this.enterAccount(draft,draft.profiles.findIndex(p => p.id === account),true);
        break;
      }
      case "control":
        if (this.visual) await this.describeControl(draft);
        else await this.enterControl(draft);
        break;
      case "target": {
        await this.enterTarget(draft);
        break;
      }
      case "expectations": {
        await this.enterExpectations(draft,true);
        break;
      }
      case "remap": {
        const selection = await this.prompts.choose("recovery.mapping","What would you like to select again?",
          [...(this.visual ? [] : draft.containers.map(item => item.id)),...draft.elements.map(item => item.id),"finish"],"finish",true,
          {identity:"Signed-in account name",ready:"Page loaded marker",object:"Item name or number",context:"Active workspace",
            control:"Button, link or field to check",finish:"Save progress and exit"});
        if (selection === "finish") throw new Cancelled();
        draft.elements = draft.elements.filter(e => e.id !== selection && e.within !== selection);
        draft.containers = draft.containers.filter(c => c.id !== selection);
        if (this.visual && selection === "object") {
          draft.elements = draft.elements.filter(e => e.id !== "control" || e.within !== "item-row");
          delete draft.target?.objectText;
        }
        if (selection === "control") draft.expectations = [];
        await this.checkpoint(draft);
        break;
      }
      case "refresh": {
        const name = await this.prompts.choose("recovery.profile","Which account should sign in again?",draft.profiles.map(p => p.id));
        const profile = draft.profiles.find(p => p.id === name)!;
        try { await this.replaceSession(draft,profile,draft.target?.path ?? draft.landingPath); }
        catch (error) {
          if (!(error instanceof PreparedFailure)) throw error;
          this.recoveryAttempts.add(JSON.stringify([error.profile,error.url,"refresh"]));
          await this.recoverPrepared(draft,error);
        }
        break;
      }
    }
  }

  private async replaceSession(draft:Draft,profile:DraftProfile,path?:string) {
    if (profile.authMode === "manual") {
      await this.live.discard(draft.environment,profile);
      await this.live.page(draft.environment,profile);
      return;
    }
    if (!path) {
      this.prompts.show("Choose a target page before replacing the saved session.");
      throw new Back();
    }
    profile.storageState = await this.recapture(draft.environment,profile,path,
      draft.elements.some(e => e.id === "identity") ? this.screen(draft) : undefined,draft);
    await this.checkpoint(draft);
  }

  private showPreparedFailure(error:PreparedFailure) {
    this.prompts.show(`[${error.code}] Profile ${error.profile}. ${error.detail ?? error.message}`);
  }

  private async inspectFragment(draft:Draft,failure:PreparedFailure,
    profile = draft.profiles.find(p => p.id === failure.profile)!) {
    const inspectPage = async (page:Page) => {
      try { await page.goto(failure.url,{waitUntil:"domcontentloaded",timeout:15000}); }
      catch { this.prompts.show("Could not reopen the prepared page for inspection."); return; }
      const inspect = await this.prompts.choose("fragment.inspect","Inspect the open browser page and its address bar. Continue when the intended screen has finished loading.",["continue","finish"],"finish");
      if (inspect === "finish") throw new Cancelled();
      const observed = page.url();
      const address = new URL(observed);
      const path = targetPath(observed,draft.environment.baseURL);
      const simpleRoute = /^#(?:!\/|\/?)(?:[a-z0-9_-]{1,24}(?:\/[a-z0-9_-]{1,24})*\/?)?$/iu;
      const safe = (!address.hash || simpleRoute.test(address.hash)) &&
        !/callback|oauth|token|ticket|secret|password|credential|authorize|sign-?in|login/iu.test(address.pathname+address.hash);
      if (observed === failure.url) {
        this.prompts.show("The inspected tab is back at the prepared address. The fragment change was transient on this visit.");
        return;
      }
      if (!path || !fragmentOnly(failure.url,observed)) {
        this.prompts.show("The inspected address is outside fragment-only review or may contain sign-in data. Choose a stable application page.");
        return;
      }
      const screen = this.screen(draft);
      const read = reader(page,screen,profile.expectedIdentity);
      this.prompts.show("Inspection only. Navigation is still blocked. Permission checks have not run.");
      for (const [label,id,expected] of [
        ["Identity",screen.identity,profile.expectedIdentity],["Workspace",screen.context,draft.target?.contextText],
        ["Page readiness",screen.ready,undefined],["Object",screen.object,draft.target?.objectText],
      ] as const) {
        if (!id || !screen.elements.some(e => e.id === id)) continue;
        let status = "unavailable";
        try {
          const element = await read(id);
          if (element && await element.isVisible())
            status = expected === undefined ? "visible" : (await element.innerText({timeout:500})).trim() === expected ? "matches" : "differs";
        } catch { /* Missing or ambiguous mapped evidence is unavailable. */ }
        this.prompts.show(label+" on inspected page: "+status+".");
        if (status === "differs") return;
      }
      if (!safe) {
        this.prompts.show("This fragment cannot be retained through exact-address review. Choose a stable application page.");
        return;
      }
      const keep = await this.prompts.choose("fragment.keep","Keep this exact address only if the page, workspace and item are correct and the address contains no sign-in data. When # selects an application screen, allowing other fragments could select a different screen.",["keep","finish"],"finish");
      if (keep === "finish") throw new Cancelled();
      if (page.url() === observed) return path;
      this.prompts.show("The address changed during confirmation.");
    };
    return profile.authMode === "manual" ? inspectPage(await this.live.page(draft.environment,profile)) :
      this.useContext(draft.environment,profile.storageState,inspectPage);
  }

  private async recoverPrepared(draft:Draft, first:PreparedFailure) {
    let failure = first;
    for (;;) {
      this.showPreparedFailure(failure);
      const manualProfile = draft.profiles.find(p => p.id === failure.profile && p.authMode === "manual");
      if (manualProfile && failure.code !== "fragment_changed") {
        const attempt = JSON.stringify([failure.profile,failure.url,"manual"]);
        if (this.recoveryAttempts.has(attempt)) {
          this.prompts.show("The manual recovery attempt is unresolved. Resume the saved draft after correcting the page or account.");
          throw new Cancelled();
        }
        await this.live.recover(draft.environment,manualProfile,failure.code,failure.detail ?? failure.message);
        this.recoveryAttempts.add(attempt);
        return;
      }
      const key = (action:string) => JSON.stringify([failure.profile,failure.url,action]);
      const retried = this.recoveryAttempts.has(key("retry"));
      const signedIn = this.recoveryAttempts.has(key("refresh"));
      if (retried || signedIn) this.prompts.show("The recovery attempt did not resolve the problem. Choose another action or save and exit.");
      const options = [...(isPageFailure(failure.code) && !retried ? ["retry"] : []),
        ...(!signedIn ? ["refresh"] : []),
        ...(failure.code === "fragment_changed" && draft.target && new URL(draft.target.path,draft.environment.baseURL).href === failure.url ? ["inspect"] : []),
        ...(draft.profiles[0]?.storageState || draft.profiles[0]?.authMode === "manual" ? ["target"] : []),"finish"];
      const action = await this.prompts.choose("prepared.recovery","What would you like to do about the prepared page or session?",
        options,"finish",true,{retry:"Retry opening the prepared page",refresh:"Sign in again",
          inspect:"Inspect the resulting page and review its exact address",target:"Review the target page",finish:"Save progress and exit"}).catch(error => {
        if (error instanceof Back) return "finish";
        throw error;
      });
      if (action === "finish") throw new Cancelled();
      if (action === "retry") {
        this.recoveryAttempts.add(key(action));
        return;
      }
      if (action === "inspect" && draft.target) {
        const path = await this.inspectFragment(draft,failure);
        if (path) {
          draft.target.path = path;
          await this.checkpoint(draft);
          return;
        }
        continue;
      }
      if (action === "target") {
        try {
          const previous = draft.target?.path;
          await this.enterTarget(draft);
          if (draft.target?.path !== previous) return;
          this.prompts.show("The prepared address stayed the same. Choose another recovery action to continue.");
        } catch (error) {
          if (error instanceof Unavailable) this.prompts.show("The saved browser session could not be opened for target review.");
          else if (!(error instanceof Back)) throw error;
        }
        continue;
      }
      this.recoveryAttempts.add(key(action));
      const profile = draft.profiles.find(p => p.id === failure.profile)!;
      try {
        const path = targetPath(failure.url,draft.environment.baseURL);
        await this.replaceSession(draft,profile,path);
        return;
      } catch (error) {
        if (!(error instanceof PreparedFailure) && !(error instanceof Back)) throw error;
        if (error instanceof PreparedFailure) failure = error;
      }
    }
  }

  private async advanced(draft:Draft, project:UIProject):Promise<UIProject> {
    const candidate = join(this.directory,candidateName);
    if (!await exists(candidate)) await save(candidate,project,true);
    this.prompts.show(`Advanced setup required. Edit ${candidate}. Add same-screen text conditions to fixtures[].preconditions or ordered visits to scenarios[].steps. Map any additional screens and bindings. See docs/ui-observation.md, “Cross-screen setup conditions”.`);
    if (await this.prompts.choose("advanced","Have the required conditions been configured and reviewed?",["review","finish"],"finish") === "finish")
      throw new Cancelled();
    const updated = uiProject.parse(JSON.parse(await readFile(candidate,"utf8")));
    if (!observationPlan(updated).some(plan => plan.steps.length || plan.prerequisites.some(p => p.layer.startsWith("precondition."))))
      throw Error("The selected suite has no additional prerequisites. Complete the candidate and resume onboarding.");
    return updated;
  }

  private async prepareIntentAccount(draft:Draft,profile:DraftProfile) {
    if (profile.authMode === "manual" || profile.authMode === "form" || profile.storageState) return;
    const file = `session-${profile.id}-${randomUUID()}.json`;
    const {state} = await this.capture(draft.environment,profile);
    await save(join(this.directory,file),state,true);
    profile.storageState = file;
    await this.checkpoint(draft);
  }

  private async startIntent(path:string,validatedIntent?:Intent) {
    if (!await exists(path)) {
      await saveText(path,intentTemplate,true);
      this.prompts.show("Created "+path+". Open it in your editor. Set the site, account, page, control and expected behavior.");
    }
    let validated = validatedIntent;
    while (!validated) {
      const next = await this.prompts.choose("intent.validate","Save your edited YAML in your editor, then continue.",
        ["validate","finish"],"finish",true,{validate:"I have filled in the file. Validate and continue",finish:"Save and exit. I will continue later"});
      if (next === "finish") return 0;
      try { validated = await readIntent(path); }
      catch (error) { this.prompts.show(error instanceof Error ? error.message : "Could not read the YAML. Edit the file and retry."); }
    }
    let intent:Intent = validated;
    const unchangedRetries = new Set<string>();
    let resume:IntentAction|undefined;
    for (;;) {
      try { return await this.workOnIntent(path,intent,resume,action => { resume = action; }); }
      catch (error) {
        if (error instanceof ReloadWorkspaceIntent) {
          intent = error.intent;
          continue;
        }
        if (!(error instanceof Unavailable) || error.code !== "certificate_error") throw error;
        this.prompts.show(`${error.detail ?? error.message} Chromium rejected the certificate before this page could open or AccessCheck could evaluate credentials or session expiry.`);
        this.prompts.show("Edit checks.yaml and find application.ignore_https_errors. A line beginning with # is a comment and has no effect. Set the active value to true only if your team approves the untrusted certificate for this test site.");
        const settingsKey = JSON.stringify([intent.application.url,intentEnvironment(intent).ignoreHTTPSErrors]);
        for (;;) {
          const canRetry = !unchangedRetries.has(settingsKey);
          if (!canRetry) this.prompts.show("The same browser settings still fail. Change the settings or save progress.");
          const action = await this.prompts.choose("intent.certificate","How would you like to continue?",
            canRetry ? ["reload","retry","finish"] : ["reload","finish"],"finish",true,
            {reload:"I have edited checks.yaml. Validate and retry",retry:"Retry without changing settings",finish:"Save progress and exit"});
          if (action === "finish") return 2;
          let updated = intent;
          if (action === "reload") {
            try { updated = await readIntent(path); }
            catch (error) {
              this.prompts.show(error instanceof Error ? error.message : "Could not read checks.yaml. Save the file and try again.");
              continue;
            }
          }
          const settingsChanged = updated.application.url !== intent.application.url ||
            intentEnvironment(updated).ignoreHTTPSErrors !== intentEnvironment(intent).ignoreHTTPSErrors;
          if (!settingsChanged && !canRetry) continue;
          if (settingsChanged)
            this.prompts.show("The browser settings changed. AccessCheck will use a new sign-in window for an affected account. Completed mappings are kept.");
          else unchangedRetries.add(settingsKey);
          intent = updated;
          break;
        }
      }
    }
  }

  private async workOnIntent(path:string,intent:Intent,resume:IntentAction|undefined,remember:(action:IntentAction)=>void) {
    const environment = intentEnvironment(intent);
    const {mappings,snapshot} = await readMappings(path);
    let previous = snapshot;
    const profiles = Object.keys(intent.accounts).map(account => intentProfile(intent,mappings,account));
    const persist = async () => {
      for (const p of profiles) if (p.storageState) mappings.sessions[sessionKey(intent,p.id)] = p.storageState;
      previous = await saveIntentMappings(path,previous,mappings);
    };
    const used = new Set(intent.checks.map(check => check.account));
    const usedProfiles = profiles.filter(profile => used.has(profile.id));
    this.mapLogin = (page,profile) => pickIntentLogin(this.prompts,page,profile,async bindings => {
      (mappings.loginForms ??= {})[loginKey(intent)] = bindings;
      for (const account of profiles) if (account.form) account.form.bindings = bindings;
      await persist();
    },!usedProfiles.some(unavailableLoginCredentials));
    const formProfile = usedProfiles.find(p => p.authMode === "form");
    const savedProfiles = profiles.filter(p => p.authMode === "saved");
    const unused = unusedSignInSettings(intent);
    projectOverview(path,intent,mappings,line => this.prompts.show(line),"Run now saves JSON and HTML in the project's results folder.");
    if (formProfile && !usedProfiles.some(unavailableLoginCredentials))
      this.prompts.show("Credentials are available. A local file is optional when the environment supplies them. AccessCheck verifies sign-in separately.");
    const summary = (check:Intent["checks"][number],index:number) =>
      `Case ${index+1} of ${intent.checks.length}. ${check.description}. Account ${check.account} (${intent.accounts[check.account]!.identity}). ${check.control} should be ${expectedLabels[check.expect]} on ${diagnosticURL(new URL(check.page,environment.baseURL).href)}.`;
    for (const [index,check] of intent.checks.entries()) this.prompts.show(summary(check,index));

    const attemptedRecovery = new Set<string>();
    let mappingFailed = false;
    let continueMapping = resume?.kind === "map";
    for (;;) {
      const pending = intent.checks.filter(c => !caseBinding(intent,mappings,c)?.blocked && !mappingReady(intent,mappings,c));
      const pendingAction = resume;
      resume = undefined;
      const credentialsMissing = usedProfiles.some(unavailableLoginCredentials);
      const loginMappingMissing = usedProfiles.some(missingLoginMapping);
      const reviewable = intent.checks.filter(check => caseBinding(intent,mappings,check));
      const options = [...(!credentialsMissing ? [...(!pending.length && !loginMappingMissing ? ["run"] : []),"map",...(reviewable.length ? ["review"] : [])] : []),
        ...(profiles.some(profile => profile.form) ? ["credentials"] : []),...(formProfile ? ["login"] : []),...(unused.length ? ["edit-sign-in"] : []),
        ...(savedProfiles.length ? ["refresh"] : []),"finish"];
      const automatic = pendingAction && options.includes(pendingAction.kind) ? pendingAction.kind :
        continueMapping && pending.length && !credentialsMissing ? "map" : undefined;
      if (!automatic) {
        const blocked = intent.checks.filter(check => caseBinding(intent,mappings,check)?.blocked === "workspace").length;
        this.prompts.show(`${intent.checks.length-pending.length-blocked} UI cases mapped; ${blocked} intentionally blocked by workspace mismatch; ${pending.length} awaiting mapping.`);
        if (credentialsMissing) this.prompts.show("Prepare the missing credentials to continue UI mapping or run the checks. You can also save the sign-in field mapping before entering credentials.");
      }
      const action = automatic ??
        await this.prompts.choose("intent.action","What would you like to do?",options,
          credentialsMissing ? "credentials" : mappingFailed ? "finish" : unused.length ? "edit-sign-in" : pending.length ? "map" : formProfile?.form && !formProfile.form.bindings ? "login" : "run",true,
          {run:"Run now",map:"Continue mapping",login:"Map or replace the sign-in form",
            review:"Review or replace a UI mapping",credentials:"Prepare or reload credentials.env",
            "edit-sign-in":"Edit sign-in mode in checks.yaml",refresh:"Refresh a saved sign-in",finish:"Save and exit"});
      if (action === "finish") return 0;
      if (action === "credentials") {
        if (!await prepareCredentials(this.prompts,this.directory,profiles,used,names => {
          for (const profile of profiles) {
            if (profile.form && Object.values(profile.form.credentials).some(name => names.has(name)))
              this.live.resetFormFailure(environment,profile);
          }
        })) return 0;
        mappingFailed = false;
        continue;
      }
      if (action === "edit-sign-in") {
        this.prompts.show(`Open ${path}. To change only the affected account, set sign_in under that account. The application setting supplies the default. Save the file when done.`);
        for (;;) {
          const next = await this.prompts.choose("intent.sign-in.reload","Ready to check the edited settings?",
            ["reload","finish"],"finish",true,{reload:"Reload checks.yaml",finish:"Save and exit"});
          if (next === "finish") return 0;
          let updated:Intent;
          try { updated = await readIntent(path); }
          catch (error) {
            this.prompts.show(error instanceof Error ? error.message : "Could not read checks.yaml.");
            continue;
          }
          throw new ReloadWorkspaceIntent(updated);
        }
      }
      if (action === "run") {
        const output = reportPaths(this.directory);
        remember({kind:"run"});
        let failure:Unavailable|undefined;
        this.live.onCertificateFailure = error => { failure = error; };
        try {
          const result = await this.run(path,output.json,output.html,this.live);
          if (failure) throw failure;
          return result;
        } finally { this.live.onCertificateFailure = undefined; }
      }
      if (action === "login" && formProfile?.form) {
        await this.live.discard(environment,formProfile);
        const previousBindings = formProfile.form.bindings;
        formProfile.form.bindings = undefined;
        try { await this.live.page(environment,formProfile,page => this.mapLogin!(page,formProfile)); }
        catch (error) {
          if (error instanceof LoginFieldsMapped) continue;
          formProfile.form.bindings ??= previousBindings;
          if (!(error instanceof Unavailable) || error.code === "certificate_error") throw error;
          this.prompts.show(error.detail ?? error.message);
          mappingFailed = true;
        }
        continue;
      }
      if (action === "refresh") {
        const account = pendingAction?.kind === "refresh" && savedProfiles.some(p => p.id === pendingAction.account) ? pendingAction.account :
          await this.prompts.choose("intent.refresh","Which saved sign-in should be refreshed?",savedProfiles.map(p => p.id));
        remember({kind:"refresh",account});
        const profile = savedProfiles.find(p => p.id === account)!;
        const check = intent.checks.find(c => c.account === account && mappingReady(intent,mappings,c));
        try {
          const binding = check && caseBinding(intent,mappings,check);
          const screen = binding && {id:"target",containers:binding.containers,elements:binding.elements,identity:"identity",ready:"ready"};
          if (!check || !screen) {
            const file = `session-${profile.id}-${randomUUID()}.json`;
            await save(join(this.directory,file),(await this.capture(environment,profile)).state,true);
            profile.storageState = file;
          } else profile.storageState = await this.recapture(environment,profile,check.page,screen);
          await persist();
        } catch (error) {
          if (!(error instanceof Unavailable) || error.code === "certificate_error") throw error;
          this.prompts.show(error.detail ?? error.message);
        }
        continue;
      }
      const replacing = action === "review";
      const selected = replacing ? await this.prompts.choose("intent.check","Which saved UI mapping should be replaced?",
        reviewable.map(c => c.id),undefined,true,Object.fromEntries(reviewable.map(c => [c.id,`${c.description} (${c.account})`]))) :
        pendingAction?.kind === "map" && intent.checks.some(c => c.id === pendingAction.caseId) ? pendingAction.caseId :
          pending[0]?.id ?? await this.prompts.choose("intent.check","Which case should be mapped again?",intent.checks.map(c => c.id));
      remember({kind:"map",caseId:selected});
      const check = intent.checks.find(c => c.id === selected)!;
      const scope = scopeKey(intent,check);
      const key = bindingKey(intent,check);
      const existing = caseBinding(intent,mappings,check) ?? workspaceBinding(intent,mappings,check);
      const identityScope = sessionKey(intent,check.account);
      const reusable = Object.values(mappings.bindings);
      const seed = existing ?? reusable.find(b => b.key === key) ?? reusable.find(b => b.scope === scope);
      const identitySeed = !seed && reusable.find(b => b.identityScope === identityScope && b.elements.some(e => e.id === "identity"));
      const priorIdentity = identitySeed ? identitySeed.elements.find(e => e.id === "identity") : undefined;
      const profile = profiles.find(p => p.id === check.account)!;
      const elements = !replacing && (pending.length || pendingAction?.kind === "map" || existing?.blocked) ? (seed?.elements.filter(e => e.id !== "control" || seed.key === key || seed === existing) ??
        (priorIdentity ? [priorIdentity] : [])) : [];
      const containers = seed?.containers.slice() ??
        (identitySeed ? identitySeed.containers.filter(c => c.id === priorIdentity?.within) : []);
      const draft:Draft = {version:1,environment,profiles,
        target:{path:check.page,kind:check.item ? "item" : "page",objectText:check.item,contextText:check.workspace ?? undefined},
        controlLabel:check.control,containers,elements,expectations:[],readyText:elements.some(e => e.id === "ready") ? seed?.readyText : undefined};
      let blocked: "workspace"|undefined;
      const saveProgress = async (current:Draft) => {
        this.signal.throwIfAborted();
        mappings.bindings[check.id] = {key,scope,identityScope,workspaceBinding:workspaceBindingKey(intent,check),blocked,readyText:current.readyText,containers:current.containers,elements:current.elements};
        await persist();
      };
      this.saveIntentProgress = replacing ? async () => {} : saveProgress;
      this.prompts.show(summary(check,intent.checks.indexOf(check))+" Select evidence in the preview. Selection does not activate the control.");
      const map = async () => {
        await this.prepareIntentAccount(draft,profile);
        const ready = await this.mapVisual(draft,profile,profiles.filter(p => p.id !== profile.id),() => readIntent(path));
        blocked = ready ? undefined : "workspace";
        await saveProgress(draft);
      };
      mappingFailed = false;
      continueMapping = false;
      try {
        try { await map(); }
        catch (error) {
          if (!(error instanceof PreparedFailure) || error.code === "certificate_error" || attemptedRecovery.has(check.id)) throw error;
          const affected = profiles.find(p => p.id === error.profile);
          if (affected?.authMode !== "manual") throw error;
          attemptedRecovery.add(check.id);
          await this.live.recover(environment,affected,error.code,error.detail ?? error.message);
          await map();
        }
        continueMapping = blocked === "workspace" || mappingReady(intent,mappings,check);
      } catch (error) {
        if (error instanceof Unavailable && error.code === "certificate_error") throw error;
        if (error instanceof Unavailable) {
          if (error.code === "readiness_control_conflict") {
            draft.elements = draft.elements.filter(e => e.id !== "ready");
            delete draft.readyText;
            await this.checkpoint(draft);
          }
          mappingFailed = true;
          this.prompts.show((error.detail ?? error.message)+" Mapping is still incomplete. You can save and exit, check the page address or edit the YAML and resume.");
          if (profile.form) this.prompts.show("Use Prepare or reload credentials.env if the sign-in values need changing.");
        } else if (error instanceof Back) {
          mappingFailed = true;
          this.prompts.show(error instanceof PickerClosed ? error.message+" Confirmed mappings have been saved." : "Selection canceled. Confirmed mappings have been saved.");
        } else throw error;
      } finally { this.saveIntentProgress = undefined; }
    }
  }

  async start(intentFirst = false,validatedIntent?:Intent) {
    try {
      const intent = join(this.directory,intentName);
      if (intentFirst && (await exists(intent) || !await exists(this.projectPath) && !await exists(this.draftPath)))
        return await this.startIntent(intent,validatedIntent);
      if (await exists(this.projectPath)) return await this.existing();
      const draft = await this.loadDraft();
      if (draft.prerequisites === "advanced" && await exists(join(this.directory,candidateName)))
        return await this.reviewAdvanced(draft);
      while (true) {
        try {
          this.prompts.show("C. Sign in with the first test account");
          await this.enterAccount(draft,0);
          if (this.visual && !draft.target && !draft.elements.some(e => e.id === "identity") && draft.landingPath) {
            const first = draft.profiles[0]!;
            await this.onPreparedPage(draft.environment,first,new URL(draft.landingPath,draft.environment.baseURL).href,async page => {
              const action = await this.prompts.choose("identity.when","Where can you see your signed-in account name?",["now","later"],"now",true,
                {now:"Select it here before opening the page to check",later:"Select it on the page I want to check"});
              if (action === "now") await this.keepSelection(draft,await visualIdentity(this.prompts,page,first.expectedIdentity));
            });
          }
          if (!draft.target) await this.enterTarget(draft);
          this.prompts.show("E. Identify the item and the element to check");
          if (this.visual) await this.mapVisual(draft,draft.profiles[0]!);
          else {
            if (!draft.operation) await this.enterControl(draft);
            await this.map(draft,draft.profiles[0]!);
          }
          this.prompts.show("F. Sign in with the second test account");
          await this.enterAccount(draft,1);
          this.prompts.show("G. Say what each test account should see");
          await this.enterExpectations(draft);
          if (!draft.prerequisites) {
            draft.prerequisites = draft.target!.kind === "page" ? "simple" : await this.prompts.choose("prerequisites","Does the check depend on another condition, such as a document being a draft?",
              ["simple","advanced"] as const,"simple",true,{simple:"No additional conditions",advanced:"Yes, set up additional conditions"});
            await this.checkpoint(draft);
          }
          const project = this.build(draft);
          if (draft.prerequisites === "advanced") return await this.reviewAdvanced(draft);
          const status = await this.review(project,draft);
          if (status !== undefined) return status;
        }
        catch (error) {
          this.signal.throwIfAborted();
          if (error instanceof Cancelled) throw error;
          if (error instanceof PreparedFailure) {
            await this.recoverPrepared(draft,error);
            continue;
          }
          if (error instanceof ReviewIdentity) {
            try { await this.enterAccount(draft,0,true); continue; }
            catch (editError) { if (!(editError instanceof Back)) throw editError; }
          }
          if (!(error instanceof Unavailable) && !(error instanceof Back)) throw error;
          this.prompts.show(error instanceof Unavailable ? `[${error.code}] ${error.detail ?? error.message}` : "Completed mappings are saved.");
        }
        for (;;) {
          try { await this.recover(draft); break; }
          catch (error) {
            if (!(error instanceof Back)) throw error;
            this.draftSummary(draft);
          }
        }
      }
    } finally {
      this.signal.removeEventListener("abort",this.stop);
      await this.live.close();
      await this.browser?.close();
    }
  }

  private draftSummary(draft:Draft) {
    const item = draft.target && draft.target.kind !== "page" ? `\nItem: ${draft.target.objectText ?? "still needed"}` : "";
    const page = draft.target ? diagnosticURL(new URL(draft.target.path,draft.environment.baseURL).href) : "still needed";
    this.prompts.show(`Saved site: ${draft.environment.baseURL}\nPage: ${page}${item}\nWorkspace: ${draft.target?.contextText ?? "none selected"}\nElement: ${draft.controlLabel ?? draft.operation ?? "still needed"}\nFiles: ${this.directory}`);
    draft.profiles.forEach((profile,index) => this.prompts.show(
      `${profile.id} (${profile.expectedIdentity}): ${draft.expectations[index] ? behavior[draft.expectations[index]!] : "expectation still needed"}`));
  }

  private async reviewAdvanced(draft:Draft) {
    const result = await this.review(await this.advanced(draft,this.build(draft)),draft);
    if (result !== undefined) return result;
    if (await this.prompts.choose("advanced.recovery","Refresh a candidate session or finish to revise the candidate in JSON?",
      ["refresh","finish"],"finish") === "refresh")
      await this.refreshFile(join(this.directory,candidateName));
    return 2;
  }

  private async review(project:UIProject,draft:Draft) {
    const plans = observationPlan(project);
    this.prompts.show("H. Review and check readiness");
    this.prompts.show(`Environment ${project.environment.id}: ${project.environment.baseURL}. HTTPS exception: ${project.environment.ignoreHTTPSErrors ? "on" : "off"}.`);
    this.prompts.show(`Project, sessions and optional reports are stored in ${this.directory}. Readiness checks are still pending.`);
    this.prompts.show("AccessCheck observes what the interface displays without activating the selected control. This check does not prove that the server would reject a direct API request.");
    for (const plan of plans) {
      const fixture = project.fixtures.find(f => f.id === plan.fixture)!;
      this.prompts.show(`${plan.rule.subject} (${plan.expectedSubject}) | ${diagnosticURL(new URL(fixture.path,project.environment.baseURL).href)}${fixture.objectText ? " | item "+fixture.objectText : ""} | workspace ${fixture.contextText ?? "not required"} | ${draft.controlLabel ?? plan.rule.operation}: ${plan.assertions.map(a => a.check in behavior ? behavior[a.check as keyof typeof behavior] : a.check).join(", ")}`);
      this.prompts.show("Additional conditions: "+([...fixture.preconditions.map(p => p.element+" = "+p.equals),...plan.steps.map(s => s.purpose)].join(", ") || "none"));
    }
    if (this.visual) {
      const next = await this.prompts.choose("review.verify","What would you like to do with this setup?",["verify","change","finish"],"verify",true,
        {verify:"Verify setup with the selected sign-in modes",change:"Review or change an answer",finish:"Save the draft and finish"});
      if (next === "change") return undefined;
      if (next === "finish") return 0;
    }
    const diagnostics = await inspectProject(project,this.projectPath,this.signal,this.live);
    const pageFailure = diagnostics.find(d => d.level === "blocker" && isPageFailure(d.code));
    if (pageFailure && project.profiles.some(p => p.id === pageFailure.profile && p.authMode === "manual")) {
      this.prompts.show(pageFailure.message+" Manual verification is unresolved. Your draft is saved.");
      throw new Cancelled();
    }
    if (pageFailure?.profile && draft.prerequisites !== "advanced")
      throw new PreparedFailure(pageFailure.profile,new URL(draft.target!.path,draft.environment.baseURL).href,
        new Unavailable("Readiness is blocked",pageFailure.code,pageFailure.message));
    for (const d of diagnostics.filter(d => d.level === "blocker" || d.code === "absence_unverified"))
      this.prompts.show(`[${d.code}] ${d.message}`);
    this.signal.throwIfAborted();
    const selectedControlMissing = !pageFailure && this.visual && draft.controlSource && plans.some(plan => plan.rule.subject === draft.controlSource &&
      plan.assertions.some(a => a.element === draft.operation)) &&
      !diagnostics.some(d => d.code === "element_resolved" && d.profile === draft.controlSource && d.element === draft.operation && !d.step);
    if (diagnostics.some(d => d.level === "blocker") || selectedControlMissing) {
      if (selectedControlMissing)
        this.prompts.show("The selected control was not visible when re-opening the saved page with the account used to select it.");
      if (this.visual && !pageFailure)
        this.prompts.show("If an element appears only after opening a menu or tab, choose an element that is visible when the page opens. The wizard cannot replay that interaction.");
      this.prompts.show("Readiness is blocked. Your work is saved.");
      return undefined;
    }
    this.prompts.show("Readiness checked using the selected sign-in modes. Expected identities and required screen evidence were verified.");
    const next = await this.prompts.choose("save","Save the checked project?",["save","revise","finish"],"save");
    if (next === "finish") return 0;
    if (next === "revise") return undefined;
    this.signal.throwIfAborted();
    await save(this.projectPath,project,true);
    this.prompts.show("Saved "+this.projectPath+"\n"+JSON.stringify(plans,null,2));
    const base = join(this.directory,"observation-"+randomUUID());
    this.prompts.show(`Observation reports will be written to ${base}.json and ${base}.html.`);
    try {
      if (await this.prompts.choose("run","Start the observation-only run now?",["run","finish"],"finish") === "finish") return 0;
    } catch (error) {
      if (!(error instanceof Back)) throw error;
      this.prompts.show(`Project saved. Review its plan with node dist/cli.js plan "${this.projectPath}".`);
      return 0;
    }
    return this.run(this.projectPath,base+".json",base+".html",this.live);
  }
}

export async function onboard(io:OnboardIO, signal:AbortSignal, run:Run, launch:LaunchBrowser = () => launchUI(false),
  visual = true,intentFirst = false,selectedFolder?:string,validatedIntent?:Intent) {
  const prompts = new Prompts(io,signal,intentFirst);
  try {
    prompts.show(intentFirst ? "Write your checks in YAML, map the UI in Chromium, then run them." : "Create or resume a reusable AccessCheck project.");
    prompts.show("For easier setup, start with an account that can see the control you want to check. The control may be disabled. An administrator account is not required.");
    prompts.show("AccessCheck observes UI elements without performing their business actions. Private files are saved in your chosen folder. You can resume there later.");
    prompts.show("At any question, enter ? or help for an example, back to review an earlier answer, or cancel to save completed answers and exit. The colon forms also work.");
    if (!intentFirst) prompts.show('To check a saved project from PowerShell, use node dist/cli.js doctor "C:\\AccessCheck Projects\\Reading Room\\project.json". Doctor is an AccessCheck subcommand.');
    const setup = async (directory:string) => withProjectCredentials(directory,async () =>
      await new Onboarding(prompts,directory,run,launch,visual).start(intentFirst,validatedIntent) ?? 2);
    if (selectedFolder !== undefined) return await setup(await privateDirectory(selectedFolder));
    while (true) {
      try {
        prompts.show("A. Choose a folder for a new or saved project");
        const path = await prompts.ask("directory","Private project folder outside this checkout",
          undefined,undefined,"Enter a folder path, for example C:\\AccessCheck Projects\\Reading Room.");
        const directory = await privateDirectory(path).catch(error => {
          prompts.show(`${error instanceof Error ? error.message : "Could not open that folder."} Try a folder such as C:\\AccessCheck Projects\\Reading Room, or enter cancel.`);
        });
        if (!directory) continue;
        return await setup(directory);
      } catch (error) {
        if (!(error instanceof Back)) throw error;
        prompts.show("Choose a new folder or enter the folder of your saved project.");
      }
    }
  } catch (error) {
    if (!signal.aborted && !(error instanceof Cancelled)) throw error;
    prompts.show("Onboarding stopped. Previously saved files are preserved.");
    return 2;
  }
}
