import { test, expect } from "@playwright/test";
import { execFile, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const cli = resolve("dist/cli.js");
const exec = promisify(execFile);
const example = resolve("examples/team-docs-mutation");
const credentials = { TEAM_DOCS_API_ALICE_TOKEN:"teamdocs-alice-token", TEAM_DOCS_API_BOB_TOKEN:"teamdocs-bob-token" };
const find = (report, layer, aspect) => report.cases[0].checks.find(c => c.layer === layer && (!aspect || c.aspect === aspect));

async function line(stream, pattern) {
  let output = "";
  let resolveLine;
  const ready = new Promise(resolve => { resolveLine = resolve; });
  const read = chunk => {
    output += chunk.toString();
    const match = pattern.exec(output);
    if (match) resolveLine(match);
  };
  stream.on("data",read);
  try {
    return await Promise.race([ready,once(stream,"close",{signal:AbortSignal.timeout(10000)}).then(() => {
      throw Error("Team Docs exited before the expected event");
    })]);
  } finally { stream.off("data",read); }
}

async function server(mode = "") {
  const child = spawn(process.execPath,[resolve("test-apps/team-docs/server.mjs")],{
    env:{...process.env,PORT:"0",BUG_MODE:mode},stdio:["ignore","pipe","pipe"],
  });
  const closed = once(child,"exit");
  const close = async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed; };
  try {
    const [,origin] = await line(child.stdout,/(http:\/\/127\.0\.0\.1:\d+)/u);
    return {origin, event:pattern => line(child.stdout,pattern), close};
  } catch (error) { await close(); throw error; }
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

async function detailed(directory) {
  const json = await readFile(join(directory,"api.json"),"utf8");
  const html = await readFile(join(directory,"api.html"),"utf8");
  return {report:JSON.parse(json), html, json, path:join(directory,"api.json")};
}

async function run(folder, scenario, expected, env) {
  const result = await invoke(["run",folder,"--non-interactive","--api-scenario",scenario],env);
  expect(result.code,result.stdout+result.stderr).toBe(expected);
  const output = result.stdout.match(/^Project summary saved to (.*)[\\/]project\.html\r?$/mu)?.[1];
  expect(output).toBeTruthy();
  const detail = await detailed(output);
  for (const secret of [...Object.values(credentials),"accesscheck-","temporary-"])
    expect((detail.json+detail.html+result.stdout+result.stderr).includes(secret)).toBe(false);
  return detail;
}

async function list(app) {
  const result = await fetch(app.origin+"/api/documents",{headers:{Authorization:"Bearer "+credentials.TEAM_DOCS_API_ALICE_TOKEN}});
  expect(result.status).toBe(200);
  return (await result.json()).documents;
}

test("Team Docs mutation template passes both scenarios and repeat runs preserve seed data",async ({},info) => {
  const app = await server();
  try {
    const {folder} = await project(info,app.origin);
    const before = await list(app);
    for (const scenario of ["owner-update","forbidden-update","owner-update"]) {
      const {report,html} = await run(folder,scenario,0);
      expect(report).toMatchObject({complete:true,failed:false});
      expect(find(report,"api").outcome).toBe("PASS");
      expect(find(report,"state").outcome).toBe("PASS");
      expect(find(report,"cleanup").outcome).toBe("PASS");
      expect(html).toContain("independently read state");
      expect(await list(app)).toEqual(before);
    }
  } finally { await app.close(); }
});

for (const variant of [
  {mode:"mutation_unauthorized",scenario:"forbidden-update",code:1,api:"FAIL",state:"FAIL",cleanup:"PASS",complete:true},
  {mode:"mutation_reject_mutates",scenario:"forbidden-update",code:1,api:"PASS",state:"FAIL",cleanup:"PASS",complete:true},
  {mode:"mutation_wrong_state",scenario:"owner-update",code:1,api:"PASS",state:"FAIL",cleanup:"PASS",complete:true},
  {mode:"mutation_prepare_failure",scenario:"owner-update",code:2,api:"NOT_RUN",state:"NOT_RUN",cleanup:"INCONCLUSIVE",complete:false},
  {mode:"mutation_initial_failure",scenario:"owner-update",code:2,api:"NOT_RUN",state:"NOT_RUN",cleanup:"PASS",complete:false},
  {mode:"mutation_conflicting_id",scenario:"owner-update",code:2,api:"NOT_RUN",state:"NOT_RUN",cleanup:"INCONCLUSIVE",complete:false},
  {mode:"mutation_verify_failure",scenario:"owner-update",code:2,api:"PASS",state:"INCONCLUSIVE",cleanup:"PASS",complete:false},
  {mode:"mutation_verify_failure",scenario:"forbidden-update",code:1,api:"FAIL",state:"INCONCLUSIVE",cleanup:"PASS",complete:false},
  {mode:"mutation_cleanup_failure",scenario:"owner-update",code:2,api:"PASS",state:"PASS",cleanup:"INCONCLUSIVE",complete:false},
  {mode:"mutation_reject_mutates_cleanup_failure",scenario:"forbidden-update",code:1,api:"PASS",state:"FAIL",cleanup:"INCONCLUSIVE",complete:false},
  {mode:"mutation_hold_cleanup",scenario:"owner-update",code:2,api:"PASS",state:"PASS",cleanup:"INCONCLUSIVE",complete:false},
]) {
  test(`${variant.mode} with ${variant.scenario}`,async ({},info) => {
    const app = await server(variant.mode);
    try {
      const {folder} = await project(info,app.origin);
      const before = await list(app);
      const {report} = await run(folder,variant.scenario,variant.code);
      expect(report).toMatchObject({complete:variant.complete,failed:variant.code === 1});
      expect(find(report,"api").outcome).toBe(variant.api);
      expect(find(report,"state").outcome).toBe(variant.state);
      expect(find(report,"cleanup").outcome).toBe(variant.cleanup);
      expect(report.cases[0].observation.cleanup).toBe(variant.cleanup === "PASS" ? "ok" : "failed");
      if (variant.mode === "mutation_hold_cleanup") expect(find(report,"cleanup").observed).toBe("Request timed out");
      if (variant.mode === "mutation_conflicting_id") {
        expect(find(report,"cleanup").reason).toContain("Deletion was skipped");
        expect((await list(app)).filter(doc => !doc.marker)).toEqual(before);
      }
    } finally { await app.close(); }
  });
}

test("doctor only verifies identities and invalid credentials stop preparation",async ({},info) => {
  const app = await server();
  try {
    const {folder} = await project(info,app.origin);
    const before = await list(app);
    const doctor = await invoke(["doctor",folder,"--json","--non-interactive"]);
    expect(doctor.code,doctor.stderr).toBe(0);
    expect(JSON.parse(doctor.stdout).components[0].diagnostics.map(d => d.profile).sort()).toEqual(["alice","bob"]);
    expect(await list(app)).toEqual(before);
    const {report} = await run(folder,"owner-update",2,{TEAM_DOCS_API_ALICE_TOKEN:"fictional-invalid"});
    expect(find(report,"identity","verify identity (alice)")).toMatchObject({outcome:"INCONCLUSIVE"});
    expect(find(report,"preparation","Create fixture").outcome).toBe("NOT_RUN");
    expect(await list(app)).toEqual(before);
  } finally { await app.close(); }
});

test("create timeout reports an unconfirmed fixture without retrying",async ({},info) => {
  const app = await server("mutation_hold_create");
  try {
    const {folder} = await project(info,app.origin);
    const {report} = await run(folder,"owner-update",2);
    expect(find(report,"preparation","Create fixture")).toMatchObject({observed:"Request timed out"});
    expect(find(report,"cleanup").reason).toContain("unconfirmed fixture");
    expect((await list(app)).filter(doc => doc.marker)).toHaveLength(1);
  } finally { await app.close(); }
});

test("IPC cancellation cleans up a known fixture and stops after PATCH",async ({},info) => {
  const app = await server("mutation_hold_action");
  try {
    const {folder} = await project(info,app.origin);
    const before = await list(app);
    const pending = app.event(/fixture PATCH pending/u);
    const child = fork(cli,["run",folder,"--non-interactive","--api-scenario","owner-update"],{
      env:{...process.env,...credentials},silent:true,
    });
    const closed = once(child,"close",{signal:AbortSignal.timeout(12000)});
    child.stdout.resume();
    child.stderr.resume();
    try {
      await pending;
      child.send("cancel");
      expect((await closed)[0]).toBe(2);
      const result = join(folder,"results");
      const [directory] = await readdir(result);
      const {report} = await detailed(join(result,directory));
      expect(find(report,"state").outcome).toBe("NOT_RUN");
      expect(find(report,"cleanup").outcome).toBe("PASS");
      expect(await list(app)).toEqual(before);
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
  } finally { await app.close(); }
});

test("invalid phase dependencies block execution and a changed definition is not a fix",async ({},info) => {
  const app = await server("mutation_wrong_state");
  try {
    const {folder,path} = await project(info,app.origin);
    const config = await readFile(path,"utf8");
    for (const invalid of [
      config.replace("method: PATCH","method: PUT"),
      config.replace("path: /api/documents/{fixtureId}","path: /api/documents/existing"),
      config.replace("account: alice # The independent reader","account: bob # The independent reader"),
    ]) {
      await writeFile(path,invalid);
      expect((await invoke(["validate",folder])).code).toBe(2);
      expect((await invoke(["run",folder,"--non-interactive"])).code).toBe(2);
      expect((await list(app)).some(doc => doc.marker)).toBe(false);
    }
    await writeFile(path,config);
    const old = await run(folder,"owner-update",1);
    await writeFile(path,config.replace("equals: Updated title","equals: Wrong resulting title"));
    const revised = await run(folder,"owner-update",0);
    const out = info.outputPath("comparison.json");
    const compared = await invoke(["compare",old.path,revised.path,out]);
    expect(compared.code,compared.stdout+compared.stderr).toBe(0);
    const comparison = JSON.parse(await readFile(out,"utf8"));
    expect(comparison.entries).toMatchObject([{change:"test-changed",before:"FAIL",after:"PASS"}]);
  } finally { await app.close(); }
});
