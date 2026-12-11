import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { onboard, targetPath } from "../dist/onboard.js";
import { observationPlan, uiProject } from "../dist/ui-project.js";
import { collectUI, launchUI } from "../dist/ui-observation.js";
import { startObservationDemo } from "../scripts/observation-demo.mjs";

const exec = promisify(execFile);
async function cli(...args) {
  try { return {status:0,...await exec(process.execPath,["dist/cli.js",...args])}; }
  catch (error) { return {status:error.code,stdout:error.stdout,stderr:error.stderr}; }
}
const read = async file => JSON.parse(await readFile(file,"utf8"));
const write = (file,value) => writeFile(file,JSON.stringify(value));
let directory, app, projectPath, draftPath;

test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(),"AccessCheck onboarding "));
  projectPath = join(directory,"project.json");
  draftPath = join(directory,"onboarding-draft.json");
  app = await startObservationDemo(0,join(directory,"fixtures"));
});
test.afterEach(async () => {
  if (app) {
    try { expect(app.actions()).toBe(0); }
    finally { await app.close(); }
  }
  if (/^AccessCheck onboarding [a-zA-Z0-9]+$/u.test(relative(resolve(tmpdir()),resolve(directory))))
    await rm(directory,{force:true,recursive:true});
});

async function wizard(answers = {},signal = new AbortController().signal,run) {
  const messages = [], asked = [], runs = [];
  let browser;
  const defaults = {
    directory,name:"reading-room",origin:app.origin,"identity.0":"Morgan Vale","identity.1":"Rae Finch",
    "target.path":"/documents/7","target.object":"D-7","target.context":"yes","target.contextText":"Field notes",
    "control.id":"archiveButton","expectation.editor":"enabled","expectation.reader":"disabled",
    "account.form":"banner","account.name":"","detail.form":"main","detail.name":"Document",
    "identity.form":"account-text","ready.form":"heading","ready.name":"Spring index",
    "object.form":"text","object.text":"D-7","context.form":"text","context.text":"Field notes",
    "control.form":"button","control.name":"Archive",
  };
  const result = await onboard({
    show:message => messages.push(message),
    answer:async question => {
      const {id} = question;
      asked.push(id);
      if (id in answers) return typeof answers[id] === "function" ? answers[id](question,browser) : answers[id];
      if (id.startsWith("login.")) {
        const [context] = browser.contexts();
        const [page] = context.pages();
        expect(await context.cookies()).toEqual([]);
        expect(new URL(page.url()).pathname).toBe("/login");
        const identity = id === "login.editor" ? "Morgan Vale" : "Rae Finch";
        await page.getByRole("button",{name:identity}).click();
        await page.waitForURL("**/documents/7");
        return "done";
      }
      if (id in defaults) return defaults[id];
      if (question.defaultValue !== undefined) return "";
      throw Error("No scripted answer for "+id);
    },
  },signal,run ?? (async (project,json,html) => {
    runs.push({project,json,html});
    return (await cli("run",project,json,"--html",html)).status;
  }),async () => browser = await launchUI(),false);
  return {result,messages,asked,runs};
}

test("resumes a captured session and runs a generated project using real isolated browser logins", async () => {
  let probes = 0, forms = 0, help = 0;
  const first = await wizard({
    "login.reader":":cancel",
    "target.object":() => ["?","help",":help","D-7"][help++],
    "object.form":"advanced","object.advanced":"test-id",
    "object.testId":() => ["duplicate","missing","key"][probes++],
    "object.retry":"revise",
    "control.form":() => forms++ ? "button" : "advanced",
    "control.advanced":"json","control.json":"{",
  });
  expect(first.result).toBe(2);
  expect(first.asked.filter(id => id === "target.object")).toHaveLength(4);
  for (const diagnostic of ["[element_ambiguous]","[absent]","[malformed_locator]"])
    expect(first.messages.join("\n")).toContain(diagnostic);
  const saved = await read(draftPath);
  const firstSession = await read(join(directory,saved.profiles[0].storageState));
  expect(saved).toMatchObject({version:1,target:{objectText:"D-7"},profiles:[{id:"editor"},{id:"reader"}]});
  expect(saved.profiles[1].storageState).toBeUndefined();
  expect(JSON.stringify(saved)).not.toContain(firstSession.cookies[0].value);
  const resumed = await wizard({run:"run"});
  expect(resumed.result,resumed.messages.join("\n")).toBe(0);
  expect(resumed.asked).not.toContain("login.editor");
  const project = await read(projectPath);
  expect(project.profiles[0].storageState).toBe(saved.profiles[0].storageState);
  expect((await read(join(directory,project.profiles[1].storageState))).cookies[0].value).not.toBe(firstSession.cookies[0].value);
  expect(project.screens[0]).toMatchObject({context:"context",identity:"identity"});
  expect(project.screens[0]).not.toHaveProperty("objectContext");
  expect((await cli("validate",projectPath)).status).toBe(0);
  const planned = await cli("plan",projectPath);
  expect(planned.status).toBe(0);
  expect(JSON.parse(planned.stdout).map(p => p.rule.subject)).toEqual(["editor","reader"]);
  const readiness = await cli("doctor",projectPath,"--json");
  expect(readiness.status).toBe(0);
  expect(JSON.parse(readiness.stdout)).toMatchObject({kind:"ui-readiness",ready:true});
  const report = await read(resumed.runs[0].json);
  expect(report).toMatchObject({mode:"run",complete:true,failed:false});
  expect(report.cases.map(item => item.observation.browserSubject)).toEqual(["Morgan Vale","Rae Finch"]);
  expect(await readFile(resumed.runs[0].html,"utf8")).toContain(report.runId);
});

test("entered workspace query survives draft checkpoint, reload and restored navigation",async () => {
  const path = "/documents/7?workspace=Field%20notes&filter=a%2Bb&filter=b+c&empty=";
  await wizard({"target.page":"address","target.path":app.origin+path,"account.form":"cancel"});
  expect((await read(draftPath)).target.path).toBe(path);
  const resumed = await wizard({"account.form":(_question,browser) => {
    expect(browser.contexts()[0].pages()[0].url()).toBe(app.origin+path);
    return "cancel";
  }});
  expect(resumed.asked).toContain("account.form");
  expect(resumed.messages.join("\n")).toContain("?[redacted]");
  expect(resumed.messages.join("\n")).not.toContain("filter=a%2Bb");
});

test("hostname confirmation supports help, backing up and plain cancellation", async () => {
  let origin = 0, confirm = 0, tls = 0;
  const result = await wizard({
    origin:() => ["reading-room.example",app.origin,app.origin][origin++],
    "origin.confirm":() => ["help","back"][confirm++],
    tls:() => [":back","cancel"][tls++],
  });
  expect(result.result).toBe(2);
  expect(result.asked.filter(key => key === "origin.confirm")).toHaveLength(2);
  expect(result.messages.join("\n")).toContain("Compare the proposed HTTPS address");
  expect(await readdir(directory)).not.toContain("onboarding-draft.json");
});

test("resume reviews an old login-page answer and replaces its stale mappings", async () => {
  await wizard({"login.reader":"cancel"});
  const saved = await read(draftPath);
  saved.target = {path:"/login",objectText:"login table"};
  saved.elements.find(element => element.id === "control").locator.name = "Wrong button";
  await write(draftPath,saved);
  let address = 0;
  const fixed = await wizard({
    resume:"edit",recovery:"target",
    "target.page":"address","target.path":() => ["https://other.example/documents/7",app.origin+"/documents/7"][address++],
    "expectation.reader":"enabled",
  });
  expect(fixed.result,fixed.messages.join("\n")).toBe(0);
  expect(fixed.messages.join("\n")).toContain("login table");
  expect(fixed.asked).toContain("control.name");
  expect(fixed.asked).not.toContain("login.editor");
  const project = await read(projectPath);
  expect(project.fixtures[0].path).toBe("/documents/7");
  expect(project.scenarios.map(s => s.assertions[0].check)).toEqual(["enabled","enabled"]);
  expect(targetPath("/documents/7",app.origin)).toBe("/documents/7");
  expect(targetPath("documents/7",app.origin)).toBe("/documents/7");
  expect(targetPath(app.origin+"/documents/7",app.origin)).toBe("/documents/7");
  expect(targetPath("//other.example/documents/7",app.origin)).toBeUndefined();
});

test("wrong page and repeated guesses offer a way to save and ask for help", async () => {
  const result = await wizard({
    "target.page":"address","target.path":"/login","target.object":"login table",
    "account.retry":"assistance",
  });
  expect(result.result).toBe(2);
  expect(result.asked.filter(id => id === "account.form")).toHaveLength(2);
  expect(result.messages.join("\n")).toContain("Ask a technical tester for a unique region");
  expect(result.asked).not.toContain("login.reader");
  expect((await read(draftPath)).target).toMatchObject({path:"/login",objectText:"login table"});
  expect(await readdir(directory)).not.toContain("project.json");
});

test("doctor distinguishes session, identity, missing and ambiguous evidence while leaving permission behavior to run", async () => {
  test.setTimeout(60_000);
  await wizard();
  const project = await read(projectPath);
  project.environment.timeoutMs = 250;
  const [editor,reader] = project.profiles;
  const session = await read(join(directory,reader.storageState));
  async function check(config, code, text) {
    await write(projectPath,config);
    const result = await cli("doctor",projectPath,"--json");
    const diagnostics = JSON.parse(result.stdout).diagnostics;
    expect(result.status).toBe(2);
    expect(diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({level:"blocker",code,message:expect.stringContaining(text)})]));
  }
  await check({...project,profiles:[editor,{...reader,expectedIdentity:"Wrong fictional identity"}],
    screens:project.screens.map(s => ({...s,elements:s.elements.map(e =>
      e.id === s.identity ? {...e,locator:{by:"testId",testId:"subject"}} : e)}))},"text_mismatch","Rae Finch");
  await check({...project,profiles:[editor,{...reader,expectedIdentity:"Wrong fictional identity"}]},"absent","Verify the signed-in account");
  await check({...project,profiles:[editor,{...reader,storageState:"missing.json"}]},"session_file_unavailable","reader");
  for (const [testId,code,message] of [["duplicate","element_ambiguous","2 matching elements"],["missing","absent","0 matches"]]) {
    const config = structuredClone(project);
    config.screens[0].elements.find(e => e.id === "archiveButton").locator = {by:"testId",testId};
    await check(config,code,message);
  }
  const wrongObject = structuredClone(project);
  wrongObject.fixtures[0].objectText = "D-42";
  await check(wrongObject,"text_mismatch",'Prepared object: expected "D-42", observed "D-7"');
  const mismatched = structuredClone(project);
  mismatched.scenarios[1].assertions[0].check = "enabled";
  await write(projectPath,mismatched);
  const doctor = await cli("doctor",projectPath,"--json");
  expect(doctor.status).toBe(0);
  expect(doctor.stdout).not.toMatch(/PASS|FAIL|verdict|demonstrated mismatch/u);
  expect((await cli("run",projectPath,join(directory,"mismatch.json"))).status).toBe(1);
  const absent = structuredClone(project);
  absent.fixtures[0].path += "?reader-control=absent";
  absent.scenarios[1].assertions[0].check = "absent";
  await write(projectPath,absent);
  const missing = await cli("doctor",projectPath,"--json");
  expect(missing.status).toBe(0);
  expect(JSON.parse(missing.stdout).diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({level:"info",profile:"reader",code:"absence_unverified"}),
    expect.objectContaining({level:"info",profile:"editor",code:"element_resolved"}),
  ]));
  app.expire(session.cookies[0].value);
  await check(project,"page_redirected","Identity not evaluated");
  await check({...project,suite:["unknown"]},"invalid_configuration","suite.0");
});

test("advanced handoff stays a draft until the declared prerequisite works, then refresh preserves advanced configuration", async () => {
  const first = await wizard({prerequisites:"advanced"});
  expect(first.result).toBe(2);
  expect(await readdir(directory)).not.toContain("project.json");
  const path = join(directory,"advanced-candidate.json");
  const candidate = await read(path);
  expect(await wizard({advanced:"review"}).catch(error => error.message)).toContain("no additional prerequisites");
  const sample = await read("examples/observe-multiscreen.json");
  candidate.screens.push(sample.screens.find(s => s.id === "workspace-summary"));
  candidate.screens[0].elements.push({id:"owner",within:"detail",locator:{by:"testId",testId:"owner-workspace"}});
  candidate.screens[0].objectContext = "owner";
  const step = {...sample.scenarios[1].steps[0],path:"/workspace/busy",profile:"editor"};
  candidate.scenarios[1].steps = [step];
  await write(path,candidate);
  const blocked = await wizard({advanced:"review"});
  expect(blocked.result).toBe(2);
  expect(blocked.messages.join("\n")).toContain("workspace-idle");
  expect(await readdir(directory)).not.toContain("project.json");
  step.path = "/workspace/overview";
  await write(path,candidate);
  expect((await wizard({advanced:"review"})).result).toBe(0);
  const before = await read(projectPath);
  const previous = join(directory,before.profiles[1].storageState);
  const previousSession = await read(previous);
  app.expire(previousSession.cookies[0].value);
  const cancelled = await wizard({existing:"refresh","existing.profile":"reader","existing.save":"finish"});
  expect(cancelled.result).toBe(0);
  expect(await read(projectPath)).toEqual(before);
  const refreshed = await wizard({existing:"refresh","existing.profile":"reader","existing.save":"update"});
  expect(refreshed.result).toBe(0);
  const after = await read(projectPath);
  expect(after.profiles[1].storageState).not.toBe(before.profiles[1].storageState);
  before.profiles[1].storageState = after.profiles[1].storageState;
  expect(after).toEqual(before);
  expect(await read(previous)).toEqual(previousSession);
  expect((await cli("doctor",projectPath)).status).toBe(0);
});

test("no terminal is diagnosed and a failed final save preserves existing files and the draft", async () => {
  const noninteractive = await cli("onboard");
  expect(noninteractive.status).toBe(2);
  expect(noninteractive.stderr).toContain("interactive terminal");
  const problem = await wizard({save:async () => {
    await mkdir(projectPath);
    await writeFile(join(projectPath,"keep.txt"),"existing file");
    return "save";
  }}).catch(error => error);
  expect(problem).toBeInstanceOf(Error);
  expect(await readFile(join(projectPath,"keep.txt"),"utf8")).toBe("existing file");
  expect((await read(draftPath)).elements.length).toBeGreaterThan(0);
  expect((await readdir(directory)).filter(filename => filename.endsWith(".tmp"))).toEqual([]);
});

test("manual onboarding shares isolated login pages with readiness and immediate execution",async () => {
  const tabs = new Map();
  const controller = new AbortController();
  const login = name => async (_q,browser) => {
    const page = browser.contexts().at(-1).pages()[0];
    tabs.set(name,page);
    await page.getByRole("button",{name}).click();
    await page.waitForURL("**/documents/7");
    return "done";
  };
  const flow = await wizard({"auth.mode":"manual","manual.login.editor":login("Morgan Vale"),
    "manual.login.reader":login("Rae Finch"),run:"run"},controller.signal,async (path,_json,_html,live) => {
    const project = uiProject.parse(await read(path));
    for (const profile of project.profiles) {
      expect(profile.storageState).toBeUndefined();
      expect(await live.page(project.environment,profile)).toBe(tabs.get(profile.expectedIdentity));
    }
    const rows = [];
    await collectUI(project,path,observationPlan(project),o => rows.push(o),controller.signal,"observe",live);
    expect(rows.map(o => o.browserSubject)).toEqual(["Morgan Vale","Rae Finch"]);
    expect(rows.every(o => o.uiChecks.find(r => r.group === "permission").outcome === "PASS")).toBe(true);
    return 0;
  });
  expect(flow.result,flow.messages.join("\n")).toBe(0);
  expect(flow.asked.filter(q => q.startsWith("manual.login"))).toHaveLength(2);
  expect([...tabs.values()].every(page => page.isClosed())).toBe(true);
});
