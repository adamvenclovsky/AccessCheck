import { test, expect } from "@playwright/test";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { parseEnv, promisify } from "node:util";

const json = path => JSON.parse(readFileSync(path,"utf8"));
const exec = promisify(execFile);
async function standalone(info, scenario, pause = false) {
  const target = fork("dist/standalone.js",["0",info.outputDir],{
    silent:true,execArgv:[],env:{...process.env,ACCESSCHECK_DEMO_MODE:"correct",ACCESSCHECK_TEST_PAUSE:pause ? "1" : ""},
  });
  const fixtures = [];
  let summary;
  target.on("message",m => {
    if (m.event === "fixture") fixtures.push(m.key);
    if (m.event === "closed") summary = m;
  });
  try {
    const [ready] = await once(target,"message",{signal:AbortSignal.timeout(8000)});
    expect(ready.event).toBe("ready");
    const env = parseEnv(readFileSync(info.outputPath("demo.env"),"utf8"));
    const config = json("examples/external.json");
    config.environment.baseURL = ready.origin;
    for (const [subject,profile] of Object.entries(config.environment.profiles))
      profile.storageState = subject + ".json";
    async function run() {
      const file = info.outputPath("project.json");
      writeFileSync(file,JSON.stringify(config));
      const report = info.outputPath("report.json");
      const html = info.outputPath("report.html");
      // Keep HTTP connection-close events and fixture IPC flowing while Chromium runs.
      const cli = await exec(process.execPath,["dist/cli.js","run",file,report,"--html",html],{
        encoding:"utf8",timeout:20000,env:{...process.env,...env},
      }).catch(error => {
        if (error.code !== 1 && error.code !== 2) throw error;
        return error;
      });
      const outputs = cli.stdout + cli.stderr + readFileSync(report,"utf8") + readFileSync(html,"utf8");
      expect(Object.values(env).some(secret => secret && outputs.includes(secret))).toBe(false);
      return {code:cli.code ?? 0,report:json(report)};
    }
    await scenario({config,env,origin:ready.origin,run,fixtures,target});
  } finally {
    if (target.connected) {
      const closed = once(target,"close",{signal:AbortSignal.timeout(5000)});
      target.send("stop");
      try { await closed; } finally { target.kill(); }
    }
  }
  return summary;
}

test("external Chromium and HTTP suite cleans only its fixtures and leaves the target serving",async ({},info) => {
  const summary = await standalone(info,async ({config,env,origin,run,fixtures}) => {
    const seed = randomUUID() + "-" + randomUUID();
    const headers = {Authorization:"Bearer " + env.AC_MANAGER,"X-Fixture-Owner":randomUUID()};
    const endpoint = origin + "/fixtures/" + seed;
    expect((await fetch(endpoint,{method:"POST",headers})).status).toBe(201);
    expect((await fetch(endpoint,{method:"DELETE",headers:{...headers,"X-Fixture-Owner":randomUUID()}})).status).toBe(403);
    expect((await fetch(endpoint,{method:"DELETE",headers:{...headers,Authorization:"Bearer " + env.AC_EDITOR}})).status).toBe(403);
    // Exercise a logical name that differs from the authenticated identifier.
    config.identities[1] = "writer";
    const profiles = config.environment.profiles;
    profiles.writer = profiles.editor;
    delete profiles.editor;
    for (const row of [...config.rules,...config.suite]) if (row.subject === "editor") row.subject = "writer";
    const {code,report} = await run();
    expect(code).toBe(0);
    expect(report).toMatchObject({mode:"run",complete:true,failed:false});
    expect(report.cases).toHaveLength(4);
    for (const c of report.cases) {
      expect(c.checks.map(k => k.outcome)).toEqual(Array(5).fill("PASS"));
      expect(c.observation).toMatchObject({cleanup:"ok",apiState:c.rule.expect.state.equals,
        uiState:c.rule.expect.state.equals,browserSubject:c.expectedSubject,apiSubject:c.expectedSubject});
    }
    const read = key => fetch(origin + "/records/" + key,{headers:{Authorization:"Bearer " + env.AC_OBSERVER}});
    expect(await (await read(seed)).json()).toMatchObject({id:seed,title:"Original",archived:false});
    await expect.poll(() => fixtures.length).toBe(9);
    const owned = fixtures.filter(k => k.startsWith(report.runId + "-"));
    expect(new Set(owned).size).toBe(8);
    for (const key of owned) expect((await read(key)).status).toBe(404);
  });
  expect(summary).toMatchObject({remaining:1,mutations:6});
});

for (const [name,change,reason] of [
  ["wrong browser",config => { config.environment.profiles.editor.storageState = "readonly.json"; },"Browser subject mismatch"],
  ["wrong API",(config,env) => { env.AC_EDITOR = env.AC_READONLY; },"API subject mismatch"],
  ["missing API",(config) => {config.environment.profiles.editor.apiTokenEnv = "AC_MISSING_TEST_TOKEN";},"API credential missing"],
  ["expired session",(config,env,info) => {writeFileSync(info.outputPath("editor.json"),JSON.stringify({cookies:[],origins:[]}));},"Browser session rejected"],
  ["unavailable target",config => { config.environment.baseURL = "http://127.0.0.1:0"; },"API identity endpoint unavailable"],
  ["invalid observer",(config,env) => {env.AC_OBSERVER = env.AC_READONLY;},"Observer credential rejected"],
  ["invalid manager",(config,env) => {env.AC_MANAGER = env.AC_EDITOR;},"Fixture management failed"],
]) test("external " + name + " blocks dependent requests",async ({},info) => {
  const summary = await standalone(info,async ({config,env,run}) => {
    config.suite = [{subject:"editor",operation:"records.update"}];
    change(config,env,info);
    const {code,report} = await run();
    expect(code).toBe(2);
    expect(report).toMatchObject({failed:false,complete:false});
    expect(report.cases[0].observation.diagnostics).toContain(reason);
    expect(report.cases[0].observation.api).toBeUndefined();
  });
  expect(summary).toMatchObject({mutations:0,remaining:0});
});

test("external cancellation cleans a pending UI fixture while the target stays available",async ({},info) => {
  const summary = await standalone(info,async ({config,env,origin,target,fixtures}) => {
    const file = info.outputPath("project.json");
    writeFileSync(file,JSON.stringify(config));
    const output = info.outputPath("report.json");
    const cli = fork("dist/cli.js",["run",file,output],{silent:true,execArgv:[],env:{...process.env,...env}});
    target.on("message",m => { if (m.event === "ready" && cli.connected) cli.send("cancel"); });
    try {
      const [code] = await once(cli,"close",{signal:AbortSignal.timeout(15000)});
      expect(code).toBe(2);
      const report = json(output);
      expect(report).toMatchObject({complete:false,failed:false,error:"Run interrupted"});
      expect(report.cases[0].observation).toMatchObject({browserSubject:"readonly",uiInitial:{title:"original"},cleanup:"ok"});
      expect(fixtures).toHaveLength(1);
      expect((await fetch(origin + "/me",{headers:{Authorization:"Bearer " + env.AC_EDITOR}})).status).toBe(200);
    } finally { cli.kill(); }
  },true);
  expect(summary).toMatchObject({remaining:0,mutations:0});
});
