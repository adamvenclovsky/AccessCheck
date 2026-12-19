import { mkdir, mkdtemp, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import { apiName } from "./api/yaml.js";
import { caseOutcome } from "./evaluation.js";
import { escape, page } from "./html.js";
import { intentName } from "./intent.js";
import { configurationIssues, parseYaml } from "./project-yaml.js";
import { reportPaths } from "./project-workflow.js";
import { save, saveText } from "./reporting.js";

export const manifestName = "accesscheck.yaml";
export type Component = "ui" | "api";
export const componentFiles = { ui: intentName, api: apiName } as const;
export const componentLabels = { ui: "UI only", api: "API only" } as const;

const manifestSchema = z.strictObject({
  ui: z.literal(intentName).optional(),
  api: z.literal(apiName).optional(),
}).refine(value => value.ui || value.api, "Enable ui, api, or both");

export async function fileExists(path: string) {
  try { await stat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function folderComponents(folder: string): Promise<Component[]> {
  const path = join(folder, manifestName);
  if (!(await fileExists(path))) {
    if (await fileExists(join(folder, intentName))) return ["ui"];
    throw Error(`Could not find checks.yaml or accesscheck.yaml in ${folder}. Run npm.cmd run ac -- onboard "${folder}" to set up the project.`);
  }
  const parsed = manifestSchema.safeParse(parseYaml(await readFile(path, "utf8"), manifestName));
  if (!parsed.success) throw Error(`${manifestName}:\n${configurationIssues(parsed.error)}`);
  return (["ui", "api"] as const).filter(component => Boolean(parsed.data[component]));
}

export async function createManifest(folder: string, components: readonly Component[], addingApi = false) {
  const path = join(folder, manifestName);
  const content = "# Enabled checks, relative to this project folder.\n" +
    components.map(c => c + ": " + componentFiles[c]).join("\n") + "\n";
  await saveText(path, content, !addingApi);
}

type SummaryEntry = {
  component: Component;
  evidence: typeof componentLabels[Component];
  complete: boolean;
  failed: boolean;
  exitCode: number;
  json?: string;
  html?: string;
  message?: string;
};

export async function runProject(folder: string, components: readonly Component[], signal: AbortSignal,
  run: (component: Component, input: string, json: string, html: string) => Promise<number>,
  reportError: (error: unknown) => void, legacy: boolean) {
  const results = join(folder, "results");
  await mkdir(results, { recursive: true });
  const output = await mkdtemp(join(results, "run-"));
  const entries: SummaryEntry[] = [];
  for (const component of components) {
    const entry: SummaryEntry = { component, evidence: componentLabels[component], complete: false, failed: false, exitCode: 2 };
    entries.push(entry);
    if (signal.aborted) {
      entry.message = "Canceled before this component started.";
      continue;
    }
    const input = join(folder, componentFiles[component]);
    const { json, html } = legacy ? reportPaths(folder) :
      { json:join(output,component + ".json"), html:join(output,component + ".html") };
    console.error(`Running ${entry.evidence} checks from ${componentFiles[component]}.`);
    try {
      if (!(await fileExists(input))) throw Error(`Missing ${componentFiles[component]}. Restore the configuration or run onboarding.`);
      signal.throwIfAborted();
      entry.exitCode = await run(component, input, json, html);
      entry.failed = entry.exitCode === 1;
      if (await fileExists(json)) {
        entry.json = relative(output,json).split(sep).join("/");
        const report = JSON.parse(await readFile(json, "utf8"));
        entry.failed ||= report.failed === true;
        entry.complete = report.complete === true;
      }
      if (await fileExists(html)) entry.html = relative(output,html).split(sep).join("/");
      if (!entry.json || !entry.html)
        entry.message = "Detailed reporting did not finish. Check the component output.";
      else if (!entry.complete)
        entry.message = "Coverage is incomplete. See the component report for blockers.";
    } catch (error) {
      reportError(error);
      entry.message = signal.aborted ? "Component interrupted." : "Component could not start or finish. Check the configuration and CLI diagnostics.";
    }
  }
  const failed = entries.some(entry => entry.failed);
  const complete = !signal.aborted && entries.every(entry => entry.complete && entry.json && entry.html);
  // Legacy interactive setup treated saving and exiting before any checks as a successful exit.
  const exitCode = failed ? 1 : complete || signal.reason === "legacy-setup-exit" ? 0 : 2;
  const summary = { schemaVersion: 1, kind: "project-run", complete, failed, canceled: signal.aborted, exitCode, components: entries };
  const rows = entries.map(entry => `<li><strong>${entry.evidence} · ${caseOutcome(entry)}</strong>
    ${entry.complete ? "Complete coverage." : "Incomplete coverage."}
    ${entry.message ? escape(entry.message) : ""}
    ${entry.html ? `<a href="${entry.html}">HTML report</a>` : ""}
    ${entry.json ? `<a href="${entry.json}">JSON report</a>` : ""}</li>`).join("");
  try {
    await save(join(output, "project.json"), summary, true);
    await saveText(join(output, "project.html"), page("AccessCheck project run", `<h1>AccessCheck project run</h1>
      <p>${caseOutcome(summary)} · ${complete ? "Complete coverage" : "Incomplete coverage"}</p><ul>${rows}</ul>
      <p>UI checks observe controls. API reports distinguish response-only checks from mutation checks with independent state evidence. Each component provides independent evidence.</p>`), true);
    console.log("Project summary saved to " + join(output, "project.html"));
  } catch {
    console.error("Could not save project summary in " + output + ".");
    return failed ? 1 : 2;
  }
  return exitCode;
}
