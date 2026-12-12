import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { onboard } from "../dist/onboard.js";
import { credentialValue, withProjectCredentials } from "../dist/credentials.js";
import { bindingKey, compileIntent, intentTemplate, readIntent, scopeKey, sessionKey, workspaceBindingKey } from "../dist/intent.js";
import { collectUI, launchUI } from "../dist/ui-observation.js";
import { observationPlan } from "../dist/ui-project.js";

const exec = promisify(execFile);
const readJSON = async path => JSON.parse(await readFile(path,"utf8"));
const secrets = {
  AC_READER_USERNAME:"finch-fixture-user", AC_READER_PASSWORD:"finch-fixture-password",
  AC_EDITOR_USERNAME:"vale-fixture-user", AC_EDITOR_PASSWORD:"vale-fixture-password",
};

test("map a form once, run headless in isolated sessions, and bound authentication failures and expiry",async () => {
  test.setTimeout(220000);
  const directory = await mkdtemp(join(tmpdir(),"AccessCheck form "));
  const users = new Map([
    [secrets.AC_READER_USERNAME,{id:"reader",name:"Rae Finch",password:secrets.AC_READER_PASSWORD}],
    [secrets.AC_EDITOR_USERNAME,{id:"editor",name:"Morgan Vale",password:secrets.AC_EDITOR_PASSWORD}],
  ]);
  const sessions = new Map(), signIns = {reader:0,editor:0};
  let duplicate = false, unsupported = false, extraSubmit = false, javascript = false, actions = 0, expireReader = false, expired = 0, loginPageVisits = 0;
  const server = createServer(async (req,res) => {
    const render = (status,html) => {
      res.writeHead(status,{"content-type":"text/html; charset=utf-8"});
      res.end(html);
    };
    const wrapper = javascript ? "section" : "form";
    const form = `<h1>Sign in</h1><${wrapper} id="login" action="${unsupported ? "http://127.0.0.1:1/unapproved" : "/sign-in"}" method="post">
      <label>Username <input id="login-user" name="username"></label>
      ${duplicate ? '<input id="login-user" name="duplicate">' : ''}
      <label>Password <input id="login-password" name="password" type="password"></label>
      <button id="login-submit" type="${javascript ? "button" : "submit"}" disabled>Sign in</button></${wrapper}>
      ${extraSubmit ? '<button data-fixture-other type="button">Other form</button><button type="button">Other form</button>' : ''}
      <script>
        const username = document.getElementById("login-user");
        const password = document.getElementById("login-password");
        const submit = document.getElementById("login-submit");
        const login = document.getElementById("login");
        login.addEventListener("input", () => {
          submit.disabled = !username.value || !password.value;
        });
        ${javascript ? `submit.addEventListener("click", async () => {
          const result = await fetch("/sign-in",{method:"POST",body:new URLSearchParams({username:username.value,password:password.value})});
          if (result.ok) login.remove();
        });` : ""}
      </script>`;
    if (req.url === "/sign-in") {
      if (req.method !== "POST") { loginPageVisits++; return render(200,form); }
      let body = "";
      for await (const chunk of req) body += chunk;
      const data = new URLSearchParams(body);
      const user = users.get(data.get("username"));
      if (user) signIns[user.id]++;
      if (!user || data.get("password") !== user.password) return render(401,form);
      const token = randomUUID();
      sessions.set(token,{user,visits:0});
      res.writeHead(303,{"set-cookie":`session=${token}; HttpOnly; Path=/`,location:"/landing"});
      return res.end();
    }
    if (req.url === "/landing") return render(200,"<h1>Signed in</h1>");
    if (req.url === "/action") { actions++; return render(200,"Action recorded"); }
    if (req.url !== "/documents") return render(404,"Unknown page");
    const token = req.headers.cookie?.match(/session=([^;]+)/)?.[1];
    const session = sessions.get(token);
    if (!session) return render(401,"Session required");
    if (expireReader && session.user.id === "reader" && session.visits++ > 0) {
      sessions.delete(token);
      expired++;
      return render(401,"Session expired");
    }
    render(200,`<header><span id="signed-in">${session.user.name}</span><span id="workspace">Field notes</span></header>
      <h1>Document library</h1><form action="/action" method="post">
      <button id="create" ${session.user.id === "reader" ? "disabled" : ""}>Create document</button></form>`);
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const origin = "http://127.0.0.1:"+server.address().port;
  const intentPath = join(directory,"checks.yaml"), mapPath = join(directory,"checks-mappings.json");
  const check = (id,account,expectation) => `  - id: ${id}
    description: Create document for ${account}
    accounts: [${account}]
    page: /documents
    workspace: null
    control: Create document
    expect: ${expectation}
`;
  const yaml = `version: 1
name: Document form login
application:
  url: ${origin}
  sign_in: form
login:
  page: /sign-in
  timeout_ms: 4500
accounts:
  reader:
    identity: Rae Finch
    credentials:
      username_env: AC_READER_USERNAME
      password_env: AC_READER_PASSWORD
  editor:
    identity: Morgan Vale
    credentials:
      username_env: AC_EDITOR_USERNAME
      password_env: AC_EDITOR_PASSWORD
checks:
${check("reader-first","reader","visible-disabled")}${check("editor-first","editor","visible-enabled")}${check("reader-second","reader","visible-disabled")}${check("reader-third","reader","visible-disabled")}`;
  const originalEnvironment = Object.fromEntries(Object.keys(secrets).map(key => [key,process.env[key]]));
  const signal = new AbortController().signal;
  const credentialsPath = join(directory,"credentials.env");
  const localSecrets = Object.entries(secrets).map(([name,value]) => name+"="+value).join("\n")+"\n";
  const reports = join(directory,"results");
  const cli = async (args,overrides = {},npm = false,responses = []) => {
    const env = {...process.env,ACCESSCHECK_UI_TRACE:"1"};
    for (const name of Object.keys(secrets)) delete env[name];
    Object.assign(env,overrides);
    const npmCLI = process.env.npm_execpath ? join(dirname(process.env.npm_execpath),"npm-cli.js") :
      join(dirname(process.execPath),"node_modules","npm","bin","npm-cli.js");
    const systemNpm = npm && !process.env.npm_execpath && process.platform !== "win32";
    const launcher = npm ? [...(systemNpm ? [] : [npmCLI]),"run","ac","--"] : ["dist/cli.js"];
    const child = exec(systemNpm ? "npm" : process.execPath,[...launcher,...args],{env,timeout:50000});
    if (responses.length) {
      let output = "";
      let next = 0;
      child.child.stdout.on("data",chunk => {
        output += chunk;
        const response = responses[next];
        const index = response ? output.indexOf(response[0]) : -1;
        if (index >= 0) {
          output = output.slice(index+response[0].length);
          next++;
          response[2]?.();
          child.child.stdin.write(response[1]+"\r");
        }
      });
    }
    try { return {status:0,...await child}; }
    catch (error) { return {status:error.code,stdout:error.stdout,stderr:error.stderr}; }
  };
  const reportFiles = result => {
    const json = result.stdout?.match(/^JSON evidence saved to (.*)$/mu)?.[1];
    const html = result.stdout?.match(/^Readable HTML report saved to (.*)$/mu)?.[1];
    return {...result,json,html};
  };
  const standalone = async (input = directory, overrides, npm) =>
    reportFiles(await cli(["run",input,"--non-interactive"],overrides,npm));
  try {
    const formExample = intentTemplate.match(/^# application:\r?\n[\s\S]+?(?=^#\s*$)/mu)[0].replace(/^# ?/gmu,"");
    const fromTemplate = intentTemplate.slice(0,intentTemplate.indexOf("application:"))+formExample+
      intentTemplate.slice(intentTemplate.indexOf("checks:"),intentTemplate.indexOf("# For unattended form sign-in"));
    await writeFile(intentPath,fromTemplate);
    expect((await readIntent(intentPath)).application.sign_in).toBe("form");
    for (const timeout of [0,1.5,120001]) {
      await writeFile(intentPath,yaml.replace("timeout_ms: 4500",`timeout_ms: ${timeout}`));
      await expect(readIntent(intentPath)).rejects.toThrow("login.timeout_ms");
    }
    await writeFile(intentPath,yaml);
    const offline = {AC_READER_USERNAME:"",AC_READER_PASSWORD:"",AC_EDITOR_USERNAME:"",AC_EDITOR_PASSWORD:""};
    expect((await cli(["validate",intentPath],offline)).status).toBe(0);
    expect((await cli(["plan",intentPath],offline)).status).toBe(2);
    expect(signIns).toEqual({reader:0,editor:0});
    await expect(async () => {
      await writeFile(intentPath,yaml.replace("page: /sign-in","page: https://unrelated.example/sign-in"));
      await readIntent(intentPath);
    }).rejects.toThrow();
    await writeFile(intentPath,yaml);

    for (const name of Object.keys(secrets)) delete process.env[name];
    await writeFile(credentialsPath,localSecrets);
    const otherFolder = join(directory,"Separate project");
    await mkdir(otherFolder);
    await writeFile(join(otherFolder,"credentials.env"),"AC_READER_USERNAME=other-local-reader\n");
    await withProjectCredentials(directory,async () => {
      expect(credentialValue("AC_READER_PASSWORD")).toBe(secrets.AC_READER_PASSWORD);
      await withProjectCredentials(otherFolder,async () => {
        expect(credentialValue("AC_READER_USERNAME")).toBe("other-local-reader");
        expect(credentialValue("AC_READER_PASSWORD")).toBeUndefined();
      });
      expect(credentialValue("AC_READER_PASSWORD")).toBe(secrets.AC_READER_PASSWORD);
    });
    expect(credentialValue("AC_READER_PASSWORD")).toBeUndefined();
    const missing = await cli(["doctor",`"${otherFolder}"`,"--json","--non-interactive"]);
    expect(missing.status).toBe(2);
    expect(JSON.parse(missing.stdout).diagnostics[0].message).toContain("Could not find checks.yaml");
    expect(JSON.parse(missing.stdout).diagnostics[0].message).toContain("npm.cmd run ac -- onboard");
    expect((await cli([],{},true)).stdout).toContain("Open the interactive menu");
    await unlink(credentialsPath);
    const coldReport = join(directory,"missing-credentials.json");
    const cold = await cli(["run",intentPath,coldReport,"--non-interactive"],{ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH:join(directory,"never-launch")});
    expect(cold.status).toBe(2);
    expect(cold.stderr).toContain("AC_READER_PASSWORD");
    expect(cold.stderr).not.toContain("Starting Chromium");
    await expect(readFile(credentialsPath)).rejects.toMatchObject({code:"ENOENT"});
    expect((await readJSON(coldReport)).cases.every(entry => entry.checks.some(check => check.diagnostic?.code === "login_secret_missing"))).toBe(true);

    await unlink(intentPath);
    const interactions = [], messages = [], tasks = [], results = [];
    let contexts = 0;
    let choseLoginOnly = false, credentialActions = 0, signInConfirmations = 0;
    const launch = async () => {
      const browser = await launchUI();
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async options => {
        contexts++;
        const context = await newContext(options);
        context.on("page",picker => {
          const application = context.pages().find(page => page !== picker);
          if (!application) return;
          const interaction = (async () => {
            await expect(picker.locator("img")).toBeVisible();
            const task = await picker.locator("#task").getAttribute("data-task");
            tasks.push(task);
            if (task.startsWith("login-")) {
              await expect(application.locator("#login-user")).toHaveValue("");
              await expect(application.locator("#login-password")).toHaveValue("");
              expect(signIns).toEqual({reader:0,editor:0});
            }
            const selector = {identity:"#signed-in",ready:"h1",control:"#create","login-username":"#login-user",
              "login-password":"#login-password","login-submit":"#login-submit"}[task];
            const box = await application.locator(selector).boundingBox();
            await picker.locator("img").click({position:{x:box.x+box.width/2,y:box.y+box.height/2}});
            await picker.getByRole("button",{name:"Confirm selection"}).click();
          })();
          interaction.catch(() => picker.close());
          interactions.push(interaction);
        });
        return context;
      };
      return browser;
    };
    const onboardStatus = await onboard({
      show:message => messages.push(message),
      answer:async ({id,defaultValue}) => {
        if (id === "directory") throw Error("The project folder was already selected");
        if (id === "intent.validate") {
          expect(await readFile(intentPath,"utf8")).toContain("sign_in: manual");
          await writeFile(intentPath,yaml.replace("sign_in: form","sign_in: manual"));
          return "validate";
        }
        if (id === "intent.sign-in.reload") {
          expect(signIns).toEqual({reader:0,editor:0});
          await writeFile(intentPath,yaml);
          return "reload";
        }
        if (id === "intent.action" && defaultValue === "credentials" && !choseLoginOnly) {
          choseLoginOnly = true;
          return "login";
        }
        if (id === "intent.credentials") {
          expect(signIns).toEqual({reader:0,editor:0});
          if (credentialActions++ === 0) return "create";
          const template = await readFile(credentialsPath,"utf8");
          for (const [name,secret] of Object.entries(secrets)) {
            expect(template).toMatch(new RegExp("^"+name+"=$","m"));
            expect(template).not.toContain(secret);
          }
          expect(Object.keys((await readJSON(mapPath)).loginForms)).toHaveLength(1);
          await writeFile(credentialsPath,localSecrets);
          return "reload";
        }
        if (id === "intent.login.submit") { signInConfirmations++; return "submit"; }
        if (defaultValue !== undefined) return "";
        throw Error("Unexpected prompt: "+id);
      },
    },signal,async (path,_json,_html,live) => {
      const project = await compileIntent(path);
      await collectUI(project,path,observationPlan(project),result => results.push(result),signal,"observe",live);
      return 0;
    },launch,true,true,`'${directory}'`);
    await Promise.all(interactions);
    expect(onboardStatus,messages.join("\n")).toBe(0);
    expect(tasks.filter(task => task.startsWith("login-")),messages.join("\n")).toEqual(["login-username","login-password","login-submit"]);
    expect(contexts,messages.join("\n")).toBe(3); // One mapping-only window, then one authenticated context per account.
    expect(credentialActions).toBe(2);
    expect(signInConfirmations).toBe(0);
    expect(results).toHaveLength(4);
    expect(results.flatMap(result => result.uiChecks).filter(row => !["PASS","NOT_APPLICABLE"].includes(row.outcome)),
      messages.join("\n")).toEqual([]);
    expect(signIns).toEqual({reader:1,editor:1});
    expect(Object.keys((await readJSON(mapPath)).loginForms)).toHaveLength(1);
    expect(messages.join("\n")).toContain("Form sign-in settings are unused for reader.");
    expect(messages.join("\n")).toContain("Login fields mapped; credentials still needed.");
    expect(messages.join("\n")).toContain("Signed-in identity verified for reader");
    for (const secret of Object.values(secrets)) expect(messages.join("\n")).not.toContain(secret);
    const mappingBeforeRun = await readFile(mapPath,"utf8");
    const {loginForms: _loginForms,...unmapped} = JSON.parse(mappingBeforeRun);
    await writeFile(mapPath,JSON.stringify(unmapped));
    const missingMapping = await cli(["doctor",directory,"--json","--non-interactive"]);
    expect(missingMapping.status).toBe(2);
    expect(missingMapping.stderr).toContain("Login form mapping: missing");
    expect(JSON.parse(missingMapping.stdout).diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({code:"login_mapping_missing"}),
    ]));
    expect(signIns).toEqual({reader:1,editor:1});
    await writeFile(mapPath,mappingBeforeRun);

    const recoveryFolder = join(directory,"Login recovery");
    const recoveryIntent = join(recoveryFolder,"checks.yaml"), recoveryMap = join(recoveryFolder,"checks-mappings.json");
    await mkdir(recoveryFolder);
    await writeFile(join(recoveryFolder,"credentials.env"),localSecrets);
    const mixedYaml = yaml.replace(check("reader-second","reader","visible-disabled"),check("reader-second","reader","visible-enabled"))
      .replace(check("reader-third","reader","visible-disabled"),check("reader-third","reader","visible-disabled")
        .replace("workspace: null","workspace: Archive team"));
    await writeFile(recoveryIntent,mixedYaml);
    const mixedIntent = await readIntent(recoveryIntent);
    const last = mixedIntent.checks.at(-1);
    const binding = unmapped.bindings[last.id];
    binding.key = bindingKey(mixedIntent,last);
    binding.scope = scopeKey(mixedIntent,last);
    binding.workspaceBinding = workspaceBindingKey(mixedIntent,last);
    binding.blocked = "workspace";
    binding.containers.push({id:"workspace-area",locator:{by:"markup",tag:"body"}});
    binding.elements = binding.elements.filter(element => element.id !== "control");
    binding.elements.push({id:"context",within:"workspace-area",locator:{by:"markup",tag:"span",attribute:{name:"id",value:"workspace"}}});
    const recoverySnapshot = JSON.stringify(unmapped);
    await writeFile(recoveryMap,recoverySnapshot);

    const beforeMissingRun = loginPageVisits;
    const blockedRun = await standalone(recoveryFolder,{ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH:join(directory,"never-launch")});
    expect(blockedRun.status,blockedRun.stdout+blockedRun.stderr).toBe(2);
    expect(blockedRun.stderr).toContain(`npm.cmd run ac -- onboard "${recoveryFolder}"`);
    expect(blockedRun.stderr).toContain("Authentication and dependent permission checks were not attempted");
    expect(blockedRun.stderr).toContain("3 mapped, 0 missing UI mappings, 1 saved as blocked by workspace mismatch");
    expect(blockedRun.stdout+blockedRun.stderr).not.toMatch(/Starting Chromium|Running checks|Signing in|Map the sign-in form now/);
    expect(loginPageVisits).toBe(beforeMissingRun);
    const blockedReport = await readJSON(blockedRun.json);
    expect(blockedReport.summary).toMatchObject({passed:0,failed:0,incomplete:4});
    expect(blockedReport.cases.every(row => row.checks.some(check => check.diagnostic?.code === "login_mapping_missing") &&
      row.checks.find(check => check.group === "permission").outcome === "NOT_RUN")).toBe(true);
    expect(await readFile(blockedRun.html,"utf8")).toContain(blockedReport.runId);

    const beforeIndependent = {...signIns};
    const stateFile = "editor-state.json";
    const token = randomUUID();
    sessions.set(token,{user:users.get(secrets.AC_EDITOR_USERNAME),visits:0});
    await writeFile(join(recoveryFolder,stateFile),JSON.stringify({origins:[],cookies:[{name:"session",value:token,
      domain:"127.0.0.1",path:"/",expires:-1,httpOnly:true,secure:false,sameSite:"Lax"}]}));
    await writeFile(recoveryIntent,mixedYaml.replace("  editor:\n","  editor:\n    sign_in: saved\n"));
    const savedIntent = await readIntent(recoveryIntent);
    await writeFile(recoveryMap,JSON.stringify({...unmapped,sessions:{[sessionKey(savedIntent,"editor")]:stateFile}}));
    const partlyRunnable = await standalone(recoveryFolder);
    expect(partlyRunnable.status,partlyRunnable.stdout+partlyRunnable.stderr).toBe(2);
    expect((await readJSON(partlyRunnable.json)).summary).toMatchObject({passed:1,incomplete:3});
    expect(signIns).toEqual(beforeIndependent);
    await writeFile(recoveryIntent,mixedYaml);
    await writeFile(recoveryMap,recoverySnapshot);

    const terminal = {NODE_OPTIONS:`--import=${pathToFileURL(resolve("tests/fixtures/form-cli-terminal.mjs")).href}`};
    const resumeFolder = join(directory,"Resume UI mapping");
    await mkdir(resumeFolder);
    await writeFile(join(resumeFolder,"checks.yaml"),yaml+check("reader-added","reader","visible-disabled"));
    await writeFile(join(resumeFolder,"checks-mappings.json"),mappingBeforeRun);
    const resumed = reportFiles(await cli(["run",resumeFolder],{...terminal,...secrets,ACCESSCHECK_FIXTURE_TRACE_SELECTION:"1"},false,[
      ["Finish project setup","setup"],
      ["Continue mapping","map"],
      ["Choose a number [run]","review"],
      ["Which saved UI mapping should be replaced?","1"],
      ["Use the highlighted name","use"],
      ["Can you see Create document","here"],
      ["Run now","run"],
    ]));
    expect(resumed.status,resumed.stdout+resumed.stderr).toBe(0);
    expect(resumed.stdout).not.toContain("Validate and continue");
    expect([...resumed.stderr.matchAll(/Fixture selection (\S+)/gu)].map(match => match[1]))
      .toEqual(["identity","ready","control"]);
    expect((await readJSON(resumed.json)).summary).toMatchObject({passed:5,failed:0,incomplete:0});
    expect(Object.keys((await readJSON(join(resumeFolder,"checks-mappings.json"))).bindings)).toHaveLength(5);
    expect(signIns).toEqual({reader:beforeIndependent.reader+1,editor:beforeIndependent.editor+1});
    await expect(readFile(join(resumeFolder,"credentials.env"))).rejects.toMatchObject({code:"ENOENT"});
    for (const secret of Object.values(secrets)) {
      expect(resumed.stdout+resumed.stderr).not.toContain(secret);
      expect(await readFile(resumed.json,"utf8")).not.toContain(secret);
      expect(await readFile(resumed.html,"utf8")).not.toContain(secret);
      expect(await readFile(join(resumeFolder,"checks-mappings.json"),"utf8")).not.toContain(secret);
    }
    Object.assign(signIns,beforeIndependent);
    await writeFile(recoveryIntent,mixedYaml.replace("page: /sign-in","page: /unavailable"));
    const menuLifecycle = await cli([],terminal,false,[
      ["Check project readiness","3"],
      ["Private project folder",recoveryFolder],
      ["Check project readiness","2"],
      ["Private project folder",recoveryFolder],
      ["Map the sign-in form now","map"],
      ["Retry opening the configured sign-in page","menu"],
      ["Check project readiness","3"],
      ["Private project folder",recoveryFolder],
      ["Check project readiness","4"],
    ]);
    expect(menuLifecycle.status,menuLifecycle.stdout+menuLifecycle.stderr).toBe(2);
    expect(menuLifecycle.stdout.match(/Readiness checks incomplete or blocked/g)).toHaveLength(2);
    expect(menuLifecycle.stdout).toContain("Failed stage: navigation");
    expect(menuLifecycle.stdout).toContain("Authentication: not attempted.");
    expect(menuLifecycle.stdout).toContain("Returning to the main menu.");
    expect(await readFile(recoveryMap,"utf8")).toBe(recoverySnapshot);
    const standaloneReadiness = await cli(["doctor",recoveryFolder],terminal);
    expect(standaloneReadiness.status).toBe(2);
    expect(standaloneReadiness.stdout).not.toContain("Check project readiness");
    await writeFile(recoveryIntent,mixedYaml);

    const key = await readFile(new URL("./fixtures/localhost-test-key.pem",import.meta.url));
    const cert = await readFile(new URL("./fixtures/localhost-test-cert.pem",import.meta.url));
    const opened = [];
    let posts = 0;
    const tls = createHttpsServer({key,cert},(req,res) => {
      if (req.method === "POST") { posts++; res.writeHead(500).end(); return; }
      if (req.url === "/never.js" || req.url === "/hold") return;
      const url = new URL(req.url,"https://127.0.0.1");
      if (!["/delayed-login","/recheck-login"].includes(url.pathname)) { res.writeHead(404).end(); return; }
      opened.push(req.url);
      if (opened.length === 1) return; // Hold the response before commit to leave about:blank.
      const wait = url.pathname === "/recheck-login" ? 5100 : 150;
      res.writeHead(200,{"content-type":"text/html; charset=utf-8"});
      res.end(`<!doctype html><h1>Reading Room sign-in</h1><main></main><script>
        fetch("/hold");
        setTimeout(() => document.querySelector("main").innerHTML =
          '<form method="post"><label>Email <input id="login-user" name="username"></label>' +
          '<label>Password <input id="login-password" name="password" type="password"></label>' +
          '<button id="login-submit" type="submit">Sign in</button></form>', ${wait});
        </script><script defer src="/never.js"></script>`);
    });
    await new Promise(resolve => tls.listen(0,"127.0.0.1",resolve));
    try {
      const url = "https://127.0.0.1:"+tls.address().port;
      const slow = "/delayed-login?marker=fictional-private-marker";
      const httpsYaml = mixedYaml.replace(origin,url).replace("page: /sign-in","page: "+slow);
      const trustedYaml = httpsYaml.replace("sign_in: form","sign_in: form\n  ignore_https_errors: true");
      await writeFile(recoveryIntent,httpsYaml);
      // This fixture exercises login-only recovery on an already mapped project.
      const httpsIntent = await readIntent(recoveryIntent);
      const httpsMappings = {...unmapped,bindings:Object.fromEntries(httpsIntent.checks.map(check => [check.id,{
        ...unmapped.bindings[check.id],key:bindingKey(httpsIntent,check),scope:scopeKey(httpsIntent,check),
        identityScope:sessionKey(httpsIntent,check.account),workspaceBinding:workspaceBindingKey(httpsIntent,check),
      }]))};
      const httpsSnapshot = JSON.stringify(httpsMappings);
      await writeFile(recoveryMap,httpsSnapshot);
      const retried = await cli(["run",recoveryFolder],{...terminal,ACCESSCHECK_FIXTURE_TRACE_SETUP:"1"},false,[
        ["Map the sign-in form now","map"],
        ["reload and retry","reload",() => writeFileSync(recoveryIntent,trustedYaml)],
        ["Recheck the application tab","retry"],
        ["Sign in with the mapped form","finish"],
      ]);
      expect(retried.status,retried.stdout+retried.stderr).toBe(0);
      expect(retried.stdout).toContain("[certificate_error]");
      expect(retried.stdout).toContain("[navigation_timeout]");
      expect(retried.stdout).toContain("Final observed URL: about:blank");
      expect(retried.stdout).toContain("Failed stage: navigation");
      expect(retried.stdout).toContain("Timeout: 4500 ms");
      expect(retried.stdout).toContain(`Opening the configured sign-in page: ${url}/delayed-login?[redacted]`);
      expect(retried.stdout).not.toContain("fictional-private-marker");
      expect(retried.stderr.match(/Fixture context opened/g)).toHaveLength(2);
      expect(opened).toEqual([slow,slow]);
      expect(posts).toBe(0);
      expect((await readJSON(recoveryMap)).bindings).toEqual(httpsMappings.bindings);
      expect(Object.keys((await readJSON(recoveryMap)).loginForms)).toHaveLength(1);

      await writeFile(recoveryMap,httpsSnapshot);
      await writeFile(recoveryIntent,trustedYaml.replace(slow,"/recheck-login"));
      const rechecked = await cli(["run",recoveryFolder],terminal,false,[
        ["Map the sign-in form now","map"],
        ["Recheck the application tab","recheck"],
        ["Sign in with the mapped form","finish"],
      ]);
      expect(rechecked.status,rechecked.stdout+rechecked.stderr).toBe(0);
      expect(rechecked.stdout).toContain("[login_readiness_timeout]");
      expect(rechecked.stdout).toContain(`Final observed URL: ${url}/recheck-login`);
      expect(rechecked.stdout).toContain("Failed stage: login-page readiness");
      expect(opened).toEqual([slow,slow,"/recheck-login"]);
      expect(posts).toBe(0);
      expect(Object.keys((await readJSON(recoveryMap)).loginForms)).toHaveLength(1);
    } finally {
      tls.closeAllConnections();
      await new Promise(resolve => tls.close(resolve));
      await writeFile(recoveryMap,recoverySnapshot);
      await writeFile(recoveryIntent,mixedYaml);
    }

    const returned = await cli(["run",recoveryFolder],terminal,false,[
      ["Map the sign-in form now","menu"],
      ["Check project readiness","exit"],
    ]);
    expect(returned.status,returned.stdout+returned.stderr).toBe(0);
    expect(returned.stdout).toContain("Check project readiness");
    expect(returned.stdout).not.toContain("Opening Chromium");

    const cancelled = await cli(["run",recoveryFolder],{...terminal,ACCESSCHECK_FIXTURE_CANCEL_PICK:"login-password"},false,[
      ["Map the sign-in form now","map"],
    ]);
    expect(cancelled.status,cancelled.stdout+cancelled.stderr).toBe(0);
    expect(cancelled.stdout).toContain("Login mapping stopped");
    expect(await readFile(recoveryMap,"utf8")).toBe(recoverySnapshot);
    expect(await readFile(recoveryIntent,"utf8")).toBe(mixedYaml);
    expect(signIns).toEqual(beforeIndependent);

    unsupported = true;
    const unsupportedForm = await cli(["run",recoveryFolder],terminal,false,[
      ["Map the sign-in form now","map"],
      ["Sign in with the mapped form","submit"],
      ["Review the sign-in page and mapping","finish"],
    ]);
    expect(unsupportedForm.status,unsupportedForm.stdout+unsupportedForm.stderr).toBe(0);
    expect(unsupportedForm.stdout).toContain("configured application origin and tab");
    expect(unsupportedForm.stdout).not.toContain("Retry login setup");
    expect((await readJSON(recoveryMap)).bindings).toEqual(unmapped.bindings);
    expect(signIns).toEqual(beforeIndependent);
    unsupported = false;
    await writeFile(recoveryMap,recoverySnapshot);

    extraSubmit = true;
    javascript = true;
    const recovered = reportFiles(await cli([],{...terminal,ACCESSCHECK_FIXTURE_WRONG_SUBMIT:"1"},true,[
      ["Check project readiness","2"],
      ["Private project folder",`"${recoveryFolder}"`],
      ["Map the sign-in form now","map"],
      ["Try selecting again","retry"],
      ["Sign in with the mapped form","submit"],
      ["The requested run is ready to start","run"],
      ["Check project readiness","4"],
    ]));
    extraSubmit = false;
    expect(recovered.status,recovered.stdout+recovered.stderr).toBe(1);
    expect(recovered.stdout).toContain("Your existing permission-check mappings are preserved.");
    expect(recovered.stdout).toContain("Could not uniquely map the login submit");
    expect([...recovered.stderr.matchAll(/Fixture selection (login-\S+)/gu)].map(match => match[1]))
      .toEqual(["login-username","login-password","login-submit","login-submit"]);
    expect(recovered.stdout).not.toContain("Validate and continue");
    const recoveredReport = await readJSON(recovered.json);
    expect(recoveredReport.summary).toMatchObject({passed:2,failed:1,incomplete:1});
    expect(recoveredReport.cases.at(-1).checks.find(check => check.layer === "context")).toMatchObject({observed:"Field notes",outcome:"INCONCLUSIVE"});
    expect(recoveredReport.cases.at(-1).checks.find(check => check.group === "permission").outcome).toBe("NOT_RUN");
    const recoveredMappings = await readJSON(recoveryMap);
    expect(recoveredMappings.bindings).toEqual(unmapped.bindings);
    expect(Object.keys(recoveredMappings.loginForms)).toHaveLength(1);
    expect(signIns).toEqual({reader:2,editor:2});
    const repeated = await standalone(recoveryFolder);
    expect(repeated.status,repeated.stdout+repeated.stderr).toBe(1);
    expect((await readJSON(repeated.json)).summary).toMatchObject({passed:2,failed:1,incomplete:1});
    expect(repeated.stdout).not.toContain("Map the sign-in form now");
    expect(signIns).toEqual({reader:3,editor:3});
    javascript = false;
    Object.assign(signIns,beforeIndependent);

    await unlink(credentialsPath);
    const successful = await standalone(directory,secrets,true);
    await expect(readFile(credentialsPath)).rejects.toMatchObject({code:"ENOENT"});
    await writeFile(credentialsPath,localSecrets);
    expect(successful.status,successful.stdout+successful.stderr).toBe(0);
    expect(successful.stderr).toContain("Preparing AccessCheck. Building");
    expect(successful.stderr).toContain("Starting Chromium in the background");
    expect(successful.stderr).toContain("Identity verified for reader");
    expect(dirname(successful.json)).toBe(reports);
    expect(dirname(successful.html)).toBe(reports);
    expect(await readFile(mapPath,"utf8")).toBe(mappingBeforeRun);
    expect(signIns).toEqual({reader:2,editor:2});
    const doctor = await cli(["doctor",`'${directory}'`,"--json","--non-interactive"]);
    expect(doctor.status,doctor.stdout+doctor.stderr).toBe(0);
    expect(JSON.parse(doctor.stdout)).toBeTruthy();
    expect(signIns).toEqual({reader:3,editor:3});

    const failure = async (code,overrides) => {
      const result = await standalone(`"${directory}"`,overrides);
      expect(result.status,result.stdout+result.stderr).toBe(2);
      expect(result.json).not.toBe(successful.json);
      expect(result.html).not.toBe(successful.html);
      const evidence = await readFile(result.json,"utf8");
      const report = JSON.parse(evidence);
      expect(report.cases).toHaveLength(4);
      const blocked = report.cases.filter(row => row.checks.some(check => check.diagnostic?.code === code));
      expect(blocked.length).toBeGreaterThan(0);
      for (const row of blocked)
        expect(row.checks.find(check => check.group === "permission").outcome).toBe("NOT_RUN");
      for (const secret of [...Object.values(secrets), "incorrect-fixture-password"])
        expect(result.stdout+result.stderr+evidence+await readFile(result.html,"utf8")).not.toContain(secret);
      return evidence;
    };
    expect(await failure("login_secret_missing",{AC_READER_PASSWORD:""})).toContain("AC_READER_PASSWORD");
    expect(signIns).toEqual({reader:3,editor:4});
    await failure("form_login_failed",{AC_READER_PASSWORD:"incorrect-fixture-password"});
    expect(signIns).toEqual({reader:4,editor:5});
    // A structural identity binding can show the actual wrong name. The picker
    // normally uses exact expected text, which instead reports it as absent.
    const mapped = await readJSON(mapPath);
    for (const binding of Object.values(mapped.bindings))
      binding.elements.find(element => element.id === "identity").locator =
        {by:"markup",tag:"span",attribute:{name:"id",value:"signed-in"}};
    await writeFile(mapPath,JSON.stringify(mapped));
    const wrongIdentity = await failure("form_identity_mismatch",{
      AC_READER_USERNAME:secrets.AC_EDITOR_USERNAME,AC_READER_PASSWORD:secrets.AC_EDITOR_PASSWORD,
    });
    expect(wrongIdentity).toContain('"observed": "Morgan Vale"');
    expect(signIns).toEqual({reader:4,editor:7});
    duplicate = true;
    await failure("login_mapping_invalid");
    expect(signIns).toEqual({reader:4,editor:7});
    duplicate = false;
    expireReader = true;
    const expiry = await failure("session_rejected");
    expect(expiry).toMatch(/"restarted": true/);
    expect(expired).toBe(2);
    expect(signIns).toEqual({reader:6,editor:8});
    await writeFile(intentPath,yaml.replace("sign_in: form","sign_in: manual"));
    const manual = await standalone(directory,{},true);
    expect(manual.status).toBe(2);
    expect(manual.stderr+manual.stdout).toContain("manual sign-in");
    expect(manual.stderr).toContain("Form sign-in settings are unused for reader.");
    expect(manual.stderr).not.toContain("Starting Chromium");
    expect(signIns).toEqual({reader:6,editor:8});
    const folders = (await readdir(reports)).filter(name => name.endsWith(".json"));
    expect(folders).toHaveLength(7);
    const explicit = await cli(["run",intentPath,successful.json,"--html",successful.html,"--non-interactive"]);
    expect(explicit.status).toBe(2);
    expect(explicit.stdout).not.toContain("saved to");
    expect(await readJSON(successful.json)).toMatchObject({complete:true});
    expect(actions).toBe(0);
  } finally {
    for (const [key,value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise(resolve => server.close(resolve));
    if (/^AccessCheck form [a-zA-Z0-9]+$/u.test(relative(resolve(tmpdir()),resolve(directory))))
      await rm(directory,{force:true,recursive:true});
  }
});
