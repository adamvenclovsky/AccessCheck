import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { plan, project } from "./core.js";
import { evaluate, observation, summarizeChecks, type Observation } from "./evaluation.js";
import { externalAdapter } from "./external-adapter.js";
import { demoAdapter } from "./demo-adapter.js";
import { resolve } from "node:path";
import { renderHTML } from "./html.js";
import { executePlan, type ExecutionPlan } from "./runner.js";
import { uiProject, observationPlan } from "./ui-project.js";
import { observationResults } from "./ui-observation.js";
import { save, saveText } from "./reporting.js";

async function main() {
  const args = process.argv.slice(2);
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
      "accesscheck validate|plan PROJECT\naccesscheck run PROJECT REPORT [--html FILE]\naccesscheck replay PROJECT EVIDENCE REPORT [--html FILE]",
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
  const raw = await readFile(path, "utf8");
  const parsed = JSON.parse(raw);
  const config = parsed?.schemaVersion === 3 ? uiProject.parse(parsed) : project.parse(parsed);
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
  let error: string | undefined;
  const abort = new AbortController();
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
        (obs) => evidence.set(obs.caseId, obs),
        abort.signal,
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
  if (abort.signal.aborted) error = "Run interrupted";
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
    error,
    complete,
    failed,
  };
  try {
    await save(output, report);
  } catch {
    console.error("Report write failed. Demonstrated mismatch: " + failed);
    return failed ? 1 : 2;
  }
  if (html) {
    try {
      await saveText(html, renderHTML(report));
    } catch {
      console.error("HTML report write failed. Demonstrated mismatch: " + failed);
      return failed ? 1 : 2;
    }
  }
  console.log(
    cases
      .map(
        (c) =>
          c.caseId +
          " " +
          c.checks.map((k) => k.layer + "=" + k.outcome).join(" "),
      )
      .join("\n"),
  );
  console.log("Complete: " + complete + ", demonstrated mismatch: " + failed);
  return failed ? 1 : complete ? 0 : 2;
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
