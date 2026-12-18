import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { onboard } from "../dist/onboard.js";
import { pickElement, PickerClosed, select } from "../dist/onboard-picker.js";
import { Prompts } from "../dist/onboard-input.js";
import { compileIntent } from "../dist/intent.js";
import { observationPlan } from "../dist/ui-project.js";
import { collectUI, launchUI, reader } from "../dist/ui-observation.js";
import { startObservationDemo } from "../scripts/observation-demo.mjs";

const exec = promisify(execFile);
const load = async path => JSON.parse(await readFile(path,"utf8"));
async function cli(...args) {
  try { return {status:0,...await exec(process.execPath,["dist/cli.js",...args])}; }
  catch (error) { return {status:error.code,stdout:error.stdout,stderr:error.stderr}; }
}

let directory, app;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(),"AccessCheck picker "));
  app = await startObservationDemo(0,join(directory,"fixtures"),join(directory,"demo-state.txt"));
});
test.afterEach(async () => {
  try { expect(app.actions()).toBe(0); }
  finally {
    await app.close();
    if (/^AccessCheck picker [a-zA-Z0-9]+$/u.test(relative(resolve(tmpdir()),resolve(directory))))
      await rm(directory,{force:true,recursive:true});
  }
});

async function getPicker(context) {
  const picker = await context.waitForEvent("page");
  await expect(picker).toHaveTitle("AccessCheck selection mode");
  await expect(picker.locator("img")).toBeVisible();
  return picker;
}

async function chooseImage(picker,box) {
  await picker.locator("img").click({position:{x:box.x+box.width/2,y:box.y+box.height/2}});
  await picker.getByRole("button",{name:"Confirm selection"}).click();
}

async function wizard(answers = {}, selectors = {}, intentFirst = false, run) {
  const messages = [], asked = [], questions = {}, interactions = [];
  let browser;
  async function selectionBox(page,task) {
    const selection = selectors[task] ?? {
      identity:".signed-in-name",account:".account-strip",ready:"h1",context:".active-workspace",
      object:".document-card:nth-of-type(3) > span",control:".create",row:".document-card:nth-of-type(3)",
    }[task];
    const {selector,edge} = typeof selection === "function" ? selection() : {selector:selection,edge:false};
    if (task === "control" && selector === ".move") await page.locator("#show-menu").click();
    const box = await page.locator(selector).first().boundingBox();
    expect(box,task).toBeTruthy();
    if (edge) { box.x += box.width-20; box.width = 12; }
    return box;
  }
  async function connectBrowser() {
    browser = await launchUI(process.env.ACCESSCHECK_HEADED_PICKER !== "1");
    if (intentFirst) {
      const createContext = browser.newContext.bind(browser);
      browser.newContext = async options => {
        const context = await createContext(options);
        context.on("page",picker => {
          const page = context.pages().find(p => p !== picker && p.url().includes("/picker"));
          if (!page) return;
          interactions.push((async () => {
            await expect(picker.locator("img")).toBeVisible();
            const task = await picker.locator("#task").getAttribute("data-task");
            asked.push("pick."+task);
            if (selectors.closeSource === task) {
              delete selectors.closeSource;
              await page.close();
              return;
            }
            if (selectors.escape === task) {
              // Cancellation closes the picker on keydown, so there is no tab to receive keyup.
              await Promise.all([picker.waitForEvent("close"), picker.keyboard.down("Escape")]);
              return;
            }
            await chooseImage(picker,await selectionBox(page,task));
          })());
        });
        return context;
      };
    }
    return browser;
  }
  const result = await onboard({
    show:message => messages.push(message),
    answer:async ({id,message,defaultValue}) => {
      asked.push(id);
      questions[id] = message;
      if (id in answers) return typeof answers[id] === "function" ? answers[id](browser) : answers[id];
      if (id.startsWith("login.") || id.startsWith("manual.login.")) {
        const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().endsWith("/login"));
        const name = id.endsWith(".editor") ? answers["identity.0"] ?? "Morgan Vale" : answers["identity.1"] ?? "Rae Finch";
        await page.getByRole("button",{name}).click();
        await page.waitForURL("**/documents/7");
        return "done";
      }
      if (id === "target.page") {
        const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes(app.origin));
        await page.goto(app.origin+(selectors.path ?? "/picker"));
        return "current";
      }
      if (id.startsWith("pick.")) {
        if (intentFirst) throw Error("YAML picker should open without a terminal selection prompt");
        const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes("/picker"));
        const box = await selectionBox(page,id.slice(5));
        interactions.push(getPicker(page.context()).then(picker => chooseImage(picker,box)));
        return "select";
      }
      const defaults = {directory,name:"library",origin:app.origin,"identity.0":"Morgan Vale","identity.1":"Rae Finch",
        "identity.when":"later","control.description":"Create document","expectation.editor":"enabled","expectation.reader":"notVisible",run:"run"};
      if (id in defaults) return defaults[id];
      if (defaultValue !== undefined) return "";
      throw Error("No scripted answer to "+id);
    },
  },new AbortController().signal,run ?? (async (project,json,html) =>
    (await cli("run",project,json,"--html",html)).status),connectBrowser,true,intentFirst);
  await Promise.all(interactions);
  return {result,messages,asked,questions};
}

test("the beginner flow scopes a nested Archive icon to the selected item and resumes without remapping",async () => {
  test.setTimeout(60_000);
  let proposals = 0;
  const first = await wizard({"target.kind":"item","target.workspace":"yes","login.reader":"cancel",
    "control.description":"Archive",
    "identity.proposal":() => proposals++ ? "use" : "next"},
    {path:"/picker?absent",control:".document-card:nth-of-type(3) .symbol"});
  expect(first.result).toBe(2);
  expect(first.asked.filter(id => id === "pick.identity")).toHaveLength(1);
  expect(first.asked).not.toContain("pick.account");
  expect(proposals).toBe(2);
  expect(first.asked).toContain("pick.row");
  const resumed = await wizard();
  expect(resumed.result,resumed.messages.join("\n")).toBe(0);
  expect(resumed.asked.filter(id => id.startsWith("pick."))).toEqual([]);
  const projectPath = join(directory,"project.json");
  const config = await load(projectPath);
  expect(config.fixtures[0]).toMatchObject({objectText:"D-7",contextText:"Field notes"});
  expect(config.screens[0].containers.find(c => c.id === "item-row").locator.contains).toBe("D-7");
  expect((await cli("doctor",projectPath)).status).toBe(0);
  const reportName = (await readdir(directory)).find(name => /^observation-.*\.json$/u.test(name));
  const report = await load(join(directory,reportName));
  expect(report).toMatchObject({complete:true,failed:false});

  for (const [query,layer] of [["wrong-account","identity"],["missing-workspace","context"],["missing-ready","ready"]]) {
    const changed = structuredClone(config);
    changed.environment.timeoutMs = 150;
    changed.fixtures[0].path = "/picker?absent&"+query;
    const output = join(directory,query+".json");
    const input = join(directory,query+"-project.json");
    await writeFile(input,JSON.stringify(changed));
    expect((await cli("run",input,output)).status).toBe(2);
    const report = await load(output);
    const checks = report.cases[1].checks;
    expect(checks.find(check => check.layer === layer).outcome).toBe("INCONCLUSIVE");
    expect(checks.find(check => check.group === "permission").outcome).toBe("NOT_RUN");
  }
  const mismatch = structuredClone(config);
  mismatch.fixtures[0].path = "/picker?absent";
  mismatch.scenarios[0].assertions[0].check = "notVisible";
  const input = join(directory,"mismatch-project.json");
  await writeFile(input,JSON.stringify(mismatch));
  expect((await cli("run",input,join(directory,"mismatch.json"))).status).toBe(1);
});

test("nested account text with a visible account label needs only one selection",async () => {
  const result = await wizard({}, {path:"/picker?account=label&absent"});
  expect(result.result,result.messages.join("\n")).toBe(0);
  expect(result.asked.filter(id => id === "pick.identity")).toEqual(["pick.identity"]);
  expect(result.asked).not.toContain("pick.account");
  const config = await load(join(directory,"project.json"));
  const scope = config.screens[0].containers.find(c => c.id === "account").locator;
  expect(scope).toMatchObject({by:"markup",contains:"Account"});
  expect(config.screens[0].elements.find(e => e.id === "identity").locator.text).toEqual({from:"expectedIdentity"});
});

test("an unsuitable area explains the hit and preserves the name while selecting a better area",async () => {
  let attempts = 0;
  const result = await wizard({"identity.recovery":"area"},{
    path:"/picker?account=manual&absent",
    account:() => [
      {selector:".signed-in-name",edge:false},
      {selector:"h1",edge:false},
      {selector:"#signed-in-card",edge:true},
    ][attempts++],
  });
  expect(result.result,result.messages.join("\n")).toBe(0);
  expect(result.asked.filter(id => id === "pick.identity")).toEqual(["pick.identity"]);
  expect(attempts).toBe(3);
  expect(result.messages.join("\n")).toContain("You selected the name itself");
  expect(result.messages.join("\n")).toContain("does not contain the outlined account name");
});

for (const [mode,selector,reason] of [
  ["unstable",".css-a12345","could not establish a reusable way"],
  ["duplicate",".fixture-card[role=button]","matches 2 places"],
]) {
  test(`account areas with ${mode} markup give a specific recovery message and keep completed answers`,async () => {
    let recoveries = 0;
    const result = await wizard({"identity.recovery":() => recoveries++ ? "finish" : "area"},{
      path:`/picker?account=${mode}`,account:() => ({selector,edge:true}),
    });
    expect(result.result).toBe(2);
    expect(result.messages.join("\n")).toContain(reason);
    expect(result.asked.filter(id => id === "pick.identity")).toEqual(["pick.identity"]);
    const draft = await load(join(directory,"onboarding-draft.json"));
    expect(draft.profiles[0]).toMatchObject({expectedIdentity:"Morgan Vale"});
    expect(draft.profiles[0].storageState).toBeTruthy();
    expect(draft.elements.some(e => e.id === "identity")).toBe(false);
    expect(await readdir(directory)).not.toContain("project.json");
  });
}

test("a stale saved account area offers reselection after reopening without recapturing login",async () => {
  await wizard({"login.reader":"cancel"},{path:"/picker?absent"});
  const draftFile = join(directory,"onboarding-draft.json");
  const draft = await load(draftFile);
  draft.containers.find(c => c.id === "account").locator = {by:"testId",testId:"retired-account-area"};
  await writeFile(draftFile,JSON.stringify(draft));
  const resumed = await wizard({"identity.recovery":"different"});
  expect(resumed.result,resumed.messages.join("\n")).toBe(0);
  expect(resumed.messages.join("\n")).toContain("could not be verified after reopening");
  expect(resumed.asked.filter(id => id === "pick.identity")).toEqual(["pick.identity"]);
  expect(resumed.asked).not.toContain("login.editor");
  expect(resumed.asked).not.toContain("pick.control");
});

test("a page check needs no item and accepts an element hidden from the second account",async () => {
  const result = await wizard({}, {path:"/picker?hidden"});
  expect(result.result,result.messages.join("\n")).toBe(0);
  expect(result.asked).not.toContain("pick.object");
  const config = await load(join(directory,"project.json"));
  expect(config.fixtures[0]).toMatchObject({scope:"page"});
  expect(config.fixtures[0]).not.toHaveProperty("objectText");
  expect(config.screens[0]).not.toHaveProperty("object");
  expect(config.scenarios[1].assertions[0].check).toBe("notVisible");
  const reportName = (await readdir(directory)).find(name => /^observation-.*\.json$/u.test(name));
  const report = await load(join(directory,reportName));
  expect(report.cases[1].checks.find(check => check.group === "permission")).toMatchObject({outcome:"PASS",observed:"hidden"});
});

test("the second account can supply a control missing for the first account",async () => {
  const result = await wizard({"control.source":"other","expectation.editor":"notVisible","expectation.reader":"enabled"},
    {path:"/picker?reader-only"});
  expect(result.result,result.messages.join("\n")).toBe(0);
  expect(result.asked.indexOf("login.reader")).toBeLessThan(result.asked.indexOf("pick.control"));
  expect(result.messages.join("\n")).toContain("You are currently using Rae Finch to select Create document.");
  expect(result.questions["control.source"]).toContain("add another account in the next step");
});

test("a control exposed only after manually opening a menu cannot be saved as replayable",async () => {
  const result = await wizard({"expectation.editor":"notVisible","expectation.reader":"notVisible"},{control:".move"});
  expect(result.result).toBe(2);
  expect(result.messages.join("\n")).toContain("The selected control was not visible when re-opening the saved page");
  expect(await readdir(directory)).not.toContain("project.json");
});

test("a control without a unique locator offers recovery and keeps the description",async () => {
  const result = await wizard({"control.description":"Archive"},{control:".document-card:nth-of-type(3) .symbol"});
  expect(result.result).toBe(2);
  expect(result.messages.join("\n")).toContain("A control was selected, but no unique reusable locator was found.");
  expect(result.questions["control.retry"]).toContain("Save progress and exit");
  expect(result.asked.filter(id => id === "pick.control")).toHaveLength(1);
  const draft = await load(join(directory,"onboarding-draft.json"));
  expect(draft.controlLabel).toBe("Archive");
  expect(draft.elements.some(e => e.id === "ready")).toBe(true);
});

test("the isolated picker supports link, disabled and destructive submit targets without sending pointer or keyboard events to the app",async () => {
  const browser = await launchUI();
  try {
    const context = await browser.newContext({storageState:join(directory,"fixtures","viewer.json")});
    const page = await context.newPage();
    await page.goto(app.origin+"/picker");
    for (const [selector,type] of [[".details","a"],[".archive:disabled .symbol","button"],["form button span","button"]]) {
      const box = await page.locator(selector).boundingBox();
      const popup = getPicker(context);
      const selected = pickElement(page,"control",new AbortController().signal);
      const picker = await popup;
      const image = picker.locator("img");
      await image.hover({position:{x:box.x+box.width/2,y:box.y+box.height/2}});
      await picker.locator("#surface").focus();
      await picker.keyboard.press("Enter");
      await picker.getByRole("button",{name:"Select again"}).click();
      await chooseImage(picker,box);
      const element = await selected;
      expect(await element.evaluate(element => element.localName)).toBe(type);
      await element.dispose();
    }

    const popup = getPicker(context);
    const selected = pickElement(page,"control",new AbortController().signal).catch(error => error);
    const picker = await popup;
    const box = await page.locator(".details").boundingBox();
    await picker.locator("img").click({position:{x:box.x+5,y:box.y+5}});
    await expect(picker.getByRole("button",{name:"Confirm selection"})).toBeEnabled();
    await page.locator(".details").evaluate(node => { node.textContent = "Different action"; });
    await picker.getByRole("button",{name:"Confirm selection"}).click();
    await expect(picker.locator("#preview")).toContainText("The application page changed");
    await picker.getByRole("button",{name:"Refresh preview from the application"}).click();
    await expect(picker.locator("#surface")).toBeVisible();
    await chooseImage(picker,await page.locator(".details").boundingBox());
    const changed = await selected;
    expect(await changed.evaluate(node => node.textContent)).toBe("Different action");
    await changed.dispose();

    const refreshedPopup = getPicker(context);
    const staleClick = pickElement(page,"control",new AbortController().signal).catch(error => error);
    const refreshedPicker = await refreshedPopup;
    const staleBox = await page.locator(".details").boundingBox();
    await page.locator(".details").evaluate(node => { node.style.visibility = "hidden"; });
    await refreshedPicker.locator("img").click({position:{x:staleBox.x+5,y:staleBox.y+5}});
    await expect(refreshedPicker.locator("#preview")).toContainText("The application page changed");
    await refreshedPicker.getByRole("button",{name:"Cancel selection"}).click();
    expect(await staleClick).toBeInstanceOf(Error);
  } finally { await browser.close(); }
});

test("the picker can select a disabled button whose page style ignores pointer events",async () => {
  const browser = await launchUI();
  try {
    const context = await browser.newContext({storageState:join(directory,"fixtures","viewer.json")});
    const page = await context.newPage();
    await page.goto(app.origin+"/picker");
    const button = page.locator(".archive:disabled");
    await button.evaluate(node => { node.style.pointerEvents = "none"; });
    const icon = await button.locator(".symbol").boundingBox();
    const popup = getPicker(context);
    const selected = pickElement(page,"control",new AbortController().signal);
    const picker = await popup;
    const heading = await page.locator("h1").boundingBox();
    await picker.locator("img").click({position:{x:heading.x+10,y:heading.y+heading.height/2}});
    await expect(picker.locator("#preview")).toContainText("No supported control selected");
    await picker.getByRole("button",{name:"Select again"}).click();
    await chooseImage(picker,icon);
    const element = await selected;
    expect(await element.evaluate(element => element.matches("button.archive:disabled"))).toBe(true);
    await expect(button).toBeDisabled();
    await element.dispose();
  } finally { await browser.close(); }
});

for (const kind of ["native","aria"]) {
  test(`saves the original ${kind} disabled control and evaluates it under both accounts`,async () => {
    const path = "/picker?disabled-control="+kind;
    const label = "Creation button";
    const result = await wizard({
      "identity.0":"Rae Finch","identity.1":"Morgan Vale",
      "control.description":label,"expectation.editor":"disabled","expectation.reader":"enabled",
    },{path,control:".create .symbol"});
    expect(result.result,result.messages.join("\n")).toBe(0);
    expect(result.asked.indexOf("control.description")).toBeLessThan(result.asked.indexOf("control.source"));
    expect(result.messages.join("\n")).toContain("Point to Creation button or its icon.");
    expect(result.questions["control.source"]).toContain("You are currently using Rae Finch. Can you see Creation button");
    expect(result.questions["control.source"]).toContain("A greyed-out or disabled control still counts as visible.");

    const project = await load(join(directory,"project.json"));
    expect(project.scenarios[0].operation).toBe("Creation-button");
    const browser = await launchUI();
    try {
      for (const [index,account] of project.profiles.entries()) {
        const context = await browser.newContext({storageState:join(directory,account.storageState)});
        const page = await context.newPage();
        await page.goto(app.origin+path);
        const name = project.scenarios[index].assertions[0].element;
        const selected = await reader(page,project.screens[0],account.expectedIdentity)(name);
        expect(await selected.evaluate(node => node === document.querySelector(".create"))).toBe(true);
        await expect(selected).toBeVisible();
        if (index === 0) {
          expect(await selected.evaluate(node => getComputedStyle(node).pointerEvents)).toBe("none");
          await expect(selected).toBeDisabled();
        } else await expect(selected).toBeEnabled();
        await context.close();
      }
    } finally { await browser.close(); }
    const reportFile = (await readdir(directory)).find(name => /^observation-.*\.json$/u.test(name));
    const report = await load(join(directory,reportFile));
    expect(report.cases.map(item => item.checks.find(check => check.group === "permission").observed)).toEqual(["disabled","enabled"]);
  });
}

test("YAML template, disabled mapping and updated expectations use the normal runner",async () => {
  test.setTimeout(60_000);
  const path = join(directory,"checks.yaml");
  await wizard({directory:`"${directory}"`,"intent.validate":"finish"},{},true);
  const starter = await readFile(path,"utf8");
  expect(starter).toContain("#");
  expect(starter).toMatch(/^    accounts: \[reader\]/mu);
  expect(starter).toMatch(/^  ignore_https_errors: false/mu);
  expect(starter.match(/^  - id:/gmu)).toHaveLength(1);
  const [active,commented] = starter.split("# Add this item under checks to use more than one target:");
  await writeFile(path,active.trimEnd()+"\n"+commented.trim().replace(/^# /gmu,"")+"\n");
  expect((await cli("validate",path)).status).toBe(0);
  const invalid = "version: 1\nversion: 1\n";
  await writeFile(path,invalid);
  const syntax = await wizard({"intent.validate":(() => { let first = true; return () => {
    if (first) { first = false; return "validate"; }
    return "finish";
  }; })()},{},true);
  expect(syntax.messages.join("\n")).toMatch(/keys must be unique/iu);
  expect(await readFile(path,"utf8")).toBe(invalid);
  const input = starter.replace("https://app.example.test",app.origin)
    .replace("sign_in: manual","sign_in: saved").replace("  reader:","  editor:")
    .replace("accounts: [reader]","accounts: [editor]").replace("Morgan Vale","Rae Finch")
    .replace("page: /documents","page: /picker?disabled-control=native");
  await writeFile(path,input.replace("accounts: [editor]","accounts: [operator]"));
  const validation = await cli("validate",path);
  expect(validation.status).toBe(2);
  expect(validation.stderr).toContain("account operator is not defined");
  await writeFile(path,input);
  expect((await cli("validate",path)).status).toBe(0);
  expect(JSON.parse((await cli("plan",path)).stdout)[0].mapping).toBe("needs mapping");
  const mapped = await wizard({"intent.validate":"validate","identity.0":"Rae Finch"},{control:".create .symbol"},true);
  expect(mapped.result,mapped.messages.join("\n")).toBe(0);
  expect(mapped.asked.filter(q => q.startsWith("login."))).toEqual(["login.editor"]);
  expect(await readFile(path,"utf8")).toBe(input);
  const reports = join(directory,"results");
  const outputs = await readdir(reports);
  expect(outputs.some(name => name.endsWith(".html"))).toBe(true);
  const report = await load(join(reports,outputs.find(name => /^run-.*\.json$/u.test(name))));
  expect(report.cases[0].checks.find(c => c.group === "permission").observed).toBe("disabled");
  expect(await app.actions()).toBe(0);

  const changed = input.replace("expect: visible-disabled","expect: visible-enabled");
  await writeFile(path,changed);
  const resumed = await wizard({"intent.validate":"validate"},{},true);
  expect(resumed.result).toBe(1);
  expect(resumed.asked.some(q => q.startsWith("pick."))).toBe(false);

  const newCheck = changed.slice(changed.indexOf("  - id:")).replace("reader-cannot-create","another-check")
    .replace("control: Create document","control: Open details");
  await writeFile(path,changed.trimEnd()+"\n"+newCheck);
  const plan = JSON.parse((await cli("plan",path)).stdout);
  expect(plan.map(c => c.mapping)).toEqual(["mapped","needs mapping"]);
  expect((await cli("run",path,join(directory,"incomplete.json"))).status).toBe(1);
  const incomplete = await load(join(directory,"incomplete.json"));
  expect(incomplete.cases).toHaveLength(2);
  expect(incomplete.summary).toMatchObject({failed:1,incomplete:1});
  const added = await wizard({"intent.validate":"validate","control.source":"here"},{control:".details"},true);
  expect(added.result,added.messages.join("\n")).toBe(1);
  expect(added.asked.filter(q => q.startsWith("pick."))).toEqual(["pick.control"]);
  await writeFile(path,changed.replace("disabled-control=native","disabled-control=aria"));
  expect((await cli("run",path,join(directory,"stale.json"))).status).toBe(2);
});

test("YAML defaults to manual and passes the mapping page into immediate execution",async () => {
  const path = join(directory,"checks.yaml");
  await writeFile(path,`version: 1
name: Fictional checks
application:
  url: ${app.origin}
accounts:
  editor:
    identity: Morgan Vale
checks:
  - id: creation
    description: Editors can create a document
    accounts: [editor]
    page: /picker
    workspace: null
    control: Create document
    expect: visible-enabled
`);
  let checked = false;
  const result = await wizard({"intent.validate":"validate"},{},true,async (file,_json,_html,live) => {
    const project = await compileIntent(file);
    const page = await live.page(project.environment,project.profiles[0]);
    expect(new URL(page.url()).pathname).toBe("/picker");
    expect(page.context().pages()).toEqual([page]);
    const observations = [];
    await collectUI(project,file,observationPlan(project),o => observations.push(o),new AbortController().signal,"observe",live);
    expect(await live.page(project.environment,project.profiles[0])).toBe(page);
    expect(observations[0].uiChecks.find(c => c.group === "permission").outcome).toBe("PASS");
    checked = true;
    return 0;
  });
  expect(result.result,result.messages.join("\n")).toBe(0);
  expect(checked).toBe(true);
  expect(result.asked.filter(q => q.startsWith("manual.login"))).toEqual(["manual.login.editor"]);
  expect((await readdir(directory)).some(n => n.startsWith("session-"))).toBe(false);
});

test("YAML maps an absent control with a separate configured account",async () => {
  const path = join(directory,"checks.yaml");
  await writeFile(path,`version: 1
name: Fictional checks
application:
  url: ${app.origin}
  sign_in: saved
accounts:
  reader:
    identity: Rae Finch
  editor:
    identity: Morgan Vale
checks:
  - id: creation
    description: Readers cannot see Create document
    accounts: [reader]
    page: /picker?absent
    workspace: null
    control: Create document
    expect: not-visible
`);
  const result = await wizard({"intent.validate":"validate","control.source":"other","control.mapping-account":"editor"},{},true);
  expect(result.result,result.messages.join("\n")).toBe(0);
  const reports = join(directory,"results");
  const reportName = (await readdir(reports)).find(n => /^run-.*\.json$/u.test(n));
  const report = await load(join(reports,reportName));
  expect(report.cases).toHaveLength(1);
  expect(report.cases[0].observation.browserSubject).toBe("Rae Finch");
  expect(report.cases[0].checks.find(c => c.group === "permission").observed).toBe("absent");
});

test("YAML targets reuse and verify the account mapping across pages",async () => {
  await writeFile(join(directory,"checks.yaml"),`version: 1
name: Fictional checks
application:
  url: ${app.origin}
  sign_in: saved
accounts:
  reader:
    identity: Rae Finch
checks:
  - id: creation
    description: Readers cannot create documents
    accounts: [reader]
    workspace: null
    expect: visible-disabled
    targets:
      - id: table
        page: /picker?disabled-control=native
        control: Create document
      - id: cards
        page: /picker?disabled-control=aria
        control: Create document
`);
  const result = await wizard({"intent.validate":"validate"},{control:".create .symbol"},true);
  expect(result.result,result.messages.join("\n")).toBe(0);
  expect(result.asked.filter(q => q === "pick.identity")).toHaveLength(1);
  expect(result.asked.filter(q => q === "pick.control")).toHaveLength(2);
  expect(result.asked.filter(q => q === "login.reader")).toHaveLength(1);
});

test("YAML picker saves after Escape and automatically maps the next case, with accurate result totals",async () => {
  test.setTimeout(60_000);
  const path = join(directory,"checks.yaml");
  const source = (await readFile("examples/checks-acceptance.yaml","utf8")).replace("http://127.0.0.1:4175",app.origin)
    .replace("sign_in: manual","sign_in: saved");
  await writeFile(path,source);
  const first = await wizard({"intent.validate":"validate"},{escape:"control"},true);
  expect(first.asked.filter(q => q === "pick.identity")).toHaveLength(1);
  expect(first.messages.join("\n")).toContain("Selection canceled");
  expect(JSON.parse((await cli("plan",path)).stdout).map(c => c.mapping)).toEqual(["needs mapping","needs mapping"]);

  const resumed = await wizard({"intent.validate":"validate"},{},true);
  expect(resumed.result,resumed.messages.join("\n")).toBe(0);
  expect(resumed.asked.filter(q => q === "intent.action")).toHaveLength(2);
  expect(resumed.asked.filter(q => q === "pick.identity")).toHaveLength(1);
  expect(resumed.asked.filter(q => q === "pick.ready")).toHaveLength(1);
  const outputs = ["pass","fail","incomplete","mixed"];
  const wrongEditor = source.replace("expect: visible-enabled","expect: visible-disabled");
  const hiddenReader = source.replace(/expect: visible-disabled$/mu,"expect: not-visible");
  const stateFile = join(directory,"demo-state.txt");
  for (const [index,[yaml,state,status,counts]] of [
    [source,"normal",0,[2,0,0,0]],
    [wrongEditor,"normal",1,[1,1,0,0]],
    [hiddenReader,"loading",2,[1,0,1,1]],
    [hiddenReader.replace("expect: visible-enabled","expect: visible-disabled"),"loading",1,[0,1,1,1]],
  ].entries()) {
    await writeFile(path,yaml);
    await writeFile(stateFile,state);
    const json = join(directory,outputs[index]+".json"), html = join(directory,outputs[index]+".html");
    const result = await cli("run",path,json,"--html",html);
    expect(result.status,result.stderr).toBe(status);
    const {summary,cases} = await load(json);
    const [passed,failed,incomplete,incompleteCoverage] = counts;
    expect(summary).toEqual({planned:2,accounts:2,passed,failed,incomplete,incompleteCoverage});
    expect(result.stdout).toContain(`${passed} passed, ${failed} failed, ${incomplete} incomplete`);
    expect(result.stdout).toContain("[1/2] editor");
    expect(result.stdout).toContain("Create document");
    expect(result.stdout).toContain("JSON evidence saved to "+json);
    expect(result.stdout).toContain("Readable HTML report saved to "+html);
    expect(await readFile(html,"utf8")).toContain(`${passed} passed, ${failed} failed, ${incomplete} incomplete`);
    if (state === "loading") {
      const reader = cases[1];
      expect(reader.checks.find(c => c.layer === "ready").expected).toContain("Document library");
      expect(reader.checks.find(c => c.layer === "ready").outcome).toBe("INCONCLUSIVE");
      expect(reader.checks.find(c => c.group === "permission").outcome).toBe("NOT_RUN");
    }
  }
  await writeFile(stateFile,"normal");
  await writeFile(path,source);
  const blocker = join(directory,"not-a-folder");
  await writeFile(blocker,"unchanged");
  const failed = await cli("run",path,join(blocker,"broken.json"),"--html",join(directory,"usable.html"));
  expect(failed.status).toBe(2);
  expect(failed.stderr).toContain(join(blocker,"broken.json"));
  expect(failed.stdout).toContain("Readable HTML report saved to");
  expect(failed.stdout).not.toContain("JSON evidence saved to");
  expect(app.actions()).toBe(0);
});

test("direct picker waits for asynchronously rendered application content",async () => {
  const browser = await launchUI();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route("**/late",route => route.fulfill({contentType:"text/html",body:
      '<div style="width:100vw;height:100vh"></div>'}));
    await page.goto(app.origin+"/late");
    const prompts = new Prompts({show:()=>{},answer:async () => { throw Error("Unexpected terminal prompt"); }},new AbortController().signal,true);
    const opened = context.waitForEvent("page");
    const selected = select(prompts,page,"identity",undefined,undefined,"Morgan Vale");
    const picker = await opened;
    await expect(picker.locator("#preview")).toContainText("Preparing preview");
    await expect(picker.locator("#surface")).toBeHidden();
    await expect(picker.getByRole("button",{name:"Confirm selection"})).toBeDisabled();
    await page.evaluate(() => {
      const account = document.createElement("span");
      account.id = "signed-in";
      account.textContent = "Morgan Vale";
      document.body.replaceChildren(account);
    });
    await expect(picker.locator("#surface")).toBeVisible();
    await chooseImage(picker,await page.locator("#signed-in").boundingBox());
    const name = await selected;
    expect(await name.evaluate(element => element.textContent)).toBe("Morgan Vale");
    await name.dispose();
    expect(page.isClosed()).toBe(false);
  } finally { await browser.close(); }
});

test("blank capture stays unavailable until refreshed and picker closure preserves the application",async () => {
  const browser = await launchUI();
  try {
    const context = await browser.newContext({storageState:join(directory,"fixtures","viewer.json")});
    const page = await context.newPage();
    await page.goto(app.origin+"/picker?disabled-control=native");
    // Cover the viewport without removing the content or changing its hit targets.
    await page.evaluate(() => {
      const blank = document.createElement("div");
      blank.id = "blank-capture";
      blank.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:white;pointer-events:none";
      document.documentElement.append(blank);
    });
    const opened = context.waitForEvent("page");
    const selected = pickElement(page,"control",new AbortController().signal).catch(error => error);
    const picker = await opened;
    await expect(picker.locator("#preview")).toContainText("blank application preview");
    await expect(picker.locator("#surface")).toBeHidden();
    await page.locator("#blank-capture").evaluate(node => node.remove());
    await picker.getByRole("button",{name:"Refresh preview from the application"}).click();
    await expect(picker.locator("#surface")).toBeVisible();
    await chooseImage(picker,await page.locator(".create").boundingBox());
    const control = await selected;
    if (control instanceof Error) throw control;
    expect(await control.evaluate(node => node.disabled)).toBe(true);
    await control.dispose();

    const reopened = getPicker(context);
    const canceled = pickElement(page,"identity",new AbortController().signal).catch(error => error);
    await (await reopened).close();
    expect(await canceled).toBeInstanceOf(PickerClosed);
    expect(page.isClosed()).toBe(false);
    await expect(page.locator(".signed-in-name")).toHaveText("Rae Finch");
  } finally { await browser.close(); }
});

test("return to application resumes selection on the same live tab",async () => {
  const browser = await launchUI();
  try {
    const context = await browser.newContext({storageState:join(directory,"fixtures","viewer.json")});
    const page = await context.newPage();
    await page.goto(app.origin+"/picker?disabled-control=native");
    let reopened;
    const prompts = new Prompts({show:()=>{},answer:async ({id}) => {
      expect(id).toBe("pick.reopen");
      expect(page.isClosed()).toBe(false);
      reopened = getPicker(context);
      return "reopen";
    }},new AbortController().signal,true);
    const opened = getPicker(context);
    const selected = select(prompts,page,"control",undefined,"Create document","Rae Finch");
    const picker = await opened;
    await picker.getByRole("button",{name:"Return to application"}).click();
    await expect.poll(() => Boolean(reopened)).toBe(true);
    await chooseImage(await reopened,await page.locator(".create").boundingBox());
    const control = await selected;
    expect(await control.evaluate(node => node.disabled)).toBe(true);
    await control.dispose();
    expect(page.isClosed()).toBe(false);
  } finally { await browser.close(); }
});

test("closing the application during direct YAML selection triggers account recovery",async () => {
  const path = join(directory,"checks.yaml");
  const source = (await readFile("examples/checks-acceptance.yaml","utf8")).replace("http://127.0.0.1:4175",app.origin);
  await writeFile(path,source.slice(0,source.indexOf("  - id: reader-cannot-create")));
  let ran = false;
  const result = await wizard({"intent.validate":"validate","manual.recovery":"signin"},{closeSource:"identity"},true,
    async (file,_json,_html,live) => {
      const project = await compileIntent(file);
      const observations = [];
      await collectUI(project,file,observationPlan(project),o => observations.push(o),new AbortController().signal,"observe",live);
      expect(observations[0].uiChecks.find(c => c.group === "permission").outcome).toBe("PASS");
      ran = true;
      return 0;
    });
  expect(result.result,result.messages.join("\n")).toBe(0);
  expect(ran).toBe(true);
  expect(result.questions["manual.recovery"]).toContain("Reopen Chromium and sign in");
  expect(result.messages.join("\n")).not.toContain("Selection canceled");
});


async function workspaceAcceptance() {
  const file = join(directory,"checks.yaml");
  const source = (await readFile("examples/checks-workspace-acceptance.yaml","utf8"))
    .replace("http://127.0.0.1:4175",app.origin);
  return {file,source};
}

test("workspace mismatch saves its locator and reports every case alongside a permission failure",async () => {
  test.setTimeout(60_000);
  const {file,source} = await workspaceAcceptance();
  // Place the mismatch first to exercise continuing directly to the other cases.
  const start = source.indexOf("  - id: enabled");
  const blocked = source.indexOf("  - id: workspace-mismatch");
  await writeFile(file,(source.slice(0,start)+source.slice(blocked)+source.slice(start,blocked)).replace("sign_in: manual","sign_in: saved"));
  const result = await wizard({"intent.validate":"validate","workspace.mismatch":"block"},{},true);
  expect(result.result,result.messages.join("\n")).toBe(1);
  const transcript = result.messages.join("\n");
  expect(transcript).toContain("Workspace does not match this check.\nExpected in checks.yaml: Archive team\nObserved on the page: Field notes");
  expect(transcript).not.toContain("Selection canceled");
  expect(result.asked.filter(q => q === "workspace.mismatch")).toHaveLength(1);
  expect(result.asked.filter(q => q === "intent.action")).toHaveLength(2);
  const mapping = await load(join(directory,"checks-mappings.json"));
  const stalled = Object.values(mapping.bindings).find(binding => binding.blocked === "workspace");
  expect(stalled.elements.map(e => e.id)).toEqual(["identity","ready","context"]);
  const reports = join(directory,"results");
  const reportName = (await readdir(reports)).find(n => /^run-.*\.json$/u.test(n));
  const report = await load(join(reports,reportName));
  expect(report.summary).toMatchObject({planned:4,passed:2,failed:1,incomplete:1,incompleteCoverage:1});
  expect(report.complete).toBe(false);
  const mismatch = report.cases[0];
  expect(mismatch.checks.find(c => c.layer === "context")).toMatchObject({outcome:"INCONCLUSIVE",observed:"Field notes",
    expected:expect.stringContaining("Archive team")});
  expect(mismatch.checks.find(c => c.group === "permission").outcome).toBe("NOT_RUN");

  // Run evidence is read again even though the mapping file remembers the block.
  await writeFile(join(directory,"demo-state.txt"),"workspace-corrected");
  const fixedPath = join(directory,"workspace-now-correct.json");
  expect((await cli("run",file,fixedPath)).status).toBe(1);
  const fixed = (await load(fixedPath)).cases[0];
  expect(fixed.checks.find(c => c.layer === "context")).toMatchObject({outcome:"PASS",observed:"Archive team"});
  expect(fixed.checks.find(c => c.group === "permission")).toMatchObject({outcome:"NOT_RUN",reason:"Missing UI mapping for control"});
});

for (const correction of ["reload","application"]) {
  test("workspace "+correction+" resumes mapping in the same manual session",async () => {
    const {file,source} = await workspaceAcceptance();
    const single = source.slice(0,source.indexOf("  - id: enabled"))+source.slice(source.indexOf("  - id: workspace-mismatch"));
    await writeFile(file,single);
    let accountPage;
    const result = await wizard({
      "intent.validate":"validate",
      "workspace.mismatch":async browser => {
        accountPage = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes("workspace-mismatch"));
        if (correction === "reload") await writeFile(file,single.replace("workspace: Archive team","workspace: Field notes"));
        return correction;
      },
      "workspace.recheck":async () => {
        await writeFile(join(directory,"demo-state.txt"),"workspace-corrected");
        await accountPage.reload();
        return "recheck";
      },
    },{},true,async (path,_json,_html,live) => {
      const project = await compileIntent(path);
      expect(await live.page(project.environment,project.profiles[0])).toBe(accountPage);
      const observations = [];
      await collectUI(project,path,observationPlan(project),obs => observations.push(obs),new AbortController().signal,"observe",live);
      expect(observations[0].uiChecks.find(c => c.group === "permission").outcome).toBe("PASS");
      return 0;
    });
    expect(result.result,result.messages.join("\n")).toBe(0);
    expect(result.asked.filter(q => q === "manual.login.reader")).toHaveLength(1);
    expect(result.asked.filter(q => q === "pick.context")).toHaveLength(1);
    expect(result.asked.filter(q => q === "pick.identity")).toHaveLength(1);
    expect((await readFile(file,"utf8")).includes("workspace: Archive team")).toBe(correction === "application");
  });
}

test("ambiguous workspace mapping is distinct from a workspace mismatch and Escape",async () => {
  const {file,source} = await workspaceAcceptance();
  const single = source.slice(0,source.indexOf("  - id: enabled"))+source.slice(source.indexOf("  - id: workspace-mismatch"));
  await writeFile(file,single.replace("workspace-mismatch=1","duplicate-workspace=1"));
  let picks = 0;
  const selectors = {context:() => {
    picks++;
    // Cancel the next preview after the first selection proves ambiguous.
    selectors.escape = "context";
    return {selector:".active-workspace"};
  }};
  const result = await wizard({"intent.validate":"validate"},selectors,true);
  expect(picks).toBe(1);
  expect(result.messages.join("\n")).toContain("Workspace mapping needs a unique visible element");
  expect(result.messages.join("\n")).toContain("Selection canceled");
  expect(result.asked).not.toContain("workspace.mismatch");
});
