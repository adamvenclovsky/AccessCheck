import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { onboard } from "../dist/onboard.js";
import { launchUI } from "../dist/ui-observation.js";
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

async function wizard(answers = {},signal = new AbortController().signal) {
  const messages = [], asked = [], runs = [];
  let browser;
  const defaults = {
    directory,name:"reading-room",origin:app.origin,"identity.0":"Morgan Vale","identity.1":"Rae Finch",
    "target.path":"/documents/7","target.object":"D-7","target.context":"yes","target.contextText":"Field notes",
    "control.id":"archiveButton","expectation.editor":"enabled","expectation.reader":"disabled",
    "account.testId":"account","detail.form":"role","detail.role":"main","detail.name":"Document",
    "identity.form":"account-text","ready.form":"role","ready.role":"heading","ready.name":"Spring index",
    "object.testId":"key","context.testId":"workspace","control.form":"role","control.role":"button","control.name":"Archive",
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
        const identity = id === "login.editor" ? "Morgan Vale" : "Rae Finch";
        await page.getByRole("button",{name:identity}).click();
        await page.waitForURL("**/documents/7");
        return "done";
      }
      if (id in defaults) return defaults[id];
      if (question.defaultValue !== undefined) return "";
      throw Error("No scripted answer for "+id);
    },
  },signal,async (project,json,html) => {
    runs.push({project,json,html});
    return (await cli("run",project,json,"--html",html)).status;
  },async () => browser = await launchUI());
  return {result,messages,asked,runs};
}

test("resumes a captured session and runs a generated project using real isolated browser logins", async () => {
  const first = await wizard({"login.reader":":cancel"});
  expect(first.result).toBe(2);
  const saved = await read(draftPath);
  const firstSession = await read(join(directory,saved.profiles[0].storageState));
  expect(saved).toMatchObject({version:1,target:{objectText:"D-7"},profiles:[{id:"editor"},{id:"reader"}]});
  expect(saved.profiles[1].storageState).toBeUndefined();
  expect(JSON.stringify(saved)).not.toContain(firstSession.cookies[0].value);
  let probes = 0, forms = 0;
  const resumed = await wizard({
    run:"run",
    "object.testId":() => ["duplicate","missing","key"][probes++],
    "control.form":() => forms++ ? "role" : "json",
    "control.json":"{",
  });
  expect(resumed.result,resumed.messages.join("\n")).toBe(0);
  expect(resumed.messages.join("\n")).toMatch(/\[element_ambiguous\][\s\S]*\[absent\][\s\S]*\[malformed_locator\]/u);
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
  await check(project,"page_redirected","recapture");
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
