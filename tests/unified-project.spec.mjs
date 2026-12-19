import { test, expect } from "@playwright/test";
import { execFile, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { bindingKey, loginKey, readIntent, scopeKey } from "../dist/intent.js";
import { Prompts } from "../dist/onboard-input.js";
import { onboardProject } from "../dist/project-onboard.js";

const exec = promisify(execFile);
const cliPath = resolve("dist/cli.js");
const example = resolve("examples/team-docs-project");
const teamDocs = resolve("test-apps/team-docs/server.mjs");
const bobToken = "teamdocs-bob-token";
const bobPassword = "bob-pass";
const apiVariable = "TEAM_DOCS_BOB_API_TOKEN_FOR_TEST";
const credentials = credentialsFor({
  TEAM_DOCS_BOB_USER: "bob", TEAM_DOCS_BOB_PASSWORD: bobPassword, TEAM_DOCS_API_BOB_TOKEN: bobToken,
});
const cleanEnv = { ...process.env };
for (const name of ["TEAM_DOCS_BOB_USER","TEAM_DOCS_BOB_PASSWORD","TEAM_DOCS_API_BOB_TOKEN",apiVariable]) delete cleanEnv[name];

function credentialsFor(entries) {
  return Object.entries(entries).map(([name,value]) => name + "=" + value + "\n").join("");
}
const json = async path => JSON.parse(await readFile(path,"utf8"));

async function cli(folder, args, env = {}) {
  try {
    return { code: 0, ...await exec(process.execPath,[cliPath,...args],{
      cwd:folder, env:{...cleanEnv,...env}, timeout:20000,
    }) };
  } catch (error) {
    if (error.killed || typeof error.code !== "number") throw error;
    return { code:error.code, stdout:error.stdout, stderr:error.stderr };
  }
}

let folder;
test.beforeEach(async () => { folder = await mkdtemp(join(tmpdir(),"accesscheck-milestone-")); });
test.afterEach(async () => {
  await rm(folder,{recursive:true,force:true});
});

async function onboard(answers) {
  const messages = [];
  const prompts = new Prompts({
    show: line => messages.push(line),
    answer: async question => {
      const {id, answer} = answers.shift();
      expect(question.id).toBe(id);
      return typeof answer === "function" ? answer() : answer;
    },
  },new AbortController().signal);
  const status = await onboardProject(prompts,folder,{
    setupUI: async () => { throw Error("Unexpected UI mapping"); },
    command: async args => {
      const result = await cli(folder,args);
      messages.push(result.stdout,result.stderr);
      return result.code;
    },
    trial: async () => { throw Error("Unexpected API trial"); },
  });
  return {status, messages:messages.join("\n")};
}

async function startTeamDocs(mode = "") {
  const child = spawn(process.execPath,[teamDocs],{
    env:{ ...cleanEnv, PORT:"0", BUG_MODE:mode }, stdio:["ignore","pipe","pipe"],
  });
  try {
    const origin = await new Promise((resolve,reject) => {
      const timer = setTimeout(() => reject(Error("Team Docs did not start")),10000);
      let output = "";
      child.stdout.on("data",chunk => {
        output += String(chunk);
        const address = output.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
        if (address) { clearTimeout(timer); resolve(address); }
      });
      child.once("error",error => { clearTimeout(timer); reject(error); });
      child.once("exit",code => { clearTimeout(timer); reject(Error("Team Docs exited with "+code)); });
    });
    return { origin, close: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = once(child,"exit");
        child.kill();
        await stopped;
      }
    } };
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  }
}

async function prepareTeamDocs(origin) {
  await cp(example,folder,{recursive:true});
  for (const name of ["checks.yaml","api-checks.yaml"]) {
    const path = join(folder,name);
    await writeFile(path,(await readFile(path,"utf8")).replace("http://127.0.0.1:4176",origin));
  }
  const intent = await readIntent(join(folder,"checks.yaml"));
  const path = join(folder,"checks-mappings.json");
  const mappings = await json(path);
  const check = intent.checks[0];
  const binding = mappings.bindings[check.id];
  binding.key = bindingKey(intent,check);
  binding.scope = scopeKey(intent,check);
  mappings.loginForms = { [loginKey(intent)]:Object.values(mappings.loginForms)[0] };
  await writeFile(path,JSON.stringify(mappings));
  await writeFile(join(folder,"credentials.env"),credentials);
}

async function projectRun(expected, env = {}, ...options) {
  const before = await readdir(join(folder,"results")).catch(() => []);
  const run = await cli(tmpdir(),["run",folder,"--non-interactive",...options],env);
  expect(run.code,run.stdout+run.stderr).toBe(expected);
  const after = await readdir(join(folder,"results"));
  const [name] = after.filter(name => !before.includes(name) && !name.endsWith(".json") && !name.endsWith(".html"));
  const output = join(folder,"results",name);
  const summary = await json(join(output,"project.json"));
  expect(summary.exitCode).toBe(expected);
  const html = await readFile(join(output,"project.html"),"utf8");
  let content = run.stdout+run.stderr+html+JSON.stringify(summary);
  for (const component of summary.components) {
    if (component.json) content += await readFile(join(output,component.json),"utf8");
    if (component.html) {
      expect(html).toContain(`href="${component.html}"`);
      content += await readFile(join(output,component.html),"utf8");
    }
  }
  expect(content).not.toContain(bobToken);
  expect(content).not.toContain(bobPassword);
  return { summary, output, run };
}

test("API-only onboarding writes a starter and reloads edited configuration and credentials", async () => {
  const first = await onboard([
    {id:"project.create",answer:"api"},{id:"project.action",answer:"validate"},{id:"project.action",answer:"finish"},
  ]);
  expect(first).toMatchObject({status:0});
  expect(first.messages).toContain("replace the REPLACE_ME template values");
  const config = join(folder,"api-checks.yaml");
  await writeFile(config,(await readFile(join(example,"api-checks.yaml"),"utf8")).replace("TEAM_DOCS_API_BOB_TOKEN",apiVariable));
  const second = await onboard([
    {id:"project.action",answer:"validate"},{id:"project.action",answer:"credentials"},
    {id:"project.action",answer:async () => {
      const contents = await readFile(join(folder,"credentials.env"),"utf8");
      expect(contents).toContain(apiVariable+"=");
      await writeFile(join(folder,"credentials.env"),contents.replace(apiVariable+"=",apiVariable+"=local-fictional")+"UNRELATED=keep\n");
      return "credentials";
    }},
    {id:"project.action",answer:"finish"},
  ]);
  expect(second.messages).toContain("Valid API YAML");
  expect(second.messages).toContain(apiVariable+" available");
  expect(second.messages).not.toContain("local-fictional");
  const file = await readFile(join(folder,"credentials.env"),"utf8");
  expect(file.match(new RegExp(apiVariable,"gu"))).toHaveLength(1);
  expect(file).toContain("UNRELATED=keep");
  expect((await cli(folder,["plan","."])).code).toBe(0);
});

test("adding API preserves legacy UI configuration, mappings, credentials, and draft", async () => {
  for (const name of ["checks.yaml","checks-mappings.json"])
    await writeFile(join(folder,name),await readFile(join(example,name)));
  await writeFile(join(folder,"credentials.env"),credentials);
  await writeFile(join(folder,"onboarding-draft.json"),'{"unfinished":true}\n');
  const names = await readdir(folder);
  const original = await Promise.all(names.map(name => readFile(join(folder,name),"utf8")));
  const result = await onboard([{id:"project.action",answer:"add-api"},{id:"project.action",answer:"finish"}]);
  expect(result.status).toBe(0);
  expect(await readFile(join(folder,"accesscheck.yaml"),"utf8")).toContain("api: api-checks.yaml");
  expect(await Promise.all(names.map(name => readFile(join(folder,name),"utf8")))).toEqual(original);
  expect((await cli(folder,["plan","checks.yaml"])).code).toBe(0);
});

test("API YAML reports malformed input, unsupported fields, and invalid references", async () => {
  await writeFile(join(folder,"accesscheck.yaml"),"api: api-checks.yaml\n");
  const source = await readFile(join(example,"api-checks.yaml"),"utf8");
  for (const [input,message] of [
    ["environment: [\n","malformed YAML"],
    [source.replace("method: GET","method: POST"),"method"],
    [source.replace("method: GET","method: GET\n    body: {}"),"unsupported fields body"],
    [source.replace("account: bob","account: unknown"),"Unknown account"],
    [source.replace("request: document.read","request: unknown.read"),"Unknown request"],
    [source.replace("suite: [bob-own-document","suite: [unknown-scenario"),"Unknown scenario"],
  ]) {
    await writeFile(join(folder,"api-checks.yaml"),input);
    const result = await cli(folder,["validate","."]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
  }
});

test("API doctor checks only identity and honors environment credentials over the file", async () => {
  const requests = [];
  const server = createServer((req,res) => {
    requests.push(req.url);
    res.setHeader("Content-Type","application/json");
    const body = req.url === "/api/me"
      ? {id:req.headers.authorization === "Bearer environment-fictional" ? "bob" : "private-response-value"}
      : {document:{id:req.headers.authorization}};
    res.end(JSON.stringify(body));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    await writeFile(join(folder,"accesscheck.yaml"),"api: api-checks.yaml\n");
    const source = await readFile(join(example,"api-checks.yaml"),"utf8");
    await writeFile(join(folder,"api-checks.yaml"),source.replace("http://127.0.0.1:4176",`http://127.0.0.1:${server.address().port}`));
    await writeFile(join(folder,"credentials.env"),"TEAM_DOCS_API_BOB_TOKEN=local-fictional\n");
    const args = ["doctor",".","--json","--non-interactive"];
    const verified = await cli(folder,args,{TEAM_DOCS_API_BOB_TOKEN:"environment-fictional"});
    expect(verified.code,verified.stderr).toBe(0);
    expect(JSON.parse(verified.stdout)).toMatchObject({ready:true,components:[{component:"api",ready:true,diagnostics:[{code:"identity_verified"}]}]});
    const mismatch = await cli(folder,args);
    expect(mismatch.code).toBe(2);
    expect(mismatch.stdout).toContain("identity_mismatch");
    for (const secret of ["environment-fictional","local-fictional","private-response-value"])
      expect(verified.stdout+verified.stderr+mismatch.stdout+mismatch.stderr).not.toContain(secret);
    expect(requests).toEqual(["/api/me","/api/me"]);
    const trial = await projectRun(1,{TEAM_DOCS_API_BOB_TOKEN:"environment-fictional"},"--api-scenario","bob-own-document");
    expect(trial.summary.components).toMatchObject([{component:"api",complete:true,failed:true}]);
    for (const name of ["api.json","api.html"])
      expect(await readFile(join(trial.output,name),"utf8")).not.toContain("environment-fictional");
    expect(requests.slice(2)).toEqual(["/api/me","/api/documents/doc-mkt-2"]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("fresh Team Docs project validates, checks readiness, runs, and selects a trial suite", async () => {
  const app = await startTeamDocs();
  try {
    await prepareTeamDocs(app.origin);
    expect((await cli(folder,["validate","."])).code).toBe(0);
    const doctor = await cli(folder,["doctor",".","--json","--non-interactive"]);
    expect(doctor.code,doctor.stdout+doctor.stderr).toBe(0);
    expect(JSON.parse(doctor.stdout).components.map(c => [c.component,c.ready])).toEqual([["ui",true],["api",true]]);
    const full = await projectRun(0);
    expect(full.summary.components).toMatchObject([{component:"ui",complete:true},{component:"api",complete:true}]);
    const config = await readFile(join(folder,"api-checks.yaml"),"utf8");
    const trial = await projectRun(0,{},"--api-scenario","bob-own-document");
    expect((await json(join(trial.output,"api.json"))).cases.map(c => c.caseId)).toEqual(["bob-own-document"]);
    expect(await readFile(join(folder,"api-checks.yaml"),"utf8")).toBe(config);
    await unlink(join(folder,"accesscheck.yaml"));
    const legacy = await projectRun(0);
    expect(legacy.summary.components).toMatchObject([{component:"ui",complete:true}]);
    expect(legacy.summary.components[0].json).toMatch(/^\.\.\/run-.*\.json$/u);
  } finally { await app.close(); }
});

for (const variant of [
  {label:"API leak retains completed UI",mode:"api_leak",exit:1,ui:true,api:true,failed:true},
  {label:"manual UI blocks but API completes",mode:"",manual:true,exit:2,ui:false,api:true,failed:false},
  {label:"missing token retains completed UI",mode:"",noToken:true,exit:2,ui:true,api:false,failed:false},
  {label:"API mismatch takes precedence over missing UI config",mode:"api_leak",noUI:true,exit:1,ui:false,api:true,failed:true},
]) {
  test(variant.label,async () => {
    const app = await startTeamDocs(variant.mode);
    try {
      await prepareTeamDocs(app.origin);
      const path = join(folder,"checks.yaml");
      if (variant.manual) await writeFile(path,(await readFile(path,"utf8")).replace("sign_in: form","sign_in: manual"));
      if (variant.noUI) await unlink(path);
      const report = await projectRun(variant.exit,variant.noToken ? {TEAM_DOCS_API_BOB_TOKEN:""} : {});
      expect(report.summary.components).toMatchObject([
        {component:"ui",complete:variant.ui,failed:false},
        {component:"api",complete:variant.api,failed:variant.failed},
      ]);
      if (variant.manual) expect(report.run.stderr).toContain("Use form or saved sign-in with --non-interactive");
      if (variant.noUI) expect(report.run.stderr).toContain("Missing checks.yaml");
      if (variant.noToken) expect(report.run.stderr).toContain("Token variable TEAM_DOCS_API_BOB_TOKEN");
    } finally { await app.close(); }
  });
}

test("canceling a project run keeps both summary entries and does not start API", async () => {
  const app = await startTeamDocs();
  try {
    await prepareTeamDocs(app.origin);
    const child = fork(cliPath,["run",folder,"--non-interactive"],{silent:true,env:cleanEnv});
    child.stdout.resume();
    let output = "";
    child.stderr.on("data",chunk => {
      output += String(chunk);
      if (child.connected && output.includes("Running UI only checks") && !output.includes("Cancel sent")) {
        output += "Cancel sent";
        child.send("cancel");
      }
    });
    const [exit] = await once(child,"close",{signal:AbortSignal.timeout(20000)});
    expect(exit,output).toBe(2);
    const [name] = await readdir(join(folder,"results"));
    const summary = await json(join(folder,"results",name,"project.json"));
    expect(summary).toMatchObject({canceled:true,components:[{component:"ui"},{component:"api",message:"Canceled before this component started."}]});
    expect(output).not.toContain("Running API only checks");
  } finally { await app.close(); }
});
