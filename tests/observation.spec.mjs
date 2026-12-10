import { test, expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile, fork } from "node:child_process";
import { createServer, get } from "node:http";
import { once } from "node:events";
import { promisify } from "node:util";
import { z } from "zod";
import { uiShape } from "../dist/ui-project.js";
import { startObservationDemo } from "../scripts/observation-demo.mjs";
const exec = promisify(execFile);
async function cli(...args) {
  try { return {status:0,...await exec(process.execPath,["dist/cli.js",...args])}; }
  catch (error) { return {status:error.code,stdout:error.stdout,stderr:error.stderr}; }
}
const load = async path => JSON.parse(await readFile(path,"utf8"));
test("published structural schema matches runtime input",async ()=>{
  expect(await load("schemas/ui-observation-v3.json")).toEqual(z.toJSONSchema(uiShape,{io:"input"}));
});
test("the project must explicitly opt in to ignoring HTTPS errors",async ()=>{
  const project = await load("examples/observe-documents.json");
  expect(uiShape.parse(project).environment.ignoreHTTPSErrors).toBe(false);
  project.environment.ignoreHTTPSErrors = true;
  expect(uiShape.parse(project).environment.ignoreHTTPSErrors).toBe(true);
  project.environment.ignoreHTTPSErrors = "false";
  expect(uiShape.safeParse(project).success).toBe(false);
});
let app, root;
test.beforeAll(async ({},info) => {
  root = info.outputPath("sessions");
  app = await startObservationDemo(0,root);
});
test.afterAll(async () => { await app?.close(); });

async function project(layout,info,modify) {
  const cfg = await load("examples/observe-"+layout+".json");
  cfg.environment.baseURL = app.origin;
  cfg.environment.timeoutMs = 1800;
  cfg.profiles.forEach(p => p.storageState=join(root,p.id+".json"));
  modify?.(cfg);
  const path = info.outputPath("project.json");
  await writeFile(path,JSON.stringify(cfg));
  return path;
}
async function run(path,info,status) {
  const json=info.outputPath("report.json"), html=info.outputPath("report.html");
  const result=await cli("run",path,json,"--html",html);
  const report=await load(json);
  expect(result.status, JSON.stringify(report.cases.map(c=>c.checks))).toBe(status);
  expect(await readFile(html,"utf8")).toContain(report.runId);
  return report;
}
for (const layout of ["documents","board"]) {
  test("observes "+layout+" using configured profiles and layout", async ({},info)=>{
    const path=await project(layout,info,cfg=>{
      cfg.scenarios[0].assertions.push(
        {element:"heading",check:"visible"}, {element:"stage",check:"text",equals:"Draft"},
        {element:"title",check:"value",equals:layout==="documents"?"Spring index":"Rain study"},
        {element:"retired",check:"hidden"}, {element:"unavailable",check:"absent"});
    });
    const report=await run(path,info,0);
    expect(report).toMatchObject({complete:true,failed:false,environment:{target:"browser-observation"}});
    for (const c of report.cases) {
      expect(c.mode).toBe("observe");
      expect(c.checks.filter(row=>row.group!=="scope").every(row=>row.outcome==="PASS")).toBe(true);
      expect(c.checks.filter(row=>row.group==="scope").map(row=>row.outcome)).toEqual(["NOT_APPLICABLE","NOT_APPLICABLE"]);
    }
    const html=await readFile(info.outputPath("report.html"),"utf8");
    expect(html).toContain("Server-side authorization was not tested");
    expect(JSON.stringify(report)).not.toContain("storageState");
    expect(app.actions()).toBe(0);
  });
}

test("preserves a mismatch alongside an incomplete scenario and escapes HTML",async ({},info)=>{
  const path=await project("documents",info,c=>{
    c.scenarios[0].assertions=[{element:"title",check:"value",equals:"<script>unexpected</script>"}];
    c.profiles[1].expectedIdentity="Somebody else";
  });
  const result=await run(path,info,1);
  expect(result).toMatchObject({failed:true,complete:false});
  expect(result.cases[0].checks.find(c=>c.group==="permission").outcome).toBe("FAIL");
  expect(result.cases[1].checks.find(c=>c.group==="permission").outcome).toBe("NOT_RUN");
  expect(await readFile(info.outputPath("report.html"),"utf8")).toContain("&lt;script&gt;unexpected&lt;/script&gt;");
});

for(const issue of ["context","object","ambiguous","precondition","missing page","missing session"]) {
  test(issue+" cannot establish permission",async ({},info)=>{
    const path=await project("documents",info,c=>{
      c.suite=["viewer-draft"];
      c.scenarios[1].assertions=[{element:"unavailable",check:"absent"}];
      if (issue==="context") c.fixtures[0].contextText="Other workspace";
      if (issue==="object") c.fixtures[0].objectText="D-99";
      if (issue==="precondition") c.fixtures[0].preconditions[0].equals="Published";
      if (issue==="missing page") c.fixtures[0].path="/missing";
      if (issue==="missing session") c.profiles[1].storageState="missing.json";
      if (issue==="ambiguous") {
        c.screens[0].elements.find(e=>e.id==="key").locator={by:"testId",testId:"duplicate"};
      }
    });
    const result=await run(path,info,2);
    expect(result.cases[0].checks.find(c=>c.group==="permission").outcome).toBe("NOT_RUN");
    const reason = {"ambiguous":"Ambiguous element","missing page":"Prepared page unavailable or redirected",
      "missing session":"Browser session unavailable"}[issue] ?? "Prerequisite not established";
    expect(result.cases[0].checks.find(c=>c.outcome==="INCONCLUSIVE")?.reason).toBe(reason);
  });
}
test("validation and planning remain offline and diagnose bad references",async ({},info)=>{
  const path=await project("documents",info,c=>{
    c.environment.baseURL="http://127.0.0.1:1";
    c.profiles[0].storageState="nonexistent.json";
    c.scenarios.push({...c.scenarios[0],id:"second-context",fixture:"other"});
    c.fixtures.push({...c.fixtures[0],id:"other",contextText:"Elsewhere"});
    c.suite.push("second-context");
  });
  expect((await cli("validate",path)).status).toBe(0);
  const planned=JSON.parse((await cli("plan",path)).stdout);
  expect(planned[2]).toMatchObject({caseId:"second-context",mode:"observe",fixture:"other"});
  const cfg=await load(path);
  cfg.scenarios[0].assertions.push({element:"action",check:"disabled"},{element:"missing",check:"visible"});
  cfg.suite.push(cfg.suite[0]);
  await writeFile(path,JSON.stringify(cfg));
  const result=await cli("validate",path);
  expect(result.status).toBe(2);
  for(const field of ["scenarios.0.assertions.1.check","scenarios.0.assertions.2.element","suite.3"]) expect(result.stderr).toContain(field);
});

test("absence, hidden and ambiguity have distinct outcomes",async ({},info)=>{
  const path=await project("documents",info,c=>{
    c.suite=["viewer-draft"];
    c.screens[0].elements.push({id:"notes",within:"detail",locator:{by:"testId",testId:"duplicate"}});
    c.scenarios[1].assertions=[{element:"unavailable",check:"hidden"},
      {element:"retired",check:"absent"},{element:"notes",check:"visible"}];
  });
  const result=await run(path,info,1);
  expect(result).toMatchObject({failed:true,complete:false});
  const rows=result.cases[0].checks.filter(c=>c.group==="permission");
  expect(rows.map(c=>[c.outcome,c.observed])).toEqual([["FAIL","absent"],["FAIL","hidden"],["INCONCLUSIVE",undefined]]);
  expect(rows[2].reason).toBe("Ambiguous element");
});

for (const variant of ["valid", "wrong user", "elsewhere", "missing scope", "ambiguous scope", "ambiguous text"]) {
  test("scoped exact text identity: " + variant, async ({},info)=>{
    const path = await project("documents",info,c=>{
      c.suite = ["editor-draft"];
      const screen = c.screens[0];
      const subject = screen.elements.find(e => e.id === screen.identity);
      subject.locator = {by:"exactText",text:{from:"expectedIdentity"}};
      const account = screen.containers.find(e => e.id === subject.within);
      if (variant === "valid") {
        screen.elements.find(e => e.id === "workspace").locator = {by:"exactText",text:"  Field\n notes  "};
      }
      if (variant === "wrong user") c.profiles[0].storageState = c.profiles[1].storageState;
      if (variant === "elsewhere") c.profiles[0].expectedIdentity = "Spring index";
      if (variant === "missing scope") account.locator = {by:"testId",testId:"missing-header"};
      if (variant === "ambiguous scope") account.locator = {by:"testId",testId:"duplicate"};
      if (variant === "ambiguous text") {
        subject.within = "detail";
        c.profiles[0].expectedIdentity = "Guest reviewer";
      }
    });
    const success = variant === "valid";
    const report = await run(path,info,success ? 0 : 2);
    const rows = report.cases[0].checks;
    expect(rows.find(r => r.layer === "identity").outcome).toBe(success ? "PASS" : "INCONCLUSIVE");
    expect(rows.filter(r => r.group === "permission").map(r => r.outcome)).toEqual([success ? "PASS" : "NOT_RUN"]);
    expect(app.actions()).toBe(0);
  });
}


test("ordered workspace and object checks isolate the verifier and the permission profile",async ({},info)=>{
  const path=await project("multiscreen",info);
  const report=await run(path,info,0);
  const viewer=report.cases[1];
  expect(viewer.observation.browserSubject).toBe("Rae Finch");
  expect(viewer.checks.filter(row=>row.step && row.layer.endsWith(".condition.1")).map(row=>[row.step.profile,row.observed]))
    .toEqual([["editor","0"],["viewer","0"]]);
  const times=viewer.checks.filter(row=>row.group!=="scope").map(row=>Date.parse(row.observedAt));
  expect(times.every(Number.isFinite)).toBe(true);
  expect(times).toEqual([...times].sort((a,b)=>a-b));
  expect(viewer.checks.find(row=>row.layer==="objectContext").outcome).toBe("PASS");
  const html=await readFile(info.outputPath("report.html"),"utf8");
  expect(html).toContain("Confirm the prepared document has no active jobs");
  expect(html).toContain(viewer.checks[0].observedAt);
  expect(app.actions()).toBe(0);
});

for (const issue of ["busy","verifier","workspace","target workspace","other object","ambiguous","missing","loading","denied summary"]) {
  test("multi-screen prerequisite blocks on "+issue,async ({},info)=>{
    const path=await project("multiscreen",info,c=>{
      c.environment.timeoutMs=500;
      c.suite=["viewer-draft"];
      const [summary,status]=c.scenarios[1].steps;
      const screen=c.screens[1];
      if(issue==="busy"||issue==="loading") summary.path="/workspace/"+issue;
      if(issue==="denied summary") delete summary.profile;
      if(issue==="verifier") c.profiles[0].expectedIdentity="Unexpected Person";
      if(issue==="workspace") screen.elements.find(e=>e.id==="workspace").locator.testId="jobs";
      if(issue==="target workspace") c.screens[0].objectContext="stage";
      if(issue==="other object") status.path="/documents/8/status";
      if(issue==="ambiguous"||issue==="missing") screen.elements.find(e=>e.id==="jobs").locator.testId=issue==="missing"?"unknown":"repeated";
    });
    const report=await run(path,info,2);
    const rows=report.cases[0].checks;
    const pending=rows.find(row=>row.outcome==="INCONCLUSIVE");
    expect(pending).toBeTruthy();
    const layers={busy:"step.workspace-idle.condition.1",verifier:"step.workspace-idle.identity",
      workspace:"step.workspace-idle.context","target workspace":"objectContext","other object":"step.document-idle.object",
      ambiguous:"step.workspace-idle.condition.1",missing:"step.workspace-idle.condition.1",loading:"step.workspace-idle.ready",
      "denied summary":"step.workspace-idle.identity"};
    expect(pending.layer).toBe(layers[issue]);
    if(issue==="busy") expect(pending.observed).toBe("3");
    expect(rows.filter(row=>row.group==="permission").every(row=>row.outcome==="NOT_RUN")).toBe(true);
    expect(report.failed).toBe(false);
  });
}
test("object-specific permission observation verifies active context without claiming ownership",async ({},info)=>{
  const path=await project("multiscreen",info,c=>{
    c.suite=["viewer-draft"];
    for (const scenario of c.scenarios)
      scenario.steps=scenario.steps.filter(step=>step.binding==="fixtureObject");
    delete c.screens[0].objectContext;
  });
  const rows=(await run(path,info,0)).cases[0].checks;
  for (const layer of ["step.document-idle.object","step.document-idle.context","context","object","ui.1"])
    expect(rows.find(row=>row.layer===layer)?.outcome).toBe("PASS");
  expect(rows.some(row=>row.layer==="objectContext")).toBe(false);
  expect(app.actions()).toBe(0);
});
test("a permission finding survives a later blocked scenario",async ({},info)=>{
  const path=await project("multiscreen",info,c=>{
    c.scenarios[0].assertions=[{element:"action",check:"disabled"}];
    c.scenarios[1].steps[0].path="/workspace/busy";
  });
  const result=await run(path,info,1);
  expect(result).toMatchObject({failed:true,complete:false});
  expect(result.cases.map(c=>c.failed)).toEqual([true,false]);
});
test("cross-screen binding and reference errors are offline diagnostics",async ({},info)=>{
  const path=await project("multiscreen",info,c=>{
    c.environment.baseURL="http://127.0.0.1:1";
    const [a,b]=c.scenarios[0].steps;
    a.profile="unknown"; a.assertions[0].element="missing"; b.id=a.id;
    b.screen=a.screen; b.path="//invalid.example/"; delete c.screens[0].objectContext;
  });
  const r=await cli("validate",path);
  expect(r.status).toBe(2);
  for(const field of ["fixture","steps.0.profile","steps.0.assertions.0.element","steps.1.id","steps.1.path","steps.1.binding"])
    expect(r.stderr).toContain("scenarios.0."+field);
  expect(r.stderr).toContain("scenarios.0.fixture: Applying a workspace-wide condition requires the object's workspace binding");
});

test("cancellation during the second visit retains prior evidence and closes the pending request",async ({},info)=>{
  let cancel, disconnected;
  const closed=new Promise(resolve=>{disconnected=resolve});
  const proxy=createServer((req,res)=>{
    if(req.url==="/documents/7/status"){
      res.once("close",disconnected);
      cancel();
    }else{
      get(app.origin+req.url,{headers:req.headers},incoming=>{
        res.writeHead(incoming.statusCode,incoming.headers);
        incoming.pipe(res);
      });
    }
  });
  await new Promise(resolve=>proxy.listen(0,"127.0.0.1",resolve));
  let child;
  try {
    const path=await project("multiscreen",info,c=>{
      c.environment.baseURL="http://127.0.0.1:"+proxy.address().port;
      c.suite=["viewer-draft"];
    });
    const output=info.outputPath("partial.json");
    child=fork("dist/cli.js",["run",path,output],{stdio:["ignore","ignore","ignore","ipc"]});
    cancel=()=>child.send("cancel");
    const [exit]=await once(child,"exit");
    expect(exit).toBe(2);
    await closed;
    const r=await load(output);
    expect(r.error).toBe("Run interrupted");
    expect(r.cases[0].checks.find(c=>c.layer==="step.workspace-idle.condition.1")).toMatchObject({outcome:"PASS",observed:"0"});
    expect(r.cases[0].checks.filter(c=>c.group==="permission").every(c=>c.outcome==="NOT_RUN")).toBe(true);
  } finally {
    if(child && child.exitCode===null) child.kill();
    proxy.closeAllConnections();
    await new Promise(resolve=>proxy.close(resolve));
  }
});
