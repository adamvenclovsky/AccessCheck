import { test, expect } from "@playwright/test";
import { execFile, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { parse, stringify } from "yaml";
import { bindingKey, loginKey, readIntent, scopeKey } from "../dist/intent.js";

const cli = resolve("dist/cli.js");
const exec = promisify(execFile);
const example = resolve("examples/team-docs-create-delete");
const credentials = { TEAM_DOCS_API_ALICE_TOKEN:"teamdocs-alice-token", TEAM_DOCS_API_BOB_TOKEN:"teamdocs-bob-token",
  TEAM_DOCS_API_CHARLIE_TOKEN:"teamdocs-charlie-token" };
const outcomes = report => Object.fromEntries(report.cases[0].checks
  .filter(row => ["api","state","cleanup"].includes(row.layer)).map(row => [row.layer,row.outcome]));

async function server(mode = "") {
  const child = spawn(process.execPath,[resolve("test-apps/team-docs/server.mjs")],{
    env:{...process.env,PORT:"0",BUG_MODE:mode},stdio:["ignore","pipe","pipe"],
  });
  let log = "";
  child.stdout.on("data",chunk => {log += chunk;});
  const closed = once(child,"exit");
  const close = async () => {if (child.exitCode === null && child.signalCode === null) child.kill(); await closed;};
  const wait = async pattern => {
    const signal = AbortSignal.timeout(10000);
    for (;;) {
      const match = pattern.exec(log);
      if (match) return match;
      if (child.exitCode !== null) throw Error("Team Docs exited early");
      await once(child.stdout,"data",{signal});
    }
  };
  try {
    const [,origin] = await wait(/(http:\/\/127\.0\.0\.1:\d+)/u);
    return {origin,wait,close, writes:method => log.match(new RegExp("Team Docs lifecycle "+method,"gu"))?.length ?? 0};
  } catch (error) {await close(); throw error;}
}

async function project(info, origin) {
  const folder = info.outputPath("project");
  await cp(example,folder,{recursive:true});
  const path = join(folder,"api-checks.yaml");
  await writeFile(path,(await readFile(path,"utf8")).replace("http://127.0.0.1:4176",origin));
  return {folder,path};
}

async function invoke(args, env = {}) {
  try {
    return {code:0,...await exec(process.execPath,[cli,...args],{env:{...process.env,...credentials,...env},timeout:12000})};
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return {code:error.code,stdout:error.stdout,stderr:error.stderr};
  }
}

async function detailed(directory, output = "") {
  const json = await readFile(join(directory,"api.json"),"utf8");
  const html = await readFile(join(directory,"api.html"),"utf8");
  for (const secret of ["teamdocs-alice-","teamdocs-bob-","teamdocs-charlie-","accesscheck-","temporary-","Temporary lifecycle document"])
    expect((json+html+output).includes(secret), "Reports and CLI omit credential markers and raw payload").toBe(false);
  return {report:JSON.parse(json),path:join(directory,"api.json")};
}

async function run(folder, scenario, expected, env) {
  const result = await invoke(["run",folder,"--non-interactive","--api-scenario",scenario],env);
  expect(result.code,result.stdout+result.stderr).toBe(expected);
  const output = result.stdout.match(/^Project summary saved to (.*)[\\/]project\.html\r?$/mu)?.[1];
  expect(output).toBeTruthy();
  return detailed(output,result.stdout+result.stderr);
}

async function documents(app) {
  const result = await fetch(app.origin+"/api/documents",{headers:{Authorization:"Bearer "+credentials.TEAM_DOCS_API_ALICE_TOKEN}});
  expect(result.status).toBe(200);
  return (await result.json()).documents;
}

const pass = "PASS", fail = "FAIL", incomplete = "INCONCLUSIVE", skipped = "NOT_RUN", noCleanup = "NOT_APPLICABLE";

test("healthy CREATE and DELETE permissions are repeatable and leave seed data intact", async ({},info) => {
  const app = await server();
  try {
    const {folder} = await project(info,app.origin);
    const before = await documents(app);
    for (const [scenario,cleanup] of [
      ["allowed-create",pass],["forbidden-create",noCleanup],
      ["allowed-delete",noCleanup],["forbidden-delete",pass],["allowed-create",pass],
    ]) {
      const {report} = await run(folder,scenario,0);
      expect(report).toMatchObject({complete:true,failed:false});
      expect(outcomes(report)).toEqual({api:pass,state:pass,cleanup});
      expect(await documents(app)).toEqual(before);
    }
    expect(app.writes("POST")).toBe(5);
    expect(app.writes("DELETE")).toBe(5);
  } finally {await app.close();}
});

for (const [mode,scenario,code,api,state,cleanup,left] of [
  ["create_reject_mutates","forbidden-create",1,pass,fail,pass,0],
  ["create_missing","allowed-create",1,pass,fail,noCleanup,0],
  ["create_wrong_value","allowed-create",1,pass,fail,pass,0],
  ["delete_reject_mutates","forbidden-delete",1,pass,fail,noCleanup,0],
  ["delete_kept","allowed-delete",1,pass,fail,pass,0],
  ["create_hold","allowed-create",2,incomplete,pass,pass,0],
  ["create_hold_missing","allowed-create",2,incomplete,incomplete,incomplete,0],
  ["create_async_mutates","forbidden-create",1,incomplete,fail,pass,0],
  ["delete_hold_allowed","allowed-delete",2,incomplete,incomplete,pass,0],
  ["lifecycle_lookup_invalid","allowed-create",2,pass,incomplete,incomplete,1],
  ["lifecycle_lookup_partial","allowed-create",2,pass,incomplete,incomplete,1],
  ["lifecycle_reader_lost","allowed-create",2,pass,incomplete,incomplete,1],
  ["delete_verify_lost","forbidden-delete",2,pass,incomplete,incomplete,1],
  ["lifecycle_cleanup_failure","allowed-create",2,pass,pass,incomplete,1],
  ["lifecycle_hold_cleanup","allowed-create",2,pass,pass,incomplete,1],
  ["create_reject_mutates_cleanup_failure","forbidden-create",1,pass,fail,incomplete,1],
]) {
  test(`${mode} reports response, state and cleanup separately`,async ({},info) => {
    const app = await server(mode);
    try {
      const {folder} = await project(info,app.origin);
      const before = await documents(app);
      const {report} = await run(folder,scenario,code);
      expect(outcomes(report)).toEqual({api,state,cleanup});
      expect(report.failed).toBe(code === 1);
      if ([api,state,cleanup].includes(incomplete)) expect(report.complete).toBe(false);
      expect(app.writes("POST")).toBe(1);
      const after = await documents(app);
      expect(after.filter(doc => doc.lifecycle)).toHaveLength(left);
      expect(after.filter(doc => !doc.lifecycle)).toEqual(before);
      if (mode === "lifecycle_hold_cleanup")
        expect(report.cases[0].checks.find(row => row.layer === "cleanup").reason).toContain("time budget");
    } finally {await app.close();}
  });
}

for (const [mode,scenario,method,deletes] of [
  ["create_hold","allowed-create","POST",1],
  ["delete_hold_action","forbidden-delete","DELETE",2],
]) {
  test(`cancellation during tested ${method} stops the trial and cleans up within budget`,async ({},info) => {
    const app = await server(mode);
    try {
      const {folder} = await project(info,app.origin);
      const before = await documents(app);
      const child = fork(cli,["run",folder,"--non-interactive","--api-scenario",scenario],{
        env:{...process.env,...credentials},silent:true,
      });
      let output = "";
      for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk => {output += chunk;});
      const closed = once(child,"close",{signal:AbortSignal.timeout(10000)});
      try {
        await app.wait(new RegExp("Team Docs lifecycle "+method,"u"));
        child.send("cancel");
        expect((await closed)[0]).toBe(2);
        const [directory] = await readdir(join(folder,"results"));
        const {report} = await detailed(join(folder,"results",directory),output);
        expect(outcomes(report)).toEqual({api:incomplete,state:skipped,cleanup:pass});
        expect(app.writes("POST")).toBe(1);
        expect(app.writes("DELETE")).toBe(deletes);
        expect(await documents(app)).toEqual(before);
      } finally {if (child.exitCode === null && child.signalCode === null) child.kill();}
    } finally {await app.close();}
  });
}

test("validation and planning are offline, doctor and missing credentials make no writes",async ({},info) => {
  const app = await server();
  try {
    const {folder,path} = await project(info,app.origin);
    const config = await readFile(path,"utf8");
    for (const invalid of [
      config.replace("method: POST","method: PUT"),
      config.replace("?marker={marker}","?marker=static"),
      config.replace("byIdPath: /api/test-fixtures?id={fixtureId}","byIdPath: //outside.invalid?id={fixtureId}"),
      config.replace("markerPointer: /marker","markerPointer: invalid"),
      config.replace("account: charlie # Complete read access","account: alice # Complete read access"),
    ]) {
      await writeFile(path,invalid);
      expect((await invoke(["validate",folder])).code).toBe(2);
      expect((await invoke(["run",folder,"--non-interactive"])).code).toBe(2);
    }
    await writeFile(path,config);
    expect((await invoke(["validate",folder])).code).toBe(0);
    const plan = await invoke(["plan",folder]);
    expect(plan.code).toBe(0);
    expect(plan.stdout).not.toContain("Temporary lifecycle document");
    const doctor = await invoke(["doctor",folder,"--json","--non-interactive"]);
    expect(doctor.code,doctor.stderr).toBe(0);
    expect(JSON.parse(doctor.stdout).components[0].diagnostics.map(d => d.profile).sort()).toEqual(["alice","bob","charlie"]);
    const {report} = await run(folder,"allowed-create",2,{TEAM_DOCS_API_CHARLIE_TOKEN:""});
    expect(outcomes(report)).toEqual({api:skipped,state:skipped,cleanup:skipped});
    expect(app.writes("POST")+app.writes("DELETE")).toBe(0);
  } finally {await app.close();}
});

test("comparison treats a revised CREATE assertion as a changed test",async ({},info) => {
  const app = await server("create_wrong_value");
  try {
    const {folder,path} = await project(info,app.origin);
    const old = await run(folder,"allowed-create",1);
    await writeFile(path,(await readFile(path,"utf8")).replace("equals: Temporary lifecycle document","equals: Wrong title"));
    const current = await run(folder,"allowed-create",0);
    const out = info.outputPath("comparison.json");
    expect((await invoke(["compare",old.path,current.path,out])).code).toBe(0);
    const comparison = JSON.parse(await readFile(out,"utf8"));
    expect(comparison.entries).toMatchObject([{change:"test-changed",before:"FAIL",after:"PASS"}]);
  } finally {await app.close();}
});

test("blocked CREATE and DELETE retain sibling GET, PATCH and UI results",async ({},info) => {
  const app = await server();
  try {
    const {folder,path} = await project(info,app.origin);
    const bundled = parse(await readFile(path,"utf8"));
    const patch = parse(await readFile("examples/team-docs-mutation/api-checks.yaml","utf8"));
    const checked = parse(await readFile("examples/team-docs-project/api-checks.yaml","utf8"));
    bundled.requests = checked.requests;
    bundled.scenarios.push(checked.scenarios[0],patch.scenarios[0]);
    bundled.suite = ["allowed-create",checked.scenarios[0].id,"allowed-delete",patch.scenarios[0].id];
    await writeFile(path,stringify(bundled));
    const intentPath = join(folder,"checks.yaml");
    await writeFile(intentPath,(await readFile("examples/team-docs-project/checks.yaml","utf8"))
      .replace("http://127.0.0.1:4176",app.origin));
    const intent = await readIntent(intentPath);
    const mappings = JSON.parse(await readFile("examples/team-docs-project/checks-mappings.json","utf8"));
    const check = intent.checks[0];
    Object.assign(mappings.bindings[check.id],{key:bindingKey(intent,check),scope:scopeKey(intent,check)});
    mappings.loginForms = {[loginKey(intent)]:Object.values(mappings.loginForms)[0]};
    await writeFile(join(folder,"checks-mappings.json"),JSON.stringify(mappings));
    await writeFile(join(folder,"accesscheck.yaml"),"ui: checks.yaml\napi: api-checks.yaml\n");
    const command = await invoke(["run",folder,"--non-interactive"],{
      TEAM_DOCS_API_CHARLIE_TOKEN:"", TEAM_DOCS_BOB_USER:"bob", TEAM_DOCS_BOB_PASSWORD:"bob-pass",
    });
    expect(command.code,command.stdout+command.stderr).toBe(2);
    const [directory] = await readdir(join(folder,"results"));
    const output = join(folder,"results",directory);
    const summary = JSON.parse(await readFile(join(output,"project.json"),"utf8"));
    expect(summary.components).toMatchObject([{component:"ui",complete:true},{component:"api",complete:false}]);
    const report = JSON.parse(await readFile(join(output,"api.json"),"utf8"));
    expect(report.cases.map(item => [item.complete,item.failed])).toEqual([[false,false],[true,false],[false,false],[true,false]]);
    expect(app.writes("POST")+app.writes("DELETE")).toBe(0);
  } finally {await app.close();}
});
