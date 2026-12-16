import { apiPlan } from "./api/plan.js";
import { apiProject, type ApiProject } from "./api/schema.js";
import { plan, project } from "./core.js";
import { demoAdapter } from "./demo-adapter.js";
import { externalAdapter } from "./external-adapter.js";
import type { ExecutionPlan } from "./runner.js";
import { observationPlan, uiProject, type UIProject } from "./ui-project.js";

export type AdapterProject = ReturnType<typeof project.parse>;
export type Project = AdapterProject | UIProject | ApiProject;

/** Validates a parsed JSON project with the schema its `schemaVersion` selects. */
export function parseProject(raw: unknown): Project {
  const version = typeof raw === "object" && raw !== null && "schemaVersion" in raw ? raw.schemaVersion : undefined;
  switch (version) {
    case 3: return uiProject.parse(raw);
    case 4: return apiProject.parse(raw);
    default: return project.parse(raw);
  }
}

/** Chooses how a validated project runs and which engine version the report names. */
export function planExecution(config: Project, path: string): { execution: ExecutionPlan; adapterVersion: string } {
  switch (config.schemaVersion) {
    case 3:
      return { execution: { mode: "observe", project: config, path, cases: observationPlan(config) },
        adapterVersion: "browser-observation/1" };
    case 4:
      return { execution: { mode: "api", project: config, cases: apiPlan(config) }, adapterVersion: "http-api/1" };
    default: {
      const adapter = config.environment.target === "external-demo" ? externalAdapter(config.environment, path) : demoAdapter;
      return { execution: { mode: "execute", adapter, cases: plan(config, adapter.operations) }, adapterVersion: adapter.version };
    }
  }
}
