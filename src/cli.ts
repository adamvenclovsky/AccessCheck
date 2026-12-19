import { caseBinding, intentName, intentProject, intentProfile, intentSummary, isIntentFile, mappingName, mappingReady, readIntent, readMappings } from "./intent.js";
import type { LiveSessions } from "./live-sessions.js";
import { readFile, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { caseOutcome, evaluate, observation, summarizeCases, summarizeChecks, type Observation } from "./evaluation.js";
import { basename, dirname, join, resolve } from "node:path";
import { renderHTML } from "./html.js";
import { executePlan } from "./runner.js";
import { parseProject, planExecution } from "./project-modes.js";
import { evaluateApiCase } from "./api/evaluate.js";
import { redactApiCredential } from "./api/inspect.js";
import { apiAccounts, apiDefinitionHash } from "./api/plan.js";
import { mutationChecks } from "./api/mutation.js";
import { existenceChecks } from "./api/existence.js";
import { lifecycleSteps } from "./api/mutation-schema.js";
import { unsetTokens } from "./api/runner.js";
import { apiName, isApiFile, parseApiYaml, selectApiScenarios } from "./api/yaml.js";
import { diagnosticURL, observationResults, Unavailable } from "./ui-observation.js";
import { save, saveText } from "./reporting.js";
import { doctor, inspectApiProject, inspectProject, readinessOutput, type Diagnostic } from "./doctor.js";
import { onboard, recoverIntentLogin } from "./onboard.js";
import { missingLoginMapping, unavailableLoginCredentials } from "./form-login.js";
import { Back, Cancelled, Prompts, terminalIO, type TerminalSession } from "./onboard-input.js";
import { credentialValue, withProjectCredentials } from "./credentials.js";
import { projectInput, projectOverview, reportPaths, unquotePath } from "./project-workflow.js";
import { compareCommand, compareUsage } from "./compare-command.js";
import { onboardProject, prepareProjectCredentials } from "./project-onboard.js";
import { componentFiles, fileExists, folderComponents, manifestName, runProject, type Component } from "./unified-project.js";

async function cancellable<T>(action:(signal:AbortSignal)=>Promise<T>) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  const ipc = (message:unknown) => { if (message === "cancel") stop(); };
  if (process.send) process.on("message",ipc);
  process.on("SIGINT",stop);
  process.on("SIGTERM",stop);
  try { return await action(abort.signal); }
  finally {
    process.removeListener("message",ipc);
    process.removeListener("SIGINT",stop);
    process.removeListener("SIGTERM",stop);
  }
}

const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);
class ReturnToMenu extends Error {}

async function withTerminal<T>(existing:TerminalSession|undefined,action:(terminal:TerminalSession)=>Promise<T>) {
  if (existing) return action(existing);
  return cancellable(async signal => {
    const terminal = terminalIO(signal);
    try { return await action(terminal); }
    finally { terminal.close(); }
  });
}

async function menu(terminal:TerminalSession) {
  const prompts = new Prompts(terminal.io,terminal.signal);
  try {
    const action = await prompts.choose("menu","AccessCheck",["onboard","run","doctor","exit"],undefined,false,{
      onboard:"Set up or update a project — edit checks and map application controls",
      run:"Run checks — compare the observed permissions and save reports",
      doctor:"Check project readiness — find setup or sign-in blockers",
      exit:"Exit",
    });
    if (action !== "exit") return [action,await prompts.ask("directory","Private project folder")];
  } catch (error) {
    if (!(error instanceof Cancelled || error instanceof Back || terminal.signal.aborted)) throw error;
  }
}

async function main(args:string[], onboardingSignal?:AbortSignal,live?:LiveSessions,menuTerminal?:TerminalSession):Promise<number> {
  if (args[0] === "onboard") {
    const rules = args.includes("--rules");
    const paths = args.slice(1).filter(arg => arg !== "--rules");
    if (paths.length > 1 || paths[0]?.startsWith("--")) throw Error("Usage: npm.cmd run ac -- onboard [FOLDER] [--rules]");
    if (!interactive()) throw Error("Setup needs an interactive terminal. Run npm.cmd run ac directly in PowerShell or a terminal.");
    return withTerminal(menuTerminal,terminal => {
      const setup = (folder?: string) => onboard(terminal.io,terminal.signal,(path,json,html,sessions) =>
        main(rules ? ["run",path,json,"--html",html] : ["run",dirname(path)],
          terminal.signal,sessions,terminal),undefined,!rules,!rules,folder);
      if (rules) return setup(paths[0]);
      return onboardProject(new Prompts(terminal.io,terminal.signal),paths[0],{
        setupUI: setup,
        command: args => main(args,terminal.signal,undefined,terminal),
        trial: (folder,ids) => {
          const output = reportPaths(folder);
          return main(["run",join(folder,apiName),output.json,"--html",output.html,
            ...ids.flatMap(id => ["--api-scenario",id])],terminal.signal,undefined,terminal);
        },
      });
    });
  }
  const [command,input] = args;
  const options = args.slice(2);
  const scenarios: string[] = [];
  if (command === "run" || command === "plan") {
    for (let i = 0; i < options.length;) {
      if (options[i] !== "--api-scenario") { i++; continue; }
      const id = options[i+1];
      if (!id || id.startsWith("--")) throw Error("Supply a scenario ID after --api-scenario.");
      scenarios.push(id);
      options.splice(i,2);
    }
    args = [command,input!,...options];
  }
  if (input && ["validate","plan","doctor","run","credentials"].includes(command ?? "")) {
    const folder = resolve(unquotePath(input));
    const info = await stat(folder).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    const hasManifest = info?.isDirectory() && await fileExists(join(folder,manifestName));
    const legacyCommand = !hasManifest && (command === "doctor" ||
      command === "run" && options.some(arg => !arg.startsWith("--")));
    if (info?.isDirectory() && !legacyCommand) {
      const action = async (signal: AbortSignal) => {
        try { return await projectCommand(command!,folder,options,scenarios,signal,menuTerminal,live); }
        catch (error) {
          if (command === "doctor" && options.includes("--json"))
            return readinessOutput([{level:"blocker",code:"invalid_configuration",
              message:error instanceof Error ? error.message : "Could not load the project."}],true,"project-readiness");
          throw error;
        }
      };
      return onboardingSignal || menuTerminal ? action(onboardingSignal ?? menuTerminal!.signal) : cancellable(action);
    }
  }
  if (input && (command === "run" || command === "doctor")) {
    try {
      const {path,folder,directory} = await projectInput(input);
      const defaultReports = command === "run" && directory && options.every(arg => arg === "--non-interactive");
      const output = defaultReports ? reportPaths(folder) : undefined;
      const runArgs = [command,path,...(output ? [output.json,"--html",output.html] : []),...options];
      const action = () => execute(runArgs,onboardingSignal,live,defaultReports,menuTerminal,scenarios);
      return await (live ? action() : withProjectCredentials(folder,action));
    } catch (error) {
      if (command === "doctor" && options.includes("--json"))
        return readinessOutput([{level:"blocker",code:"invalid_configuration",
          message:error instanceof Error ? error.message : "Could not load the project."}],true,
          isApiFile(input) ? "api-readiness" : "ui-readiness");
      throw error;
    }
  }
  return execute(args,onboardingSignal,live,false,menuTerminal,scenarios);
}

async function projectCommand(command: string, folder: string, options: string[], scenarios: string[],
  signal: AbortSignal, terminal?: TerminalSession, live?: LiveSessions) {
  const allowed = command === "doctor" ? ["--json","--non-interactive"] : command === "run" ? ["--non-interactive"] : [];
  if (options.some(option => !allowed.includes(option))) throw Error(`Invalid options for ${command} FOLDER. Use --help.`);
  const components = await folderComponents(folder);
  if (scenarios.length && !components.includes("api")) throw Error("This project has no enabled API component.");
  if (command === "credentials") return prepareProjectCredentials(folder,components,console.log);
  if (command === "run") {
    const stop = new AbortController();
    const runSignal = AbortSignal.any([signal,stop.signal]);
    const legacy = !(await fileExists(join(folder,manifestName)));
    let returnToMenu = false;
    const status = await runProject(folder,components,runSignal,async (component,input,json,html) => {
      try {
        return await withProjectCredentials(folder,() =>
          execute(["run",input,json,"--html",html,...options],runSignal,component === "ui" ? live : undefined,
            true,terminal,component === "api" ? scenarios : [],setupExit => stop.abort(setupExit && legacy ? "legacy-setup-exit" : undefined)));
      } catch (error) {
        if (!(error instanceof ReturnToMenu)) throw error;
        returnToMenu = true;
        stop.abort();
        return 2;
      }
    },showError,legacy);
    if (returnToMenu) throw new ReturnToMenu();
    return status;
  }
  if (command === "doctor") {
    const results: { component: Component; ready: boolean; diagnostics: Diagnostic[] }[] = [];
    for (const component of components) {
      let diagnostics: Diagnostic[];
      const path = join(folder,componentFiles[component]);
      try {
        signal.throwIfAborted();
        if (!(await fileExists(path))) throw Error(`Missing ${componentFiles[component]}. Restore it or run onboarding.`);
        diagnostics = await withProjectCredentials(folder,async () => {
          if (component === "api") return inspectApiProject(parseApiYaml(await readFile(path,"utf8")),signal);
          const intent = await readIntent(path);
          const {mappings} = await readMappings(path);
          projectOverview(path,intent,mappings,console.error,"Readiness checks only. Run checks to save permission reports.");
          return inspectProject(intentProject(intent,mappings),path,signal,undefined,
            options.includes("--non-interactive"),console.error,terminal);
        });
      } catch (error) {
        if (error instanceof Cancelled || error instanceof Back) throw error;
        diagnostics = [{ level:"blocker",code:signal.aborted ? "interrupted" : "invalid_configuration",
          message:signal.aborted ? "Readiness interrupted." : error instanceof Error ? error.message : "Could not check readiness." }];
      }
      results.push({component,ready:!diagnostics.some(d => d.level === "blocker"),diagnostics});
    }
    const ready = !signal.aborted && results.every(result => result.ready);
    if (options.includes("--json"))
      console.log(JSON.stringify({schemaVersion:1,kind:"project-readiness",ready,components:results},null,2));
    else for (const result of results) {
      console.log(result.component.toUpperCase()+" readiness. Permission results require a run.");
      readinessOutput(result.diagnostics,false);
    }
    return ready ? 0 : 2;
  }
  let blocked = false;
  for (const component of components) {
    if (signal.aborted) return 2;
    console.error(`${component.toUpperCase()} ${command} (${componentFiles[component]})`);
    try {
      const code = await execute([command,join(folder,componentFiles[component])],signal,undefined,false,terminal,
        component === "api" ? scenarios : []);
      blocked ||= code !== 0;
    } catch (error) {
      showError(error);
      blocked = true;
    }
  }
  return blocked ? 2 : 0;
}

async function execute(args:string[], onboardingSignal?:AbortSignal,live?:LiveSessions,createReports = false,
  menuTerminal?:TerminalSession,apiScenarios: readonly string[] = [],cancelRun?:(setupExit?: boolean)=>void):Promise<number> {
  const originalArgs = [...args];
  const nonInteractive = ["run","doctor"].includes(args[0] ?? "") && args.slice(1).includes("--non-interactive");
  if (nonInteractive) args = args.filter(arg => arg !== "--non-interactive");
  if (args[0] === "doctor") {
    const [,path,option] = args;
    if (!path || args.length > 3 || (option !== undefined && option !== "--json"))
      throw Error("Usage: node dist/cli.js doctor PROJECT [--json] [--non-interactive]");
    if (isApiFile(path)) {
      const action = async (signal: AbortSignal) =>
        readinessOutput(await inspectApiProject(parseApiYaml(await readFile(path,"utf8")),signal), option === "--json","api-readiness");
      return onboardingSignal || menuTerminal ? action(onboardingSignal ?? menuTerminal!.signal) : cancellable(action);
    }
    if (menuTerminal) return doctor(path,option === "--json",menuTerminal.signal,nonInteractive,menuTerminal);
    return cancellable(signal => doctor(path,option === "--json",signal,nonInteractive));
  }
  if (args[0] === "compare") return compareCommand(args.slice(1));
  if (args.at(-1) === "--html") throw Error("Missing HTML report path");
  let html: string | undefined;
  if (args.at(-2) === "--html" && ["run","replay"].includes(args[0] ?? "")) {
    html = args.pop();
    args.pop();
    if (!html) throw Error("Missing HTML report path");
  }
  const [command, input, arg, extra, ...rest] = args;
  const path = input && unquotePath(input);
  if (!command || command === "--help") {
    console.log(
      "npm.cmd run ac                          Open the interactive menu\nnpm.cmd run ac -- onboard [FOLDER]       Set up or update a project\n\nCommands with node dist/cli.js\n  validate FOLDER | plan FOLDER\n  credentials FOLDER\n  doctor FOLDER [--json] [--non-interactive]\n  run FOLDER [--non-interactive] [--api-scenario ID]\n\nDirect configuration commands\n  validate PROJECT | plan PROJECT\n  run PROJECT REPORT [--html FILE] [--non-interactive] [--api-scenario ID]\n  replay PROJECT EVIDENCE REPORT [--html FILE]\n" + compareUsage,
    );
    return 0;
  }
  if (
    !path ||
    !["validate", "plan", "run", "replay"].includes(command) ||
    rest.length ||
    (command === "replay"
      ? !arg || !extra
      : command === "run"
        ? !arg || extra
        : arg)
  )
    throw Error("Invalid arguments. Use --help.");
  const apiYaml = isApiFile(path);
  const yaml = !apiYaml && isIntentFile(path);
  if (apiScenarios.length && yaml) throw Error("--api-scenario requires an API configuration.");
  if (yaml && (command === "validate" || command === "plan")) {
    const intent = await readIntent(path);
    if (command === "validate") {
      console.log(`Valid YAML intent. ${intentSummary(intent)} Use plan to check mapping progress.`);
      return 0;
    }
    const {mappings} = await readMappings(path);
    const needsLoginMapping = (account:string) => {
      const {form} = intentProfile(intent,mappings,account);
      return form && !form.bindings;
    };
    console.log(JSON.stringify(intent.checks.map(check => ({
      id:check.id,check:check.checkId,target:check.targetId,description:check.description,account:check.account,expect:check.expect,
      workspace:check.workspace,control:check.control,page:diagnosticURL(new URL(check.page,intent.application.url).href),
      mapping:caseBinding(intent,mappings,check)?.blocked ? "workspace blocked during mapping" :
        mappingReady(intent,mappings,check) ? "mapped" : "needs mapping",
      signIn:needsLoginMapping(check.account) ? "needs login form mapping" : undefined,
    })),null,2));
    return intent.checks.some(c => caseBinding(intent,mappings,c)?.blocked || !mappingReady(intent,mappings,c) || needsLoginMapping(c.account)) ? 2 : 0;
  }
  const reportArguments = command === "run" ? [arg,html] : command === "replay" ? [extra,html] : [];
  if (reportArguments.some(output => output && [resolve(path), ...[mappingName,intentName,apiName,manifestName,"credentials.env"]
      .map(name => resolve(dirname(path),name))]
      .some(input => input.toLowerCase() === resolve(output).toLowerCase())))
    throw Error("Choose report paths separate from YAML intent, UI mappings and credentials.");
  if (command === "run") console.error("Loading project. Checking configuration and credential availability...");
  const raw = await readFile(path, "utf8");
  const parsed = yaml || apiYaml ? undefined : JSON.parse(raw);
  const intent = yaml ? await readIntent(path) : undefined;
  const mappings = intent ? (await readMappings(path)).mappings : undefined;
  if (intent && mappings)
    projectOverview(path,intent,mappings,console.error,
      createReports || onboardingSignal ? "JSON and HTML in the project's results folder." :
        [arg,html].filter(Boolean).map(file => basename(file!)).join(" and "));
  const project = apiYaml ? parseApiYaml(raw) : intent && mappings ? intentProject(intent,mappings) : parseProject(parsed);
  if (apiScenarios.length && project.schemaVersion !== 4) throw Error("--api-scenario requires an API configuration.");
  const config = project.schemaVersion === 4 ? selectApiScenarios(project,apiScenarios) : project;
  const {execution,adapterVersion} = planExecution(config,path);
  if (command === "replay" && execution.mode !== "execute")
    throw Error("Version "+config.schemaVersion+" supports validate, plan and run");
  const planned = execution.cases;
  const output = command === "run" ? arg! : extra!;
  if (html && resolve(output).toLowerCase() === resolve(html).toLowerCase())
    throw Error("Choose separate JSON and HTML report paths");
  if (command !== "replay" && execution.mode === "execute") {
    const adapter = execution.adapter;
    for (const c of execution.cases) {
      const dependencies = new Set(c.rule.required);
      if (dependencies.has("state")) {
        dependencies.add("ui");
        dependencies.add("api");
      }
      for (const layer of dependencies) {
        if (
          !c.missing.includes(layer) &&
          (!adapter.operations.get(c.rule.operation)?.includes(layer) ||
            !adapter.supports(c.rule.subject, c.rule.operation, layer))
        )
          c.missing.push(layer);
      }
    }
  }
  const unsetApiTokens = execution.mode === "api" && (command === "run" || !apiYaml && command !== "replay")
    ? await withProjectCredentials(dirname(path),async () => unsetTokens(apiAccounts(execution.project,execution.cases))) : [];
  for (const {tokenEnv,accounts} of unsetApiTokens)
    console.error(`Token variable ${tokenEnv} for ${accounts.join(", ")} is not set in the environment or credentials.env. Checks for ${accounts.length === 1 ? "this account" : "these accounts"} will be incomplete.`);
  if (command === "validate" || command === "plan") {
    if (apiYaml && command === "validate" && execution.mode === "api") {
      console.log(`Valid API YAML. ${planned.length} selected scenarios. Use doctor for live identity readiness.`);
      return 0;
    }
    const plan = execution.mode === "api" ? execution.cases.map(({mutation,...c}) => ({
      ...c,mode:"api", ...(mutation && {mutation:{kind:mutation.kind,
        steps:lifecycleSteps(mutation).map(({phase,step}) => ({phase,account:step.account,method:step.method,path:step.path}))}}),
    })) : planned.map(c => ({...c,mode:execution.mode}));
    console.log(JSON.stringify(plan, null, 2));
    return planned.some((c) => c.missing.length) || (command === "plan" && !apiYaml && unsetApiTokens.length) ? 2 : 0;
  }
  if (command === "run" && execution.mode === "observe") {
    const accounts = new Set(execution.cases.flatMap(plan => [plan.rule.subject,...plan.steps.map(step => step.profile)]));
    const profiles = execution.project.profiles.filter(profile => accounts.has(profile.id));
    const missing = profiles.flatMap(profile => unavailableLoginCredentials(profile) ?? []);
    const unfinished = intent && mappings && intent.checks.some(check =>
      !caseBinding(intent,mappings,check)?.blocked && !mappingReady(intent,mappings,check));
    const interactiveSetup = !nonInteractive && interactive() && (!onboardingSignal || Boolean(cancelRun && !live));
    if (intent && basename(path) === intentName && interactiveSetup && (missing.length || unfinished)) {
      return withTerminal(menuTerminal,async terminal => {
        const prompts = new Prompts(terminal.io,terminal.signal,true);
        let next;
        try {
          next = await prompts.choose("run.setup","Complete the missing credentials or UI mappings before running these checks.",
            ["setup","menu","finish"],"setup",true,{
              setup:"Finish project setup",menu:"Return to the main menu",finish:"Save progress and exit",
            });
        } catch (error) {
          if (error instanceof Cancelled || error instanceof Back || terminal.signal.aborted) {
            cancelRun?.(!terminal.signal.aborted);
            return 0;
          }
          throw error;
        }
        if (next === "menu") throw new ReturnToMenu();
        if (next === "finish") { cancelRun?.(true); return 0; }
        let resumed = false;
        const status = await onboard(terminal.io,terminal.signal,(_path,_json,_html,sessions) => {
          resumed = true;
          return execute(originalArgs,terminal.signal,sessions,createReports,terminal,[],cancelRun);
        },undefined,true,true,dirname(path),intent);
        if (!resumed) cancelRun?.(status === 0);
        return status;
      });
    }
    if (missing.length) {
      for (const error of missing) console.error(error.message);
      console.error(`Prepare the credentials with npm.cmd run ac -- onboard "${dirname(resolve(path))}"`);
    }
    const blocked = profiles.filter(profile => missingLoginMapping(profile) && !unavailableLoginCredentials(profile));
    if (blocked.length) {
      if (intent && interactiveSetup) {
        let resumed = false;
        const answer = await withTerminal(menuTerminal,terminal =>
          recoverIntentLogin(new Prompts(terminal.io,terminal.signal,true),path,intent,
            sessions => {
              resumed = true;
              return execute(originalArgs,terminal.signal,sessions,createReports,terminal,[],cancelRun);
            }));
        if (answer === "menu") throw new ReturnToMenu();
        if (!resumed) cancelRun?.(answer === 0);
        return answer;
      }
      console.error("Setup blocked for "+blocked.map(profile => profile.id).join(", ")+
        ". Login form mapping is missing. Authentication and dependent permission checks were not attempted.");
      console.error(`Map the sign-in form with npm.cmd run ac -- onboard "${dirname(resolve(path))}"`);
    }
  }
  const runId = randomUUID();
  if (execution.mode === "api" && execution.cases.some(c => c.mutation))
    console.error("Selected API mutation scenarios create, update and delete temporary test documents.");
  const started = Date.now();
  const evidence = new Map<string, Observation>();
  const printed = new Set<string>();
  let activeUI:Observation|undefined;
  const printCase = (caseId:string,index:number,subject:string,operation:string,
    presentation:{target:string;control:string}|undefined,result:{complete:boolean;failed:boolean}) => {
    const title = [subject,presentation?.target,presentation?.control ?? operation].filter(Boolean).join(" \u00b7 ");
    console.log(`[${index+1}/${planned.length}] ${title} \u2014 ${caseOutcome(result)}${result.failed && !result.complete ? " (incomplete coverage)" : ""}`);
    printed.add(caseId);
  };
  const record = (obs:Observation) => {
    if (execution.mode === "observe" && activeUI?.uiChecks && activeUI.caseId !== obs.caseId) {
      const index = execution.cases.findIndex(c => c.caseId === activeUI!.caseId);
      const c = execution.cases[index]!;
      printCase(c.caseId,index,c.rule.subject,c.rule.operation,c.presentation,summarizeChecks(activeUI.uiChecks));
    }
    activeUI = obs;
    evidence.set(obs.caseId,obs);
  };
  let error: string | undefined;
  const abort = new AbortController();
  const parentSignal = onboardingSignal ?? menuTerminal?.signal;
  const signal = parentSignal ? AbortSignal.any([parentSignal,abort.signal]) : abort.signal;
  const stop = () => abort.abort();
  const ipcStop = (message: unknown) => { if (message === "cancel") stop(); };
  if (process.send) process.on("message", ipcStop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    if (command === "run") {
      if (execution.mode !== "observe") console.error("Running checks...");
      await executePlan(
        execution,
        runId,
        record,
        signal,live,nonInteractive,console.error,menuTerminal,cancelRun,
      );
    } else {
      const file = z
        .strictObject({
          schemaVersion: z.literal(1),
          observations: z.array(observation),
        })
        .parse(JSON.parse(await readFile(arg!, "utf8")));
      for (const obs of file.observations) {
        if (
          evidence.has(obs.caseId) ||
          !planned.some((c) => c.caseId === obs.caseId)
        )
          throw Error("Invalid evidence case ID");
        evidence.set(obs.caseId, obs);
      }
    }
  } catch (failure) {
    error = failure instanceof Unavailable && failure.code === "manual_login_required" ? failure.message : "Execution or evidence loading failed";
    if (failure instanceof Unavailable && failure.code === "manual_login_required") console.error(error);
    if (command === "replay") evidence.clear();
  } finally {
    process.removeListener("message", ipcStop);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
  if (signal.aborted) error = "Run interrupted";
  const cases = planned.map(({ caseId, rule, missing, expectedSubject }) => {
    const obs = evidence.get(caseId);
    if (execution.mode === "observe") {
      const selected = execution.cases.find(c => c.caseId === caseId)!;
      const checks = obs?.uiChecks ?? observationResults(selected);
      return {...selected, observation:obs, checks,...summarizeChecks(checks)};
    }
    if (execution.mode === "api") {
      const selected = execution.cases.find(c => c.caseId === caseId)!;
      const reportSubject = redactApiCredential(selected.expectedSubject, credentialValue(selected.tokenEnv)?.trim());
      const mutationRows = selected.mutation && (obs?.apiMutation ?? (selected.mutation.kind === "mutation"
        ? mutationChecks(selected.mutation) : existenceChecks(selected.mutation)));
      return {caseId, mode:"api", rule, expectedSubject:reportSubject, observation:obs, missing, presentation:selected.presentation,
        api:{account:selected.account, method:selected.request.method, path:selected.request.template, object:selected.object,
          ...(selected.mutation && {mutation:true})},
        apiDefinitionHash:apiDefinitionHash(execution.project, selected),
        ...(mutationRows ? {checks:mutationRows,...summarizeChecks(mutationRows)} :
          evaluateApiCase({...selected, expectedSubject:reportSubject}, obs?.apiEvidence))};
    }
    return {
      caseId,
      mode:"execute",
      rule,
      expectedSubject,
      observation: obs,
      missing,
      presentation:undefined,
      ...evaluate(rule, missing, obs, expectedSubject),
    };
  });
  const complete = !error && cases.every((c) => c.complete);
  const failed = cases.some((c) => c.failed);
  const report = {
    schemaVersion: 1,
    projectSchemaVersion: config.schemaVersion,
    runId,
    mode: command,
    environment: {id:config.environment.id,target:config.environment.target},
    rulesHash: createHash("sha256").update(raw).digest("hex"),
    adapterVersion,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    cases,
    summary:summarizeCases(cases),
    error,
    complete,
    failed,
  };
  for (const [index,c] of cases.entries())
    if (!printed.has(c.caseId)) printCase(c.caseId,index,c.rule.subject,c.rule.operation,c.presentation,c);
  const counts = report.summary;
  console.log(`${counts.planned} planned cases across ${counts.accounts} accounts in ${(report.durationMs/1000).toFixed(1)} seconds.`);
  console.log(`${counts.passed} passed, ${counts.failed} failed, ${counts.incomplete} incomplete. Cases with incomplete coverage: ${counts.incompleteCoverage}.`);
  console.log(`Outcome ${caseOutcome(report)}. Coverage ${complete ? "complete" : "incomplete"}.`);
  console.log("PASS means behavior matched. FAIL means it differed. INCOMPLETE means verification could not finish.");
  if (execution.mode === "observe") console.log("UI observations do not test API enforcement or resulting data changes.");
  if (execution.mode === "api") {
    if (execution.cases.some(c => !c.mutation))
      console.log("GET-only API checks verify server responses only. They do not test the UI or resulting data changes.");
    if (execution.cases.some(c => c.mutation))
      console.log("API mutation checks report the action response, independently read state, and cleanup separately.");
  }
  let writeFailed = false;
  console.error("Saving reports...");
  try {
    await save(output, report, true);
    console.log("JSON evidence saved to "+resolve(output));
  } catch {
    writeFailed = true;
    console.error(`Report write failed. Demonstrated mismatch: ${failed}. Could not save JSON to ${resolve(output)}.`);
  }
  if (html) {
    try {
      await saveText(html, renderHTML(report), true);
      console.log("Readable HTML report saved to "+resolve(html));
    } catch {
      writeFailed = true;
      console.error("HTML report write failed. Could not save to "+resolve(html)+".");
    }
  }
  return failed ? 1 : complete && !writeFailed ? 0 : 2;
}
async function entry() {
  const args = process.argv.slice(2);
  if (args.length || !interactive()) {
    try { return await main(args); }
    catch (error) { if (!(error instanceof ReturnToMenu)) throw error; }
  }
  return withTerminal(undefined,async terminal => {
    let status = 0;
    while (!terminal.signal.aborted) {
      const action = await menu(terminal);
      if (!action) break;
      try { status = await main(action,undefined,undefined,terminal); }
      catch (error) {
        if (!(error instanceof ReturnToMenu)) { showError(error); status = 2; }
      }
      if (!terminal.signal.aborted) terminal.io.show("Returning to the main menu.");
    }
    return status;
  });
}

function showError(err:unknown) {
    console.error(
      err instanceof SyntaxError
        ? "Invalid JSON"
        : err instanceof z.ZodError
          ? err.issues
              .map(
                (i) =>
                  i.path.join(".") +
                  ": " +
                  (i.code === "too_small" && i.path.join(".") === "suite"
                    ? "Empty suite"
                    : i.code === "custom" ? i.message : i.code),
              )
              .join("\n")
          : err instanceof Error
            ? err.message
            : "Unexpected error",
    );
}

entry().then(code => { process.exitCode = code; }).catch(error => {
  showError(error);
  process.exitCode = 2;
});
