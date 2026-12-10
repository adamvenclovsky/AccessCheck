import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { z } from "zod";
import { id } from "./core.js";
import { inspectProject } from "./doctor.js";
import { Back, Cancelled, Prompts, type OnboardIO } from "./onboard-input.js";
import { mapContainer, mapElement } from "./onboard-locators.js";
import { save, saveText } from "./reporting.js";
import { browserContext, identityVisit, launchUI, navigate, Unavailable, verifyIdentity } from "./ui-observation.js";
import { element, locator, observationPlan, uiProject, uiShape, validOrigin, validUIPath, type Screen, type UIProject } from "./ui-project.js";

const checks = ["enabled","disabled","visible","hidden","absent"] as const;
const profileSchema = uiShape.shape.profiles.element;
const draftSchema = z.strictObject({
  version:z.literal(1),
  environment:uiShape.shape.environment,
  profiles:z.array(profileSchema.partial({storageState:true})).max(2),
  target:z.strictObject({path:z.string(),objectText:z.string().min(1),contextText:z.string().min(1).optional()}).optional(),
  containers:z.array(z.strictObject({id,locator})),
  elements:z.array(element),
  operation:id.optional(),
  expectations:z.array(z.enum(checks)).max(2),
  prerequisites:z.enum(["simple","advanced"]).optional(),
});
type Draft = z.infer<typeof draftSchema>;
type DraftProfile = Draft["profiles"][number];
type Run = (project:string, json:string, html:string) => Promise<number>;
type LaunchBrowser = () => Promise<Browser>;
const candidateName = "advanced-candidate.json";
const projectName = "project.json";

async function exists(path:string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function privateDirectory(input:string) {
  const checkout = await realpath(fileURLToPath(new URL("../",import.meta.url)));
  const directory = resolve(input.replace(/^"(.*)"$/u,"$1"));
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

class Onboarding {
  private browser?:Browser;
  private draftSnapshot = "";
  private readonly stop = () => { void this.browser?.close().catch(() => {}); };
  constructor(private readonly prompts:Prompts, private readonly directory:string, private readonly run:Run,
    private readonly launch:LaunchBrowser) {}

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

  private async capture(environment:UIProject["environment"], profile:DraftProfile, destination:string, capturePath?:string) {
    return this.useContext(environment,undefined,async (page,context) => {
      try { await page.goto(capturePath ?? environment.baseURL,{waitUntil:"domcontentloaded",timeout:15000}); }
      catch { this.signal.throwIfAborted(); throw Error("Could not open the application for manual login. Check the URL and certificate setting."); }
      this.prompts.show(`In the browser, sign in as ${profile.expectedIdentity} (${profile.id}). Enter credentials there. Leave the window open.`);
      if (await this.prompts.choose("login."+profile.id,"Continue when login is complete",["done","cancel"]) === "cancel")
        throw new Cancelled();
      this.signal.throwIfAborted();
      const state = await context.storageState({indexedDB:true});
      this.signal.throwIfAborted();
      await save(join(this.directory,destination),state,true);
    });
  }

  private async restore(environment:UIProject["environment"], profile:DraftProfile, path:string, screen:Screen) {
    const url = new URL(path,environment.baseURL).href;
    await this.useContext(environment,profile.storageState,async page => {
      await navigate(page,url);
      await verifyIdentity(page,url,screen,profile.expectedIdentity,environment.timeoutMs,this.signal);
    });
    this.prompts.show(`Profile ${profile.id}. Restored expected identity in a fresh browser context.`);
  }

  private async recapture(environment:UIProject["environment"], profile:DraftProfile, path:string, screen?:Screen) {
    while (true) {
      const candidate = {...profile,storageState:`session-${profile.id}-${randomUUID()}.json`};
      await this.capture(environment,profile,candidate.storageState,new URL(path,environment.baseURL).href);
      if (!screen) return candidate.storageState;
      try {
        await this.restore(environment,candidate,path,screen);
        return candidate.storageState;
      } catch (error) {
        this.signal.throwIfAborted();
        this.prompts.show(error instanceof Unavailable ? error.detail ?? error.message : "The saved session could not be opened.");
        this.prompts.show("The saved state did not establish the expected identity. Some login mechanisms cannot be restored from Playwright storageState.");
        if (await this.prompts.choose("recapture.retry","Try another login?",["retry","finish"],"retry") === "finish")
          throw new Cancelled();
      }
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
    const storageState = await this.recapture(project.data.environment,profile,visit.path,visit.screen);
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

  private async loadDraft():Promise<Draft> {
    if (await exists(this.draftPath)) {
      if (!(await exists(this.draftPath))?.isFile()) throw Error("The existing draft path must be a regular file.");
      if (await this.prompts.choose("resume","Found onboarding progress. Resume?",["resume","finish"],"resume") === "finish") throw new Cancelled();
      this.draftSnapshot = await readFile(this.draftPath,"utf8");
      const draft = draftSchema.parse(JSON.parse(this.draftSnapshot));
      if (!validOrigin(draft.environment.baseURL) || (draft.target && !validUIPath(draft.target.path,draft.environment.baseURL)))
        throw Error("The draft has an invalid origin or target path.");
      return draft;
    }
    const name = await this.prompts.ask("name","Project name (letters, digits, dot, underscore or hyphen)",undefined,v => id.safeParse(v).success);
    const baseURL = await this.prompts.ask("origin","Application origin, for example http://127.0.0.1:4175",
      undefined,value => validOrigin(value.replace(/\/$/u,"")),"Enter an HTTPS origin or an HTTP loopback origin, without a page path.");
    const tls = await this.prompts.choose("tls","Does this test environment need an exception for an untrusted HTTPS certificate?",["yes","no"],"no");
    const draft:Draft = {
      version:1,environment:{id:name,target:"browser-observation",baseURL:baseURL.replace(/\/$/u,""),ignoreHTTPSErrors:tls === "yes",timeoutMs:3000},
      profiles:[],containers:[],elements:[],expectations:[],
    };
    this.draftSnapshot = JSON.stringify(draft,null,2)+"\n";
    await saveText(this.draftPath,this.draftSnapshot,true);
    this.prompts.show("Draft saved in "+this.directory);
    return draft;
  }

  private async checkpoint(draft:Draft) {
    this.signal.throwIfAborted();
    this.draftSnapshot = await updateFile(this.draftPath,this.draftSnapshot,draft);
  }

  private async enterTarget(draft:Draft) {
    const path = await this.prompts.ask("target.path","Prepared object's path on the application origin, for example /documents/7",
      draft.target?.path,value => validUIPath(value,draft.environment.baseURL),"Enter a path beginning with / on this application origin.");
    const objectText = await this.prompts.ask("target.object","Which visible value identifies this exact object?",draft.target?.objectText);
    const usesContext = await this.prompts.choose("target.context","Must a specific workspace or other active context be selected?",
      ["yes","no"],draft.target?.contextText ? "yes" : "no");
    const contextText = usesContext === "yes" ? await this.prompts.ask("target.contextText",
      "Exact visible name of the active context",draft.target?.contextText) : undefined;
    draft.target = {path,objectText,contextText};
    await this.checkpoint(draft);
  }

  private async enterExpectations(draft:Draft, revise = false) {
    for (const [index,profile] of draft.profiles.entries()) {
      if (!revise && draft.expectations[index]) continue;
      draft.expectations[index] = await this.prompts.choose("expectation."+profile.id,
        `What should ${draft.operation} be for ${profile.id}? Use absent for no matching element and hidden for a matching element that is hidden.`,
        checks,draft.expectations[index]);
      await this.checkpoint(draft);
    }
  }

  private async prepare(draft:Draft) {
    for (const [index,example] of ["editor","reader"].entries()) {
      if (!draft.profiles[index]) {
        const name = await this.prompts.ask("profile."+index,"Profile name",example,
          value => id.safeParse(value).success && !draft.profiles.some(p => p.id === value),"Enter a unique profile name using letters, digits, dot, underscore or hyphen.");
        const expectedIdentity = await this.prompts.ask("identity."+index,"Which visible signed-in name or account ID identifies "+name+"?",
          undefined,value => Boolean(value) && !draft.profiles.some(p => p.expectedIdentity === value),"Enter a distinct visible identity for this account.");
        draft.profiles.push({id:name,expectedIdentity});
        await this.checkpoint(draft);
      }
    }
    if (!draft.target) await this.enterTarget(draft);
    for (const profile of draft.profiles) {
      if (profile.storageState) continue;
      profile.storageState = await this.recapture(draft.environment,profile,draft.target!.path);
      await this.checkpoint(draft);
    }
    if (!draft.operation) {
      draft.operation = await this.prompts.ask("control.id","Name the permission control (letters, digits, dot, underscore or hyphen)",
        undefined,v => id.safeParse(v).success && !["identity","ready","object","context"].includes(v),
        "Enter a control name distinct from identity, ready, object and context.");
      await this.checkpoint(draft);
    }
    await this.enterExpectations(draft);
  }

  private screen(draft:Draft):Screen {
    return {id:"target",containers:draft.containers,elements:draft.elements,identity:"identity",ready:"ready",
      object:"object",context:draft.target!.contextText ? "context" : undefined};
  }

  private async map(draft:Draft, profile:DraftProfile) {
    const selected = draft.expectations.findIndex(check => check !== "absent");
    const url = new URL(draft.target!.path,draft.environment.baseURL).href;
    await this.useContext(draft.environment,profile.storageState,async page => {
      await navigate(page,url);
      this.prompts.show("Map the screen in the browser for "+profile.id+". Use a unique container and one matching element. Type :back to return to recovery options.");
      for (const [key,message] of [["account","Map a visible region containing the signed-in identity."],
        ["detail","Map a visible region containing the loaded object and control."]]) {
        if (draft.containers.some(c => c.id === key)) continue;
        const locator = await mapContainer(this.prompts,page,key!,message!);
        draft.containers.push({id:key!,locator});
        await this.checkpoint(draft);
      }
      const fields = [
        {key:"identity",scope:"account",message:"Map the visible user identity. Account-text matches each profile's own expected identity."},
        {key:"ready",scope:"detail",message:"Map a visible marker that appears when the permission-dependent screen is ready."},
        {key:"object",scope:"detail",message:"Map the visible value that identifies the prepared object."},
        ...(draft.target!.contextText ? [{key:"context",scope:"account",message:"Map the active workspace or context indicator."}] : []),
        {key:"control",scope:"detail",message:`Map the ${draft.operation} control. AccessCheck will only observe it.`},
      ];
      for (const {key,scope,message} of fields) {
        if (draft.elements.some(e => e.id === key)) continue;
        draft.elements.push(await mapElement(this.prompts,page,this.screen(draft),key,profile.expectedIdentity,message,
          {defaultScope:scope,allowAbsent:key === "control" && selected === -1,requireVisible:key !== "control"}));
        await this.checkpoint(draft);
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
      fixtures:[{id:"prepared",screen:"target",...target,preconditions:[]}],scenarios,suite:scenarios.map(x => x.id)});
  }

  private async recover(draft:Draft) {
    const options = ["refresh","remap","target","expectations","finish"] as const;
    switch (await this.prompts.choose("recovery","Next step",options,"finish")) {
      case "finish": throw new Cancelled();
      case "target": {
        await this.enterTarget(draft);
        break;
      }
      case "expectations": {
        await this.enterExpectations(draft,true);
        break;
      }
      case "remap": {
        const selection = await this.prompts.choose("recovery.mapping","Which mapping should be revised?",
          [...draft.containers.map(item => item.id),...draft.elements.map(item => item.id),"finish"],"finish");
        if (selection === "finish") throw new Cancelled();
        draft.elements = draft.elements.filter(e => e.id !== selection);
        draft.containers = draft.containers.filter(c => c.id !== selection);
        await this.checkpoint(draft);
        break;
      }
      case "refresh": {
        const name = await this.prompts.choose("recovery.profile","Which account should sign in again?",draft.profiles.map(p => p.id));
        const profile = draft.profiles.find(p => p.id === name)!;
        profile.storageState = await this.recapture(draft.environment,profile,draft.target!.path,
          draft.elements.some(e => e.id === "identity") ? this.screen(draft) : undefined);
        await this.checkpoint(draft);
        break;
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

  async start() {
    try {
      if (await exists(this.projectPath)) return await this.existing();
      const draft = await this.loadDraft();
      await this.prepare(draft);
      if (draft.prerequisites === "advanced" && await exists(join(this.directory,candidateName)))
        return await this.reviewAdvanced(draft);
      while (true) {
        const index = Math.max(0,draft.expectations.findIndex(check => check !== "absent"));
        try { await this.map(draft,draft.profiles[index]!); }
        catch (error) {
          this.signal.throwIfAborted();
          if (error instanceof Cancelled) throw error;
          if (!(error instanceof Unavailable) && !(error instanceof Back)) throw error;
          this.prompts.show(error instanceof Unavailable ? `[${error.code}] ${error.detail ?? error.message}` : "Completed mappings are saved.");
          await this.recover(draft);
          continue;
        }
        if (!draft.prerequisites) {
          draft.prerequisites = await this.prompts.choose("prerequisites","Does the scenario require additional setup evidence?",["simple","advanced"] as const,"simple");
          await this.checkpoint(draft);
        }
        const project = this.build(draft);
        if (draft.prerequisites === "advanced") return await this.reviewAdvanced(draft);
        const status = await this.review(project);
        if (status !== undefined) return status;
        await this.recover(draft);
      }
    } finally {
      this.signal.removeEventListener("abort",this.stop);
      await this.browser?.close();
    }
  }

  private async reviewAdvanced(draft:Draft) {
    const result = await this.review(await this.advanced(draft,this.build(draft)));
    if (result !== undefined) return result;
    if (await this.prompts.choose("advanced.recovery","Refresh a candidate session or finish to revise the candidate in JSON?",
      ["refresh","finish"],"finish") === "refresh")
      await this.refreshFile(join(this.directory,candidateName));
    return 2;
  }

  private async review(project:UIProject) {
    const plans = observationPlan(project);
    this.prompts.show(`Environment ${project.environment.id}: ${project.environment.baseURL}. HTTPS exception: ${project.environment.ignoreHTTPSErrors ? "on" : "off"}.`);
    for (const plan of plans) {
      const fixture = project.fixtures.find(f => f.id === plan.fixture)!;
      this.prompts.show(`${plan.rule.subject} (${plan.expectedSubject}) | ${fixture.path} | object ${fixture.objectText} | ${plan.rule.operation}: ${plan.assertions.map(a => a.check).join(", ")}`);
    }
    const diagnostics = await inspectProject(project,this.projectPath,this.signal);
    for (const d of diagnostics.filter(d => d.level === "blocker" || d.code === "absence_unverified"))
      this.prompts.show(`[${d.code}] ${d.message}`);
    this.signal.throwIfAborted();
    if (diagnostics.some(d => d.level === "blocker")) {
      this.prompts.show("Readiness is blocked. Your work is saved.");
      return undefined;
    }
    this.prompts.show("Readiness checked in fresh browser contexts. Expected identities and required screen evidence were verified.");
    const next = await this.prompts.choose("save","Save the checked project?",["save","revise","finish"],"save");
    if (next === "finish") return 0;
    if (next === "revise") return undefined;
    this.signal.throwIfAborted();
    await save(this.projectPath,project,true);
    this.prompts.show("Saved "+this.projectPath+"\n"+JSON.stringify(plans,null,2));
    const base = join(this.directory,"observation-"+randomUUID());
    this.prompts.show(`Observation reports will be written to ${base}.json and ${base}.html.`);
    if (await this.prompts.choose("run","Start the observation-only run now?",["run","finish"],"finish") === "finish") return 0;
    return this.run(this.projectPath,base+".json",base+".html");
  }
}

export async function onboard(io:OnboardIO, signal:AbortSignal, run:Run, launch:LaunchBrowser = () => launchUI(false)) {
  const prompts = new Prompts(io,signal);
  try {
    prompts.show("First UI permission check. Prepare two accounts and an existing test object. Type :cancel to stop and keep saved progress.");
    const directory = await privateDirectory(await prompts.ask("directory","Private project directory outside this checkout"));
    return await new Onboarding(prompts,directory,run,launch).start() ?? 2;
  } catch (error) {
    if (!signal.aborted && !(error instanceof Cancelled)) throw error;
    prompts.show("Onboarding stopped. Previously saved files are preserved.");
    return 2;
  }
}
