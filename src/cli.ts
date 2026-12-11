import { caseBinding, compileIntent, intentSummary, isIntentFile, mappingName, mappingReady, readIntent, readMappings } from "./intent.js";
import type { LiveSessions } from "./live-sessions.js";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { plan, project } from "./core.js";
import { caseOutcome, evaluate, observation, summarizeCases, summarizeChecks, type Observation } from "./evaluation.js";
import { externalAdapter } from "./external-adapter.js";
import { demoAdapter } from "./demo-adapter.js";
import { dirname, resolve } from "node:path";
import { renderHTML } from "./html.js";
import { executePlan, type ExecutionPlan } from "./runner.js";
import { uiProject, observationPlan } from "./ui-project.js";
import { diagnosticURL, observationResults } from "./ui-observation.js";
import { save, saveText } from "./reporting.js";
import { doctor } from "./doctor.js";
import { onboard } from "./onboard.js";
import { terminalIO } from "./onboard-input.js";

async function cancellable(action:(signal:AbortSignal)=>Promise<number>) {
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

async function main(args = process.argv.slice(2), onboardingSignal?:AbortSignal,live?:LiveSessions):Promise<number> {
  if (args[0] === "onboard") {
    if (args.length > 2 || (args.length === 2 && args[1] !== "--rules")) throw Error("Usage: node dist/cli.js onboard [--rules]");
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw Error("Onboard needs an interactive terminal on stdin and stdout. Run npm.cmd run onboard directly in PowerShell.");
    return cancellable(async signal => {
      const terminal = terminalIO(signal);
      try {
        return await onboard(terminal.io,terminal.signal,(path,json,html,sessions) =>
          main(["run",path,json,"--html",html],terminal.signal,sessions),undefined,args[1] !== "--rules",args[1] !== "--rules");
      } finally { terminal.close(); }
    });
  }
  if (args[0] === "doctor") {
    const [,path,option] = args;
    if (!path || args.length > 3 || (option !== undefined && option !== "--json"))
      throw Error("Usage: node dist/cli.js doctor PROJECT [--json]");
    return cancellable(signal => doctor(path,option === "--json",signal));
  }
  if (args.at(-1) === "--html") throw Error("Missing HTML report path");
  let html: string | undefined;
  if (args.at(-2) === "--html" && ["run","replay"].includes(args[0] ?? "")) {
    html = args.pop();
    args.pop();
    if (!html) throw Error("Missing HTML report path");
  }
  const [command, path, arg, extra, ...rest] = args;
  if (!command || command === "--help") {
    console.log(
      "node dist/cli.js onboard\nnode dist/cli.js doctor PROJECT [--json]\nnode dist/cli.js validate PROJECT\nnode dist/cli.js plan PROJECT\nnode dist/cli.js run PROJECT REPORT [--html FILE]\nnode dist/cli.js replay PROJECT EVIDENCE REPORT [--html FILE]",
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
  const yaml = isIntentFile(path);
  if (yaml && (command === "validate" || command === "plan")) {
    const intent = await readIntent(path);
    if (command === "validate") {
      console.log(`Valid YAML intent. ${intentSummary(intent)} Use plan to check mapping progress.`);
      return 0;
    }
    const {mappings} = await readMappings(path);
    console.log(JSON.stringify(intent.checks.map(check => ({
      id:check.id,check:check.checkId,target:check.targetId,description:check.description,account:check.account,expect:check.expect,
      workspace:check.workspace,control:check.control,page:diagnosticURL(new URL(check.page,intent.application.url).href),
      mapping:caseBinding(intent,mappings,check)?.blocked ? "workspace blocked during mapping" :
        mappingReady(intent,mappings,check) ? "mapped" : "needs mapping",
    })),null,2));
    return intent.checks.some(c => caseBinding(intent,mappings,c)?.blocked || !mappingReady(intent,mappings,c)) ? 2 : 0;
  }
  if (yaml && [arg,html].some(output => output && [resolve(path),resolve(dirname(path),mappingName)]
      .some(input => input.toLowerCase() === resolve(output).toLowerCase())))
    throw Error("Choose report paths separate from YAML intent and UI mappings.");
  const raw = await readFile(path, "utf8");
  const parsed = yaml ? undefined : JSON.parse(raw);
  const config = yaml ? await compileIntent(path) : parsed?.schemaVersion === 3 ? uiProject.parse(parsed) : project.parse(parsed);
  let execution: ExecutionPlan;
  let adapterVersion: string;
  if (config.schemaVersion === 3) {
    if (command === "replay") throw Error("Version 3 supports validate, plan and run");
    execution = {mode:"observe",project:config,path,cases:observationPlan(config)};
    adapterVersion = "browser-observation/1";
  } else {
    const adapter = config.environment.target === "external-demo" ? externalAdapter(config.environment,path) : demoAdapter;
    execution = {mode:"execute",adapter,cases:plan(config,adapter.operations)};
    adapterVersion = adapter.version;
  }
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
  if (command === "validate" || command === "plan") {
    console.log(JSON.stringify(planned.map(c => ({...c,mode:execution.mode})), null, 2));
    return planned.some((c) => c.missing.length) ? 2 : 0;
  }
  const runId = randomUUID();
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
  const signal = onboardingSignal ? AbortSignal.any([onboardingSignal,abort.signal]) : abort.signal;
  const stop = () => abort.abort();
  const ipcStop = (message: unknown) => { if (message === "cancel") stop(); };
  if (process.send) process.on("message", ipcStop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    if (command === "run") {
      await executePlan(
        execution,
        runId,
        record,
        signal,live,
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
  } catch {
    error = "Execution or evidence loading failed";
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
  if (execution.mode === "observe") console.log("UI observations do not test API enforcement or resulting data changes.");
  let writeFailed = false;
  try {
    await save(output, report, Boolean(onboardingSignal));
    console.log("JSON evidence saved to "+resolve(output));
  } catch {
    writeFailed = true;
    console.error(`Report write failed. Demonstrated mismatch: ${failed}. Could not save JSON to ${resolve(output)}.`);
  }
  if (html) {
    try {
      await saveText(html, renderHTML(report), Boolean(onboardingSignal));
      console.log("Readable HTML report saved to "+resolve(html));
    } catch {
      writeFailed = true;
      console.error("HTML report write failed. Could not save to "+resolve(html)+".");
    }
  }
  return failed ? 1 : complete && !writeFailed ? 0 : 2;
}
main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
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
    process.exitCode = 2;
  });
