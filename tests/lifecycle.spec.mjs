import { test, expect } from "@playwright/test";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

function editor() {
  return JSON.parse(readFileSync("examples/editor.json", "utf8"));
}

async function live(info, {env = {}, mismatch, badPath, interrupt, fullSuite} = {}) {
  const project = fullSuite ? JSON.parse(readFileSync("examples/project.json", "utf8")) : editor();
  if (mismatch) project.rules.find(r => r.subject === "editor").expect.ui = "disabled";
  const config = info.outputPath("project.json");
  writeFileSync(config, JSON.stringify(project));
  const output = badPath ? join(config, "report.json") : info.outputPath(`report-${randomUUID()}.json`);
  const child = fork("dist/cli.js", ["run", config, output], {
    silent: true, env: {...process.env, ACCESSCHECK_DEMO_MODE:"correct", ...env}, execArgv: [],
  });
  const events = [];
  let log = "";
  child.stdout.on("data", chunk => log += chunk);
  child.stderr.on("data", chunk => log += chunk);
  child.on("message", message => {
    events.push(message);
    if (message.event === "ready") {
      if (interrupt === "ipc") child.send("cancel");
      else if (interrupt) child.kill(interrupt);
    }
  });
  const code = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill();
      reject(Error("CLI did not exit within 20 seconds"));
    }, 20000);
    child.once("error", err => { clearTimeout(timeout); reject(err); });
    child.once("close", code => { clearTimeout(timeout); resolve(code); });
  });
  const browser = events.find(e => e.event === "browser");
  expect(browser, log).toBeDefined();
  expect(() => process.kill(browser.pid, 0)).toThrow();
  const closed = events.find(e => e.event === "closed");
  expect(closed, log).toBeDefined();
  const report = existsSync(output) ? JSON.parse(readFileSync(output, "utf8")) : undefined;
  return {code, report, closed, events, log};
}

test("two full runs clean up four distinct fixtures each", async ({}, info) => {
  const keys = new Set();
  for (let run = 0; run < 2; run++) {
    const r = await live(info, {fullSuite:true});
    expect(r.code).toBe(0);
    expect(r.report).toMatchObject({complete:true,failed:false});
    expect(r.closed).toMatchObject({mutations:3,remaining:0});
    const fixtures = r.events.filter(message => message.event === "fixture");
    expect(fixtures).toHaveLength(4);
    for (const {key} of fixtures) {
      expect(key.startsWith(r.report.runId + "-")).toBe(true);
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }
  }
});

for (const [mode, apiOutcome, apiObservation, category] of [
  ["unauthorized-update", "FAIL", "allow", "functional regression"],
  ["denied-but-mutated", "PASS", "deny", "response/state inconsistency"],
]) {
  test("live " + mode + " detects the readonly mutation and cleans up", async ({}, info) => {
    const r = await live(info, {fullSuite:true, env:{ACCESSCHECK_DEMO_MODE:mode}});
    expect(r.code, r.log).toBe(1);
    expect(r.report).toMatchObject({mode:"run", complete:true, failed:true});
    expect(r.report.cases).toHaveLength(2);
    const readonly = r.report.cases.find(c => c.rule.subject === "readonly");
    const editorCase = r.report.cases.find(c => c.rule.subject === "editor");
    expect(readonly.missing).toEqual([]);
    expect(readonly.observation).toMatchObject({
      browserSubject:"readonly", apiSubject:"readonly", ui:"disabled",
      api:apiObservation, uiTitle:"original", apiTitle:"updated", cleanup:"ok",
    });
    expect(readonly.checks.map(c => [c.layer,c.outcome])).toEqual([
      ["identity","PASS"], ["ui","PASS"], ["api",apiOutcome],
      ["uiState","PASS"], ["apiState","FAIL"],
    ]);
    expect(readonly.checks.find(c => c.layer === "apiState").category).toBe(category);
    if (mode === "unauthorized-update")
      expect(readonly.checks.find(c => c.layer === "api").category).toBe("server authorization");
    expect(editorCase.observation).toMatchObject({
      browserSubject:"editor", apiSubject:"editor", ui:"enabled", api:"allow",
      uiTitle:"updated", apiTitle:"updated", cleanup:"ok",
    });
    expect(editorCase.checks.map(c => c.outcome)).toEqual(Array(5).fill("PASS"));
    expect(r.closed).toMatchObject({mutations:3,remaining:0});
    expect(new Set(r.events.filter(e => e.event === "fixture").map(e => e.key)).size).toBe(4);
  });
}

for (const client of ["browser", "api"]) {
  test("wrong authenticated " + client + " prevents both mutation requests", async ({}, info) => {
    const r = await live(info, {env:{ACCESSCHECK_TEST_SWAP:client}});
    expect(r.code).toBe(2);
    expect(r.closed).toMatchObject({mutations:0, remaining:0});
    const c = r.report.cases[0];
    expect(c.observation.browserSubject).toBe(client === "browser" ? "readonly" : "editor");
    expect(c.observation.apiSubject).toBe(client === "api" ? "readonly" : "editor");
    expect(c.checks.map(k => k.outcome)).toEqual(["INCONCLUSIVE","NOT_RUN","NOT_RUN","NOT_RUN"]);
  });
}
for (const mismatch of [false,true]) {
  test("fixture removal failure with mismatch=" + mismatch, async ({}, info) => {
    const r = await live(info,{env:{ACCESSCHECK_TEST_CLEANUP:"fail"}, mismatch});
    expect(r.code).toBe(mismatch ? 1 : 2);
    expect(r.closed).toMatchObject({mutations:2,remaining:2});
    expect(r.report).toMatchObject({complete:false,failed:mismatch});
    expect(r.report.cases[0].observation.cleanup).toBe("failed");
    expect(r.report.cases[0].checks.map(k => k.outcome)).toEqual(["PASS",mismatch?"FAIL":"PASS","PASS","PASS","PASS"]);
  });
  test("invalid report destination with mismatch=" + mismatch, async ({}, info) => {
    const r = await live(info,{badPath:true,mismatch});
    expect(r.code).toBe(mismatch ? 1 : 2);
    expect(r.log).toContain("Report write failed");
    expect(r.log).not.toContain("Complete: true");
    expect(r.report).toBeUndefined();
    expect(r.closed).toMatchObject({mutations:2,remaining:0});
  });
}
for (const interrupt of ["ipc","SIGINT","SIGTERM"]) {
  test("interrupt active browser with " + interrupt, async ({},info) => {
    test.skip(process.platform === "win32" && interrupt !== "ipc", "Windows child.kill does not deliver catchable POSIX signals");
    const r = await live(info,{env:{ACCESSCHECK_TEST_PAUSE:"1"},interrupt});
    expect(r.code).toBe(2);
    expect(r.report).toMatchObject({complete:false,failed:false,error:"Run interrupted"});
    expect(r.report.cases[0].checks[0].outcome).toBe("PASS");
    expect(r.closed).toMatchObject({remaining:0,mutations:0});
    const ready = r.events.find(e => e.event === "ready");
    await expect(fetch(ready.origin,{signal:AbortSignal.timeout(1000)})).rejects.toThrow();
  });
}
