import { test, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { collect } from "../dist/runner.js";
import { evaluate } from "../dist/evaluation.js";
import { renderHTML } from "../dist/html.js";

const rule = {id:"release",subject:"librarian",operation:"loans.release",required:["ui","api","state"],
  expect:{ui:"enabled",api:"allow",state:{equals:{released:true}}}};

test("a local adapter owns its fixture transitions and session lifetime", async () => {
  const calls = [];
  let fixtures = 0;
  let evidence;
  const adapter = {
    supports:() => true,
    open:async () => ({
      close:async () => calls.push("closed environment"),
      session(subject,operation) {
        expect([subject,operation]).toEqual(["librarian","loans.release"]);
        return {
          browserSubject:async () => "librarian", apiSubject:async () => "librarian",
          createFixture:async () => {
            fixtures++;
            let released = false;
            return {
              inspectUI:async () => "enabled",
              actUI:async () => { released = true; calls.push("UI"); },
              requestAPI:async () => { expect(released).toBe(false); released = true; calls.push("API"); return "allow"; },
              observe:async () => ({released}),
            };
          },
          close:async () => { calls.push("closed session"); return true; },
        };
      },
    }),
  };
  await collect(adapter,[{caseId:"librarian/loans.release",rule,missing:[]}],"trial",obs => evidence = obs,
    new AbortController().signal);
  expect(fixtures).toBe(2);
  expect(calls).toEqual(["UI","API","closed session","closed environment"]);
  expect(evidence).toMatchObject({uiState:{released:true},apiState:{released:true},cleanup:"ok"});
});

test("structured evidence keeps a known mismatch and a missing field visible", () => {
  const obs = {browserSubject:"librarian",apiSubject:"librarian",ui:"enabled",api:"allow",
    uiState:{released:false},apiState:{released:true},cleanup:"ok"};
  const r = evaluate({...rule,expect:{...rule.expect,state:{equals:{released:true,verified:true}}}},[],obs);
  expect(r).toMatchObject({failed:true,complete:false});
  expect(r.checks.slice(-2).map(c => c.outcome)).toEqual(["FAIL","INCONCLUSIVE"]);
});

function cli(args) {
  const result = spawnSync(process.execPath, ["dist/cli.js", ...args], {encoding:"utf8",timeout:25000,
    env:{...process.env,ACCESSCHECK_DEMO_MODE:"correct"}});
  if (result.error) throw result.error;
  return result;
}

test("a missing channel blocks its state verdict even with matching fields", () => {
  const obs = {browserSubject:rule.subject,apiSubject:rule.subject,
    uiState:{released:true},apiState:{released:true},cleanup:"ok"};
  const r = evaluate({...rule,required:["state"]},["api"],obs);
  expect(r).toMatchObject({failed:false,complete:false});
  expect(r.checks.slice(-2).map(c => [c.layer,c.outcome])).toEqual([
    ["uiState","PASS"],["apiState","NOT_RUN"],
  ]);
});

test("correct demo verifies title and archive transitions through both channels", async ({}, info) => {
  const json = info.outputPath("suite.json");
  const html = info.outputPath("suite.html");
  const run = cli(["run","examples/sprint-2.json",json,"--html",html]);
  expect(run.status,run.stderr).toBe(0);
  const report = JSON.parse(readFileSync(json,"utf8"));
  expect(report).toMatchObject({mode:"run",complete:true,failed:false});
  expect(report.cases.map(c => [c.rule.subject,c.rule.operation,c.observation.uiState,c.observation.apiState])).toEqual([
    ["readonly","records.update",{title:"original"},{title:"original"}],
    ["editor","records.update",{title:"updated"},{title:"updated"}],
    ["readonly","records.archive",{archived:false},{archived:false}],
    ["editor","records.archive",{archived:true},{archived:true}],
  ]);
  for (const c of report.cases) {
    expect(c.observation.cleanup).toBe("ok");
    expect(c.checks.map(k => k.outcome)).toEqual(Array(5).fill("PASS"));
  }
  const page = readFileSync(html,"utf8");
  expect(page).toContain("Outcome <strong>Passed</strong>");
  expect(page).toContain("readonly &middot; records.archive &mdash; PASS");
  expect(page).toContain(report.runId);
});

test("HTML shows an incomplete finding, missing capability, cleanup and escaped evidence", () => {
  const observed = "<img onerror='bad'>&";
  const obs = {browserSubject:rule.subject,apiSubject:rule.subject,ui:"disabled",uiState:{released:observed},
    cleanup:"failed"};
  const entry = {rule,observation:obs,missing:["api"],...evaluate(rule,["api"],obs)};
  const pending = {...rule,subject:"assistant"};
  const unstarted = {rule:pending,missing:[],...evaluate(pending,[])};
  const html = renderHTML({runId:"partial",mode:"replay",failed:true,complete:false,cases:[entry,unstarted],error:"Run interrupted"});
  for (const phrase of ["Mismatch detected","incomplete","NOT_RUN","INCONCLUSIVE","Missing capabilities: api",
    "Cleanup <b>failed","Run interrupted","&lt;img onerror=&#39;bad&#39;&gt;&amp;"]) expect(html).toContain(phrase);
  expect(html).not.toContain(observed);
});

test("HTML write failure retains the canonical JSON finding", async ({}, info) => {
  const blocker = info.outputPath("regular-file");
  writeFileSync(blocker,"blocked");
  const json = info.outputPath("finding.json");
  const r = cli(["replay","examples/project.json","examples/denied-but-mutated.json",json,
    "--html",blocker + "/report.html"]);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("HTML report write failed");
  expect(JSON.parse(readFileSync(json,"utf8"))).toMatchObject({complete:true,failed:true});
});
