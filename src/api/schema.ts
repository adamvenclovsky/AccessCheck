import { z } from "zod";
import { id } from "../core.js";
import { validOrigin, validUIPath } from "../ui-project.js";
import { isPointer } from "./json-pointer.js";
import { createScenario, deleteScenario, lifecycleSteps, mutationScenario } from "./mutation-schema.js";

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u, "Expected an environment variable name");
const paramName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u, "Expected a path parameter name");
const pointer = z.string().refine(isPointer, "Expected a JSON Pointer such as /id or /items");
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** A same-origin path template such as /api/documents/{id}. Fragments are never sent. */
const pathTemplate = z.string().regex(/^\/(?!\/)[^#\s]*$/u, "Expected a path starting with / and without a fragment");
const status = z.number().int().min(100).max(599);

const itemMatch = z.strictObject({ pointer, equals: scalar });
export const jsonExpectation = z.union([
  z.strictObject({ pointer, equals: scalar }),
  z.strictObject({ pointer, absent: z.literal(true) }),
  z.strictObject({ pointer, someMatch: itemMatch }),
  z.strictObject({ pointer, noneMatch: itemMatch }),
]);
export type JsonExpectation = z.infer<typeof jsonExpectation>;

const unique = <T>(items: readonly T[]) => new Set(items).size === items.length;
/**
 * Allowed access must be a success status. Denied access must be a client error other than
 * 401, because 401 means the credential itself was rejected, which is not a permission decision.
 */
const allowStatuses = z.array(status.refine(s => s >= 200 && s < 300, "Allowed access expects a 2xx status"))
  .min(1).refine(unique, "Duplicate status");
const denyStatuses = z.array(status.refine(s => s >= 400 && s < 500 && s !== 401,
  "Denied access expects a 4xx status other than 401")).min(1).refine(unique, "Duplicate status");

export const apiExpectation = z.discriminatedUnion("access", [
  z.strictObject({ access: z.literal("allow"), status: allowStatuses, json: z.array(jsonExpectation).optional() }),
  z.strictObject({ access: z.literal("deny"), status: denyStatuses }),
]);
export type ApiExpectation = z.infer<typeof apiExpectation>;

const scenario = z.strictObject({
  id,
  account: id,
  request: id,
  object: z.enum(["own", "foreign"]),
  description: z.string().trim().min(1).optional(),
  params: z.record(paramName, z.string().min(1)).default({}),
  expect: apiExpectation,
});

export const apiShape = z.strictObject({
  schemaVersion: z.literal(4),
  environment: z.strictObject({
    id,
    target: z.literal("http-api"),
    baseURL: z.string(),
    timeoutMs: z.number().int().min(100).max(30000).default(5000),
  }),
  identity: z.strictObject({ path: pathTemplate, pointer }),
  accounts: z.record(id, z.strictObject({ tokenEnv: envName, expectedIdentity: z.string().min(1) })),
  requests: z.record(id, z.strictObject({ method: z.literal("GET"), path: pathTemplate })),
  scenarios: z.array(scenario).min(1),
  suite: z.array(id).min(1),
});
const lifecycleShape = apiShape.extend({
  scenarios: z.array(z.discriminatedUnion("kind",[mutationScenario,createScenario,deleteScenario,
    scenario.extend({kind:z.undefined().optional()})])).min(1),
});
export type ApiProject = z.infer<typeof lifecycleShape>;
export type ApiScenario = ApiProject["scenarios"][number];

/** Names of the {placeholders} in a path template, in order of appearance. */
export function templateParams(template: string) {
  return [...template.matchAll(/\{([^{}]*)\}/gu)].map(match => match[1]!);
}

/**
 * Substitutes encoded parameter values, so a value cannot add segments or a query. Values that form
 * a . or .. segment are rejected by `apiProject`, because URL parsing would remove them.
 */
export function fillPath(template: string, params: Readonly<Record<string, string>>) {
  return template.replace(/\{([^{}]*)\}/gu, (_, name: string) => encodeURIComponent(params[name]!));
}

/** True when URL parsing would collapse a segment such as ".", "..", or "%2e%2E". */
export function hasDotSegment(path: string) {
  return path.split(/[?]/u)[0]!.split("/").some(segment => /^(?:\.|%2e){1,2}$/iu.test(segment));
}

function validateApiProject(project: ApiProject, ctx: z.RefinementCtx) {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const base = project.environment.baseURL;
  if (!validOrigin(base)) issue(["environment", "baseURL"], "Expected an HTTPS origin or HTTP loopback origin");
  const sample = (template: string) => fillPath(template, Object.fromEntries(templateParams(template).map(name => [name, "x"])));
  const sameOrigin = (template: string) => !validOrigin(base) || validUIPath(sample(template), base);

  if (templateParams(project.identity.path).length) issue(["identity", "path"], "The identity path cannot use parameters");
  if (!sameOrigin(project.identity.path)) issue(["identity", "path"], "Expected a same-origin path");
  if (hasDotSegment(project.identity.path)) issue(["identity", "path"], "The path cannot contain . or .. segments");
  for (const [name, request] of Object.entries(project.requests)) {
    const params = templateParams(request.path);
    if (params.some(param => !paramName.safeParse(param).success))
      issue(["requests", name, "path"], "Parameters must look like {name}");
    else if (!unique(params)) issue(["requests", name, "path"], "Duplicate path parameter");
    if (!sameOrigin(request.path)) issue(["requests", name, "path"], "Expected a same-origin path");
    if (hasDotSegment(sample(request.path))) issue(["requests", name, "path"], "The path cannot contain . or .. segments");
  }

  const scenarioIds = new Set<string>();
  project.scenarios.forEach((s, i) => {
    const path = ["scenarios", i];
    if (scenarioIds.has(s.id)) issue([...path, "id"], "Duplicate ID");
    scenarioIds.add(s.id);
    if (s.kind) {
      for (const {phase,step} of lifecycleSteps(s)) {
        if (!Object.hasOwn(project.accounts, step.account)) issue([...path,phase,"account"], "Unknown account");
        if (!sameOrigin(step.path) || hasDotSegment(step.path))
          issue([...path,phase,"path"], "Expected a same-origin path without dot segments");
      }
      if (s.kind === "delete" && (!sameOrigin(s.verify.byIdPath) || hasDotSegment(s.verify.byIdPath)))
        issue([...path,"verify","byIdPath"], "Expected a same-origin path without dot segments");
      const reader = project.accounts[s.verify.account], actor = project.accounts[s.action.account];
      if (reader && actor && (reader.expectedIdentity === actor.expectedIdentity || reader.tokenEnv === actor.tokenEnv))
        issue([...path,"verify","account"], "The reader must use a distinct identity and token variable");
      return;
    }
    if (!Object.hasOwn(project.accounts, s.account)) issue([...path, "account"], "Unknown account");
    const request = Object.hasOwn(project.requests, s.request) ? project.requests[s.request] : undefined;
    if (!request) return issue([...path, "request"], "Unknown request");
    const expected = templateParams(request.path);
    for (const name of expected)
      if (!Object.hasOwn(s.params, name)) issue([...path, "params"], "Missing path parameter: " + name);
    for (const name of Object.keys(s.params))
      if (!expected.includes(name)) issue([...path, "params", name], "Unused path parameter");
    // Template segments are reported on the request; only parameter values are reported here.
    if (expected.every(name => Object.hasOwn(s.params, name)) && !hasDotSegment(sample(request.path)) &&
        hasDotSegment(fillPath(request.path, s.params)))
      issue([...path, "params"], "The path cannot contain . or .. segments");
  });

  const selected = new Set<string>();
  project.suite.forEach((key, i) => {
    if (!scenarioIds.has(key)) issue(["suite", i], "Unknown scenario");
    if (selected.has(key)) issue(["suite", i], "Duplicate scenario selection");
    selected.add(key);
  });
}

export const apiProject = apiShape.superRefine(validateApiProject);
export const apiYamlShape = lifecycleShape.omit({ schemaVersion: true }).extend({
  environment: apiShape.shape.environment.omit({ target: true }),
});
export const apiLifecycleProject = lifecycleShape.superRefine(validateApiProject);
