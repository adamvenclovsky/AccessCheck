import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { stringify } from "yaml";
import { bindingKey, mappingReady, readIntent, scopeKey, sessionKey } from "../dist/intent.js";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { onboard } from "../dist/onboard.js";
import { LiveSessions } from "../dist/live-sessions.js";
import { Prompts } from "../dist/onboard-input.js";
import { observationPlan, uiProject } from "../dist/ui-project.js";
import { collectUI, fragmentOnly, launchUI } from "../dist/ui-observation.js";

const exec = promisify(execFile);
const target = "/documents/7?workspace=private-workspace#private-fragment";
const read = async path => JSON.parse(await readFile(path,"utf8"));
const write = (path,value) => writeFile(path,JSON.stringify(value));
const article = name => `<header data-testid="account"><span data-testid="subject">${name}</span>
  <span data-testid="workspace">Field notes</span></header>
  <main aria-label="Document"><h1>Spring index</h1><p data-testid="key">D-7</p>
  <p data-testid="stage">Draft</p><button>Archive</button></main>`;

let server, origin, directory, project, projectPath;
let mode;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(),"AccessCheck navigation "));
  const redirect = (response,location) => response.writeHead(302,{Location:location}).end();
  server = createServer((request,response) => {
    const url = new URL(request.url,origin);
    response.setHeader("Content-Type","text/html; charset=utf-8");
    if (url.pathname === "/") return redirect(response,"/login");
    if (url.pathname === "/login") return response.end(`<!doctype html><h1>Sign in</h1>
      <label>Password <input type="password"></label><button onclick='sessionStorage.setItem("signed-in","yes");
      localStorage.setItem("profile","Morgan");location.href=${JSON.stringify(target)}'>Sign in as Morgan</button>`);
    if (["grouped","grouped-denied"].includes(mode) && url.pathname.startsWith("/example/")) {
      const reader = request.headers.cookie?.includes("actor=reader");
      if (mode === "grouped-denied" && reader && url.pathname.endsWith("/servers")) {
        response.writeHead(403).end(); return;
      }
      const html = article(reader ? "Rae Finch" : "Morgan Vale").replace("<button>Archive","<button disabled>Archive");
      return response.end(mode === "grouped-denied" && !reader && url.pathname.endsWith("/servers") ?
        html.replace("Field notes","Other team") : html);
    }
    if (url.pathname === "/permission-init") {
      // The fixture holds initialization behind a network response.
      if (mode === "permission-ready") setTimeout(() => response.writeHead(204).end(),250);
      return;
    }
    if (url.pathname === "/example/permissions") {
      const reader = request.headers.cookie?.includes("actor=reader");
      const delayed = reader && mode !== "permission-fixed";
      let body = article(reader ? "Rae Finch" : "Morgan Vale");
      if (reader && !delayed) body = body.replace("<button>Archive","<button disabled>Archive");
      if (delayed) {
        if (mode === "permission-ready") body = body.replace("Spring index","Loading permissions");
        body += `<script>
          fetch("/permission-init").then(response => {
            if (!response.ok) return;
            document.querySelector("button").disabled = true;
            document.querySelector("h1").textContent = "Spring index";
          });
        </script>`;
      }
      return response.end(body);
    }
    if (url.pathname === "/overview") return response.end(article("Morgan Vale"));
    if (request.url === "/normalize") return redirect(response,"/normalize?");
    if (mode === "candidate" || mode === "candidate-workspace") return response.end(article("Morgan Vale")+`<script>
      if (!localStorage.getItem("profile")) location.replace("/login");
      else if (!sessionStorage.getItem("signed-in")) {
        location.hash="summary";
        if (${mode === "candidate-workspace"}) document.querySelector("[data-testid=workspace]").textContent="Other team";
      }
    </script>`);
    if (mode === "offline") { response.writeHead(503).end(); return; }
    if (mode === "transient") return response.end(article("Morgan Vale")+'<script>const prepared=location.href;location.hash="loading";setTimeout(()=>history.replaceState(null,"",prepared),100)</script>');
    if (mode === "fragment") return response.end(article("Morgan Vale")+'<script>location.hash="/records/summary"</script>');
    if (mode === "callback") return response.end(article("Morgan Vale")+'<script>location.hash="access_token=fictional"</script>');
    if (mode === "login") return redirect(response,"/login?ticket=private-ticket#private-login-fragment");
    if (mode === "other") return redirect(response,"/overview");
    if (mode === "workspace" && url.searchParams.get("workspace") !== "other-workspace")
      return redirect(response,"/documents/7?workspace=other-workspace");
    if (mode === "restore") return response.end(`<!doctype html><script>
      if (sessionStorage.getItem("signed-in")) {
        addEventListener("DOMContentLoaded", () => { document.body.innerHTML = ${JSON.stringify(article("Morgan Vale"))}; });
      } else {
        setTimeout(() => location.href = "/login?ticket=private-ticket#private-login-fragment", 250);
      }
    </script><body></body>`);
    response.end(article(mode === "wrong" ? "Rae Finch" : "Morgan Vale"));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  origin = "http://127.0.0.1:"+server.address().port;
  project = await read("examples/observe-documents.json");
  project.environment = {...project.environment,baseURL:origin,timeoutMs:1000};
  project.profiles[0].storageState = "prior.json";
  project.fixtures[0].path = target;
  project.suite = ["editor-draft"];
  projectPath = join(directory,"project.json");
  await write(join(directory,"prior.json"),{cookies:[],origins:[]});
});
test.afterEach(async () => {
  await new Promise(resolve => server.close(resolve));
  if (/^AccessCheck navigation [a-zA-Z0-9]+$/u.test(relative(resolve(tmpdir()),resolve(directory))))
    await rm(directory,{force:true,recursive:true});
});

for (const [variant,code,final,identity] of [
  ["login","login_redirect","/login","not evaluated"],
  ["other","page_redirected","/overview","not evaluated"],
  ["workspace","page_redirected","/documents/7","not evaluated"],
  ["wrong","text_mismatch","/documents/7","failed"],
]) {
  test(`${variant} has distinct evidence and leaves permission checks incomplete`, async () => {
    mode = variant;
    await write(projectPath,project);
    const readiness = await exec(process.execPath,["dist/cli.js","doctor",projectPath,"--json"]).catch(error => error);
    expect(readiness.code).toBe(2);
    const diagnostic = JSON.parse(readiness.stdout).diagnostics.find(d => d.code === code);
    expect(diagnostic?.message).toContain(`Requested page ${origin}/documents/7?[redacted]#[redacted]`);
    expect(diagnostic.message).toContain(`Final observed page ${origin}${final}`);
    expect(diagnostic.message).toContain("Context fresh restored context");
    expect(diagnostic.message).toContain("Prerequisite ");
    expect(diagnostic.message).toContain("Identity "+identity);
    if (variant === "wrong") expect(diagnostic.message).toContain('observed "Rae Finch"');
    expect(readiness.stdout).not.toMatch(/private-|other-workspace/u);

    const output = join(directory,"report.json");
    const run = await exec(process.execPath,["dist/cli.js","run",projectPath,output]).catch(error => error);
    expect(run.code).toBe(2);
    const report = await read(output);
    expect(report).toMatchObject({complete:false,failed:false});
    expect(report.cases[0].checks.find(row => row.group === "permission").outcome).toBe("NOT_RUN");
  });
}

test("an empty query delimiter is benign and every prerequisite is still evaluated", async () => {
  mode = "normal";
  project.fixtures[0].path = "/normalize";
  // The endpoint canonicalizes /normalize to /normalize? and then serves the item.
  await write(projectPath,project);
  const output = join(directory,"report.json");
  await exec(process.execPath,["dist/cli.js","run",projectPath,output]);
  const report = await read(output);
  expect(report).toMatchObject({complete:true,failed:false});
  expect(report.cases[0].checks.filter(row => row.group !== "scope").every(row => row.outcome === "PASS")).toBe(true);
});

async function savedDraft() {
  const {containers,elements} = project.screens[0];
  const names = {subject:"identity",workspace:"context",heading:"ready",key:"object",action:"control"};
  const draft = {version:1,environment:project.environment,profiles:[project.profiles[0]],containers,
    elements:elements.filter(e => e.id in names).map(e => ({...e,id:names[e.id]})),
    target:{path:target,kind:"item",objectText:"D-7",contextText:"Field notes"},operation:"archive",expectations:["enabled"]};
  await write(join(directory,"onboarding-draft.json"),draft);
  return draft;
}

async function resume(choices,afterLogin) {
  let browser;
  const messages = [], questions = [];
  const result = await onboard({
    show:message => messages.push(message),
    answer:async question => {
      questions.push(question);
      if (question.id === "directory") return directory;
      if (question.id === "resume") return "resume";
      if (question.id === "fragment.inspect") return "continue";
      if (question.id === "fragment.keep") return "keep";
      if (question.id === "profile.1") return "cancel";
      if (question.id === "prepared.recovery") return choices.shift() ?? "";
      if (question.id === "login.editor") {
        const [page] = browser.contexts().flatMap(c => c.pages());
        await new Promise(resolve => setTimeout(resolve,500));
        expect(page.isClosed()).toBe(false);
        expect(browser.contexts()).toHaveLength(1);
        await page.getByRole("button",{name:"Sign in as Morgan"}).click();
        await page.waitForURL(origin+target);
        afterLogin?.();
        return "done";
      }
      throw Error("Unexpected prompt "+question.id);
    },
  },new AbortController().signal,async () => { throw Error("Unexpected permission run"); },
  async () => browser = await launchUI());
  return {result,log:messages.join("\n"),questions};
}

test("a redirect during identity polling offers a single retry and preserves mappings", async () => {
  mode = "restore";
  const draft = await savedDraft();
  const {result,log,questions} = await resume(["retry"]);
  expect(result).toBe(2);
  expect(log).toContain("[login_redirect]");
  expect(log).toContain("Identity not evaluated");
  expect(log).toContain("The recovery attempt did not resolve");
  expect(log).not.toContain("saved account selection could not be verified");
  const recovery = questions.filter(q => q.id === "prepared.recovery");
  expect(recovery).toHaveLength(2);
  expect(recovery[0].message).toContain("Retry opening");
  expect(recovery[1].message).not.toContain("Retry opening");
  expect(recovery[1].message).toContain("Sign in again");
  expect(recovery[1].defaultValue).toBe("finish");
  expect(await read(join(directory,"onboarding-draft.json"))).toEqual(draft);
});

test("a target redirect in the original login context stops before state restoration", async () => {
  mode = "restore";
  const draft = await savedDraft();
  const {result,log,questions} = await resume(["refresh"],() => { mode = "other"; });
  expect(result).toBe(2);
  expect(log).toContain(`Final observed page ${origin}/overview#[redacted]. Context original login context.`);
  expect(log).not.toContain("captured session did not reproduce");
  expect(questions.filter(q => q.id === "login.editor")).toHaveLength(1);
  expect(questions.at(-1).message).not.toContain("Sign in again");
  expect(await read(join(directory,"onboarding-draft.json"))).toEqual(draft);
  expect(await readdir(directory)).toEqual(["onboarding-draft.json","prior.json"]);
});

test("sign-in distinguishes original identity success from failed session restoration", async () => {
  mode = "restore";
  const draft = await savedDraft();
  const {result,log,questions} = await resume(["refresh"]);
  expect(result).toBe(2);
  expect(log).toContain("Context original login context. Prerequisite prepared page verified. Identity verified.");
  expect(log).toContain("verification failed in the fresh restored context");
  expect(log).toContain("The specific cause is unresolved");
  expect(log).not.toMatch(/private-|Some login mechanisms cannot/u);
  expect(questions.filter(q => q.id === "login.editor")).toHaveLength(1);
  const last = questions.at(-1);
  expect(last.message).toContain("Review the target page");
  expect(last.message).not.toContain("Sign in again");
  expect(last.defaultValue).toBe("finish");
  expect(await read(join(directory,"onboarding-draft.json"))).toEqual(draft);
  expect(await read(join(directory,"prior.json"))).toEqual({cookies:[],origins:[]});
  expect(await readdir(directory)).toEqual(["onboarding-draft.json","prior.json"]);
});

test("fragment review pins the inspected route for onboarding, doctor and run",async () => {
  mode = "fragment";
  const draft = await savedDraft();
  const result = await resume(["inspect"]);
  expect(result.log).toContain("[fragment_changed]");
  expect(result.questions.map(q => q.id)).toContain("profile.1");
  const saved = await read(join(directory,"onboarding-draft.json"));
  expect(saved.elements).toEqual(draft.elements);
  expect(saved.target.path).toBe(target.split("#")[0]+"#/records/summary");
  for (const [path,expected] of [[target,2],[saved.target.path,0]]) {
    project.fixtures[0].path = path;
    await write(projectPath,project);
    const output = join(directory,`run-${randomUUID()}.json`);
    for (const args of [["doctor",projectPath],["run",projectPath,output]]) {
      const result = await exec(process.execPath,["dist/cli.js",...args]).catch(error => error);
      expect(result.code ?? 0).toBe(expected);
    }
    const report = await read(output);
    expect(report.complete).toBe(expected === 0);
    expect(report.cases[0].checks.find(c => c.group === "permission").outcome).toBe(expected ? "NOT_RUN" : "PASS");
  }
});

test("fragment review excludes credential payloads and changes outside the fragment",async () => {
  mode = "callback";
  const draft = await savedDraft();
  const result = await resume(["inspect","finish"]);
  expect(result.questions.map(q => q.id)).not.toContain("fragment.keep");
  expect(result.log).not.toContain("access_token");
  expect(await read(join(directory,"onboarding-draft.json"))).toEqual(draft);
  for (const changed of ["https://other.example/records","https://example.test/other","https://example.test/records?q=1"])
    expect(fragmentOnly("https://example.test/records",changed+"#summary")).toBe(false);
});

test("initial navigation waits for a temporary fragment to return to the exact page",async () => {
  mode = "transient";
  await write(projectPath,project);
  await exec(process.execPath,["dist/cli.js","run",projectPath,join(directory,"run.json")]);
  expect((await read(join(directory,"run.json"))).complete).toBe(true);
});

for (const prerequisite of ["identity","ready"]) {
  test("pinned fragment still requires "+prerequisite,async () => {
    mode = "fragment";
    project.fixtures[0].path = target.split("#")[0]+"#/records/summary";
    if (prerequisite === "identity") project.profiles[0].expectedIdentity = "Other fictional account";
    else project.screens[0].elements.find(e => e.id === project.screens[0].ready).locator = {by:"testId",testId:"missing-heading"};
    await write(projectPath,project);
    const output = join(directory,"report.json");
    const result = await exec(process.execPath,["dist/cli.js","run",projectPath,output]).catch(error => error);
    expect(result.code).toBe(2);
    const rows = (await read(output)).cases[0].checks;
    expect(rows.find(row => row.layer === prerequisite).outcome).toBe("INCONCLUSIVE");
    expect(rows.find(row => row.group === "permission").outcome).toBe("NOT_RUN");
  });
}

test("fragment inspection verifies and retains the replacement session that produced the change",async () => {
  mode = "candidate";
  const before = await savedDraft();
  const result = await resume(["refresh"]);
  expect(result.log).toContain("Identity on inspected page: matches");
  expect(result.log).toContain("Workspace on inspected page: matches");
  expect(result.questions.filter(q => q.id === "login.editor")).toHaveLength(1);
  expect(result.questions.map(q => q.id)).toContain("profile.1");
  const after = await read(join(directory,"onboarding-draft.json"));
  expect(after.elements).toEqual(before.elements);
  expect(after.target.path).toBe(target.split("#")[0]+"#summary");
  expect(after.profiles[0].storageState).not.toBe("prior.json");
  expect(await read(join(directory,"prior.json"))).toEqual({cookies:[],origins:[]});
});

test("a different inspected workspace preserves the prior session and draft",async () => {
  mode = "candidate-workspace";
  const before = await savedDraft();
  const result = await resume(["refresh"]);
  expect(result.log).toContain("Workspace on inspected page: differs");
  expect(result.questions.map(q => q.id)).not.toContain("fragment.keep");
  expect(await read(join(directory,"onboarding-draft.json"))).toEqual(before);
  expect(await readdir(directory)).toEqual(["onboarding-draft.json","prior.json"]);
});

for (const issue of ["offline","logout","wrong after logout","closed"]) {
  test("manual session recovery for "+issue,async () => {
    mode = "restore";
    project.profiles[0].authMode = "manual";
    delete project.profiles[0].storageState;
    const cfg = uiProject.parse(project);
    const signal = new AbortController().signal;
    let browser, logins = 0, recoveries = 0;
    const live = new LiveSessions(new Prompts({show:()=>{},answer:async q => {
      if (q.id.startsWith("manual.login")) {
        logins++;
        const page = browser.contexts().at(-1).pages()[0];
        await page.getByRole("button",{name:"Sign in as Morgan"}).click();
        await page.waitForURL(origin+target);
        return "done";
      }
      expect(q.id).toBe("manual.recovery");
      recoveries++;
      mode = issue === "wrong after logout" ? "wrong" : "restore";
      return issue === "offline" ? "retry" : "signin";
    }},signal),async () => browser = await launchUI());
    try {
      const first = await live.page(cfg.environment,cfg.profiles[0]);
      const plans = observationPlan(cfg);
      const results = new Map();
      await collectUI(cfg,projectPath,plans,o => results.set(o.caseId,o),signal,"observe",live);
      expect(results.get(plans[0].caseId).browserSubject).toBe("Morgan Vale");
      if (issue === "closed") await first.close();
      else mode = issue === "offline" ? "offline" : "login";
      const second = {...plans[0],caseId:"second"};
      await collectUI(cfg,projectPath,[second],o => results.set(o.caseId,o),signal,"observe",live);
      const row = results.get("second");
      expect(recoveries).toBe(1);
      expect(logins).toBe(issue === "offline" ? 1 : 2);
      expect(row.interruptions[0].restarted).toBe(true);
      expect(row.uiChecks.find(r => r.group === "permission").outcome).toBe(issue === "wrong after logout" ? "NOT_RUN" : "PASS");
      expect(results.size).toBe(2);
    } finally { await live.close(); }
    expect(browser.isConnected()).toBe(false);
  });
}
test("manual profiles fail promptly without an interactive terminal",async () => {
  project.profiles[0].authMode = "manual";
  delete project.profiles[0].storageState;
  await write(projectPath,project);
  for (const args of [["doctor",projectPath,"--json"],["run",projectPath,join(directory,"manual.json")]]) {
    const result = await exec(process.execPath,["dist/cli.js",...args],{timeout:5000}).catch(e => e);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("interactive terminal");
  }
});

test("cancelling a live invocation closes its owned account window",async () => {
  const controller = new AbortController();
  let browser;
  const live = new LiveSessions(new Prompts({show:()=>{},answer:async () => "done"},controller.signal),
    async () => browser = await launchUI());
  const page = await live.page(project.environment,project.profiles[0]);
  const closed = page.waitForEvent("close");
  controller.abort();
  await closed;
  expect(page.isClosed()).toBe(true);
  await live.close();
});

test("switching a saved draft to manual mode preserves its target and mappings on cancellation",async () => {
  const before = await savedDraft();
  const result = await onboard({show:()=>{},answer:async ({id}) => {
    const answers = {directory,resume:"edit",recovery:"authentication","auth.mode":"manual","manual.login.editor":"cancel"};
    if (!(id in answers)) throw Error("Unexpected prompt "+id);
    return answers[id];
  }},new AbortController().signal,async () => { throw Error("Unexpected run"); },() => launchUI());
  expect(result).toBe(2);
  const after = await read(join(directory,"onboarding-draft.json"));
  expect(after.profiles[0].authMode).toBe("manual");
  delete after.profiles[0].authMode;
  expect(after).toEqual({...before,environment:{ignoreHTTPSErrors:false,...before.environment}});
});

function sampleIntent(site) {
  return {version:1,name:"Library permissions",application:{url:site,sign_in:"saved"},
    accounts:{reader:{identity:"Rae Finch"},operator:{identity:"Morgan Vale"}},
    workspaces:{field_notes:{name:"Field notes"}},
    checks:[{id:"limit-archive",description:"Restrict archiving",accounts:["reader","operator"],
      workspace_ref:"field_notes",expect:"visible-disabled",targets:[
        {id:"journals",page:"/example/journals?workspace=field-notes",control:"Archive journal"},
        {id:"servers",page:"/example/servers?workspace=field-notes",control:"Archive server record"},
      ]}]};
}

async function seedMappings(path,intent,cases=intent.checks) {
  const {containers,elements} = project.screens[0];
  const names = {subject:"identity",workspace:"context",heading:"ready",key:"object",action:"control"};
  const bindings = Object.fromEntries(cases.map(c => [c.id,{key:bindingKey(intent,c),scope:scopeKey(intent,c),containers,
    elements:elements.filter(e => e.id in names).map(e => ({...e,id:names[e.id]}))}]));
  const sessions = {};
  for (const account of Object.keys(intent.accounts)) {
    const file = account+"-test-session.json";
    const url = new URL(intent.application.url);
    await write(join(directory,file),{origins:[],cookies:[{name:"actor",value:account,domain:url.hostname,path:"/",
      expires:-1,httpOnly:false,secure:false,sameSite:"Lax"}]});
    sessions[sessionKey(intent,account)] = file;
  }
  await write(join(directory,"checks-mappings.json"),{version:1,bindings,sessions});
  return {version:1,bindings,sessions};
}

test("YAML expands stable account and target cases and workspace prerequisites block denied pages",async () => {
  const path = join(directory,"checks.yaml");
  const input = sampleIntent(origin);
  const check = input.checks[0];
  // Simulate the former single-account binding key, then correct the YAML syntax.
  const legacyInput = {...input,checks:[{id:check.id,description:check.description,account:"reader",
    page:check.targets[0].page,control:check.targets[0].control,workspace:"Field notes",expect:check.expect}]};
  await writeFile(path,stringify(legacyInput));
  await expect(readIntent(path)).rejects.toThrow("replace account: reader with accounts: [reader]");
  const {account,...single} = legacyInput.checks[0];
  await writeFile(path,stringify({...legacyInput,checks:[{...single,accounts:[account]}]}));
  const corrected = await readIntent(path);
  const oldCase = {...corrected.checks[0],id:check.id};
  const prior = await seedMappings(path,corrected,[oldCase]);
  const correctedPlan = JSON.parse((await exec(process.execPath,["dist/cli.js","plan",path])).stdout);
  expect(correctedPlan[0]).toMatchObject({account:"reader",mapping:"mapped"});
  await writeFile(path,stringify(input));
  const intent = await readIntent(path);
  const plan = await exec(process.execPath,["dist/cli.js","plan",path]).catch(e => e);
  expect(plan.code).toBe(2);
  const planned = JSON.parse(plan.stdout);
  expect(planned.map(c => [c.account,c.target,c.mapping])).toEqual([
    ["reader","journals","mapped"],["operator","journals","needs mapping"],
    ["reader","servers","needs mapping"],["operator","servers","needs mapping"]]);
  expect(intent.checks.filter(c => mappingReady(intent,prior,c))).toHaveLength(1);
  const partialReport = join(directory,"expanded-partial.json");
  expect((await exec(process.execPath,["dist/cli.js","run",path,partialReport]).catch(e => e)).code).toBe(2);
  const current = await seedMappings(path,intent);
  mode = "grouped";
  const completeReport = join(directory,"expanded-complete.json");
  await exec(process.execPath,["dist/cli.js","run",path,completeReport]);
  expect((await read(completeReport)).cases).toHaveLength(4);

  mode = "grouped-denied";
  const blockedReport = join(directory,"expanded-blocked.json");
  expect((await exec(process.execPath,["dist/cli.js","run",path,blockedReport]).catch(e => e)).code).toBe(2);
  const blocked = await read(blockedReport);
  expect(blocked.failed).toBe(false);
  expect(blocked.cases.map(c => c.checks.find(r => r.group === "permission").outcome))
    .toEqual(["PASS","PASS","NOT_RUN","NOT_RUN"]);
  expect(blocked.cases[2].checks.find(r => r.outcome === "INCONCLUSIVE").reason).toContain("403");
  expect(blocked.cases[3].checks.find(r => r.layer === "context").outcome).toBe("INCONCLUSIVE");

  check.accounts.reverse();
  check.targets.reverse();
  check.expect = "not-visible";
  await writeFile(path,stringify(input));
  const reordered = await readIntent(path);
  expect(reordered.checks.map(c => c.id).sort()).toEqual(intent.checks.map(c => c.id).sort());
  expect(reordered.checks.every(c => mappingReady(reordered,current,c))).toBe(true);
  check.targets[0].control = "Different action";
  await writeFile(path,stringify(input));
  const edited = await readIntent(path);
  expect(edited.checks.filter(c => mappingReady(edited,current,c)).map(c => c.targetId)).toEqual(["journals","journals"]);
});

test("YAML rejects conflicting check fields and unknown references",async () => {
  const path = join(directory,"checks.yaml");
  for (const [fields,error] of [
    [{account:"reader"},/replace account: reader with accounts: \[reader\]/],
    [{accounts:"reader"},/use accounts: \[reader\]/],
    [{accounts:null},/use accounts: \[reader\]/],
    [{accounts:[""]},/Check limit-archive, accounts/],
    [{accounts:[]},/accounts cannot be empty/],
    [{accounts:["reader","reader"]},/duplicate account labels/],
    [{accounts:["nobody"]},/account nobody is not defined/],
    [{workspace:null},/either workspace/],
    [{workspace_ref:"unknown"},/Unknown workspace_ref/],
    [{page:"/mixed",control:"Mixed"},/or a targets list/],
    [{targets:[{id:"repeated",page:"/a",control:"A"},{id:"repeated",page:"/b",control:"B"}]},/unique id/],
  ]) {
    const input = sampleIntent(origin);
    Object.assign(input.checks[0],fields);
    await writeFile(path,stringify(input));
    await expect(readIntent(path)).rejects.toThrow(error);
  }
});

test("YAML HTTPS exception applies to login and execution, with bounded certificate recovery",async () => {
  // Public test fixture. This key is used only by the fictional local server.
  const key = await readFile(new URL("./fixtures/localhost-test-key.pem",import.meta.url));
  const cert = await readFile(new URL("./fixtures/localhost-test-cert.pem",import.meta.url));
  const https = createHttpsServer({key,cert},(_req,res) => res.end(article("Morgan Vale")));
  https.listen(0,"127.0.0.1");
  await once(https,"listening");
  const site = "https://127.0.0.1:"+https.address().port;
  const path = join(directory,"checks.yaml");
  const raw = sampleIntent(site);
  raw.application.sign_in = "manual";
  raw.checks = [{id:"archive",description:"Archive is available",accounts:["operator"],workspace:null,
    page:"/documents/7",control:"Archive",expect:"visible-enabled"}];
  await writeFile(path,stringify(raw));
  const intent = await readIntent(path);
  const prior = await seedMappings(path,intent);
  const binding = prior.bindings[intent.checks[0].id];
  binding.elements = binding.elements.filter(e => e.id !== "control");
  await write(join(directory,"checks-mappings.json"),prior);
  const questions = [], messages = [];
  let checked = false, browser, selection;
  const wizard = async recovery => {
    let count = 0;
    const result = await onboard({show:message => messages.push(message),answer:async ({id,defaultValue,message}) => {
      questions.push(id);
      if (id === "directory") return directory;
      if (id === "intent.validate") return "validate";
      if (id === "intent.certificate") return recovery(count++,message);
      if (id === "manual.login.operator") return "done";
      if (id === "intent.action") return defaultValue;
      if (id === "control.source") return "here";
      throw Error("Unexpected prompt "+id);
    }},new AbortController().signal,async (file,_json,_html,live) => {
      const {compileIntent} = await import("../dist/intent.js");
      const cfg = await compileIntent(file);
      const observations = [];
      await collectUI(cfg,file,observationPlan(cfg),o => observations.push(o),new AbortController().signal,"observe",live);
      checked = observations[0].uiChecks.find(r => r.group === "permission").outcome === "PASS";
      return checked ? 0 : 2;
    },async () => {
      browser = await launchUI();
      const createContext = browser.newContext.bind(browser);
      browser.newContext = async options => {
        const context = await createContext(options);
        context.on("page",picker => {
          const page = context.pages().find(p => p !== picker);
          if (!page) return;
          questions.push("pick.control");
          selection = (async () => {
            await expect(picker.locator("img")).toBeVisible();
            const box = await page.getByRole("button",{name:"Archive"}).boundingBox();
            await picker.locator("img").click({position:{x:box.x+box.width/2,y:box.y+box.height/2}});
            await picker.getByRole("button",{name:"Confirm selection"}).click();
          })();
        });
        return context;
      };
      return browser;
    },true,true);
    await selection;
    return result;
  };
  try {
    expect(await wizard((attempt,message) => {
      if (!attempt) return "retry";
      expect(message).not.toContain("Retry without changing settings");
      return "finish";
    })).toBe(2);
    expect(messages.join("\n")).toMatch(/certificate.*ERR_CERT_AUTHORITY_INVALID/iu);
    expect(messages.join("\n")).toContain("A line beginning with # is a comment");
    expect(questions.filter(id => id === "intent.certificate")).toHaveLength(2);
    expect(questions).not.toContain("manual.login.operator");
    expect(await read(join(directory,"checks-mappings.json"))).toEqual(prior);

    const start = questions.length;
    expect(await wizard(async attempt => {
      if (!attempt) await writeFile(path,"version: [");
      else {
        expect(questions.slice(start)).not.toContain("manual.login.operator");
        raw.application.ignore_https_errors = true;
        await writeFile(path,stringify(raw));
      }
      return "reload";
    })).toBe(0);
    expect(checked).toBe(true);
    expect(questions.slice(start).filter(id => id === "intent.validate")).toHaveLength(1);
    expect(questions.slice(start).filter(id => id === "manual.login.operator")).toHaveLength(1);
    expect(questions.slice(start)).toContain("pick.control");
    const final = await read(join(directory,"checks-mappings.json"));
    expect(final.sessions).toEqual(prior.sessions);
    expect(final.bindings[intent.checks[0].id].elements).toEqual(expect.arrayContaining(binding.elements));
    expect(messages.join("\n")).toContain("new sign-in window");

    raw.application.sign_in = "saved";
    await writeFile(path,stringify(raw));
    for (const args of [["doctor",path,"--json"],["run",path,join(directory,"tls.json")]])
      await exec(process.execPath,["dist/cli.js",...args]);
    delete raw.application.ignore_https_errors;
    await writeFile(path,stringify(raw));
    const blocked = await exec(process.execPath,["dist/cli.js","doctor",path,"--json"]).catch(e => e);
    expect(JSON.parse(blocked.stdout).diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({code:"certificate_error"})]));
  } finally { await new Promise(resolve => https.close(resolve)); }

  browser = await launchUI();
  try {
    const {navigate} = await import("../dist/ui-observation.js");
    await expect(navigate(await browser.newPage(),site,"manual sign-in window"))
      .rejects.toMatchObject({code:"connection_error",message:expect.stringContaining("ERR_CONNECTION_REFUSED")});
  } finally { await browser.close(); }
});

test("YAML HTTPS setting changes replace only the requested account window",async () => {
  const signal = new AbortController().signal;
  const prompts = [];
  const live = new LiveSessions(new Prompts({show:()=>{},answer:async ({id}) => {
    prompts.push(id);
    return "done";
  }},signal),() => launchUI());
  const env = {...project.environment,ignoreHTTPSErrors:false};
  const updated = {...env,ignoreHTTPSErrors:true};
  const [editor,viewer] = project.profiles;
  try {
    const first = await live.page(env,editor);
    const unrelated = await live.page(env,viewer);
    const replacement = await live.page(updated,editor);
    expect(replacement).not.toBe(first);
    expect(first.isClosed()).toBe(true);
    expect(unrelated.isClosed()).toBe(false);
    expect(await live.page(updated,editor)).toBe(replacement);
    expect(prompts).toEqual(["manual.login.editor","manual.login.viewer","manual.login.editor"]);
  } finally { await live.close(); }
});

async function permissionAcceptance() {
  const page = "/example/permissions";
  const data = sampleIntent(origin);
  const check = (id,account,expect,workspace="Field notes",target=page) =>
    ({id,description:id,accounts:[account],expect,workspace,page:target,control:"Archive"});
  data.checks = [check("editor-can-archive","operator","visible-enabled"),
    check("reader-disabled","reader","visible-disabled"),check("reader-enabled","reader","visible-enabled"),
    check("workspace-mismatch","reader","visible-disabled","Archive team",page+"?workspace-mismatch=1")];
  const path = join(directory,"checks.yaml");
  await writeFile(path,stringify(data));
  await seedMappings(path,await readIntent(path));
  return {path,data};
}

async function permissionReport(path,trace = false) {
  const output = join(directory,`permission-evidence-${randomUUID()}.json`);
  const result = await exec(process.execPath,["dist/cli.js","run",path,output],{
    env:{...process.env,ACCESSCHECK_UI_TRACE:trace ? "1" : "0"},
  }).catch(error => error);
  return {status:result.code ?? 0,report:await read(output)};
}

test("consecutive disabled and enabled assertions read the same disabled control in both orders",async () => {
  mode = "permission-fixed";
  const {path,data} = await permissionAcceptance();
  for (const reverse of [false,true]) {
    if (reverse) {
      [data.checks[1],data.checks[2]] = [data.checks[2],data.checks[1]];
      await writeFile(path,stringify(data));
    }
    const {status,report} = await permissionReport(path);
    expect(status).toBe(1);
    expect(report.summary).toMatchObject({passed:2,failed:1,incomplete:1,incompleteCoverage:1});
    expect(report.cases.slice(1,3).map(c => c.checks.find(r => r.group === "permission")))
      .toEqual((reverse ? ["FAIL","PASS"] : ["PASS","FAIL"]).map(outcome =>
        expect.objectContaining({observed:"disabled",outcome})));
    expect(report.cases[1].checks.find(r => r.group === "permission")).not.toHaveProperty("trace");
    expect(report.cases[3].checks.find(r => r.layer === "context")).toMatchObject({outcome:"INCONCLUSIVE",observed:"Field notes"});
    expect(report.cases[3].checks.find(r => r.group === "permission").outcome).toBe("NOT_RUN");
  }
});

test("shell readiness can expose provisional state, and content readiness gates the same control",async () => {
  const {path} = await permissionAcceptance();
  mode = "permission-shell";
  const shell = await permissionReport(path,true);
  expect(shell.report.cases[2].checks.find(r => r.group === "permission")).toMatchObject({
    outcome:"PASS",observed:"enabled",trace:{samples:1,matches:1,control:{playwrightEnabled:true,matchesNativeDisabled:false}},
  });

  mode = "permission-ready";
  const settled = await permissionReport(path,true);
  expect(settled.status).toBe(1);
  expect(settled.report.summary).toMatchObject({passed:2,failed:1,incomplete:1});
  const ready = settled.report.cases[2].checks.find(r => r.layer === "ready");
  const permission = settled.report.cases[2].checks.find(r => r.group === "permission");
  expect(ready).toMatchObject({outcome:"PASS",trace:{matches:1}});
  expect(ready.trace.samples).toBeGreaterThan(1);
  expect(permission).toMatchObject({outcome:"FAIL",observed:"disabled",
    trace:{samples:1,matches:1,control:{playwrightEnabled:false,htmlDisabledAttribute:true,matchesNativeDisabled:true}}});
  expect(permission.trace.millisecondsSinceNavigation).toBeGreaterThanOrEqual(ready.trace.millisecondsSinceNavigation);
  expect(settled.report.cases[3].checks.find(r => r.group === "permission").outcome).toBe("NOT_RUN");
});
