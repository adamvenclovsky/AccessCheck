import { z } from "zod";

export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
export const check = z.enum(["ui", "api", "state"]);
export type Check = z.infer<typeof check>;
const unique = <T>(items: T[]) => new Set(items).size === items.length;
const checks = z.array(check).refine(unique, "Duplicate check");
export const stateFields = z.record(id, z.union([z.boolean(), z.number(), z.string()]))
  .refine(fields => Object.keys(fields).length > 0, "Empty state projection");
export type StateFields = z.infer<typeof stateFields>;
const expectations = z.strictObject({
  ui: z.enum(["enabled", "disabled"]).optional(),
  api: z.enum(["allow", "deny"]).optional(),
  state: z.enum(["title_unchanged", "title_updated"]).optional(),
});
const rule = z.strictObject({
  id,
  subject: id,
  operation: id,
  expect: expectations,
  required: checks.refine((values) => values.length > 0, "No required checks"),
});
const structuredRule = rule.extend({
  expect: expectations.extend({ state: z.strictObject({ equals: stateFields }).optional() }),
});
export type Rule = z.infer<typeof rule> | z.infer<typeof structuredRule>;
const legacyProject = z.strictObject({
  schemaVersion: z.literal(1),
  environment: z.strictObject({
    id,
    target: z.literal("managed-loopback-demo"),
  }),
  identities: z.array(id).refine(unique, "Duplicate identity"),
  operations: z.array(id).refine(unique, "Duplicate operation"),
  rules: z.array(rule),
  suite: z
    .array(z.strictObject({ subject: id, operation: id }))
    .min(1, "Empty suite"),
});
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const external = z.strictObject({
  id, target:z.literal("external-demo"),
  baseURL:z.url().refine(value => {
    const url = new URL(value);
    return value === url.origin && (url.protocol === "https:" ||
      url.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname));
  }, "Expected HTTPS origin or loopback HTTP origin"),
  profiles:z.record(id,z.strictObject({expectedSubject:id,storageState:z.string().min(1),apiTokenEnv:envName})),
  observerTokenEnv:envName, fixtureTokenEnv:envName,
});
export type ExternalConfig = z.infer<typeof external>;
export const project = z.discriminatedUnion("schemaVersion", [
  legacyProject,
  legacyProject.extend({schemaVersion: z.literal(2), environment:z.union([legacyProject.shape.environment,external]), rules: z.array(structuredRule)}),
]);

export function plan(
  config: z.infer<typeof project>,
  bindings: ReadonlyMap<string, readonly Check[]>,
) {
  const env = config.environment;
  if (env.target === "external-demo" && (config.identities.some(s => !Object.hasOwn(env.profiles,s)) ||
    Object.keys(env.profiles).some(s => !config.identities.includes(s)))) throw Error("Identity profiles must match declared identities");
  const cases = new Map<string, Rule>();
  const ruleIds = new Set<string>();
  for (const operation of config.operations) {
    if (!bindings.has(operation))
      throw Error("Unknown operation: " + operation);
  }
  for (const rule of config.rules) {
    const key = rule.subject + "/" + rule.operation;
    if (ruleIds.has(rule.id)) throw Error("Duplicate rule: " + rule.id);
    if (cases.has(key)) throw Error("Conflicting rules: " + key);
    if (!config.identities.includes(rule.subject))
      throw Error("Unknown identity: " + rule.subject);
    if (!config.operations.includes(rule.operation))
      throw Error("Undeclared operation: " + rule.operation);
    for (const layer of rule.required) {
      if (!rule.expect[layer])
        throw Error("Missing " + layer + " expectation: " + key);
    }
    cases.set(key, rule);
    ruleIds.add(rule.id);
  }
  const selected = new Set<string>();
  return config.suite.map(({ subject, operation }) => {
    const caseId = subject + "/" + operation;
    if (selected.has(caseId)) throw Error("Duplicate selection: " + caseId);
    selected.add(caseId);
    const rule = cases.get(caseId);
    if (!rule) throw Error("Missing rule: " + caseId);
    const missing = rule.required.filter(
      (k) => !bindings.get(operation)?.includes(k),
    );
    return { caseId, rule, missing, expectedSubject:env.target === "external-demo" ? env.profiles[subject]!.expectedSubject : subject };
  });
}
