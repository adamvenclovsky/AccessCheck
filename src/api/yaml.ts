import { basename } from "node:path";
import { z } from "zod";
import { configurationIssues, parseYaml } from "../project-yaml.js";
import { apiProject, apiShape, type ApiProject } from "./schema.js";

export const apiName = "api-checks.yaml";
export const isApiFile = (path: string) => basename(path).toLowerCase() === apiName;

const yamlShape = apiShape.omit({ schemaVersion: true }).extend({
  environment: apiShape.shape.environment.omit({ target: true }),
});

export function parseApiYaml(raw: string): ApiProject {
  const input = parseYaml(raw, apiName);
  if (raw.includes("REPLACE_ME"))
    throw Error(`${apiName}: replace the REPLACE_ME template values, then validate again.`);
  const yaml = yamlShape.safeParse(input);
  if (!yaml.success) throw Error(`${apiName}:\n${configurationIssues(yaml.error)}`);
  const result = apiProject.safeParse({
    ...yaml.data, schemaVersion: 4, environment: { ...yaml.data.environment, target: "http-api" },
  });
  if (!result.success) throw Error(`${apiName}:\n${configurationIssues(result.error)}`);
  return result.data;
}

export const apiTemplate = `# Edit the placeholders, save, then validate this project.
# This engine verifies read-only GET responses using bearer tokens.
environment:
  id: my-api
  baseURL: https://REPLACE_ME

# This endpoint must return a JSON field that identifies the signed-in account.
identity:
  path: /api/me
  pointer: /id
accounts:
  reader:
    expectedIdentity: REPLACE_ME
    tokenEnv: MY_APP_READER_TOKEN # Store its value in credentials.env or the environment.

requests:
  document.read:
    method: GET
    path: /api/documents/{id}
scenarios:
  - id: reader-own-document
    account: reader
    request: document.read
    object: own # Use own or foreign to describe the document.
    params:
      id: REPLACE_ME
    expect:
      access: allow
      status: [200]
      json:
        - pointer: /document/id
          equals: REPLACE_ME
# For a denial use access: deny and e.g. status: [403, 404]. Omit json.
suite: [reader-own-document]
`;

export function selectApiScenarios(project: ApiProject, ids: readonly string[]): ApiProject {
  if (!ids.length) return project;
  for (const id of ids) {
    if (!project.scenarios.some(scenario => scenario.id === id))
      throw Error(`Unknown API scenario "${id}". Choose from ${project.scenarios.map(s => s.id).join(", ")}.`);
  }
  return { ...project, suite: [...new Set(ids)] };
}
