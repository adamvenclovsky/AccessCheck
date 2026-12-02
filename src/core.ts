import { z } from "zod";

export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
export const check = z.enum(["ui", "api", "state"]);
export type Check = z.infer<typeof check>;
const unique = <T>(items: T[]) => new Set(items).size === items.length;
const checks = z.array(check).refine(unique, "Duplicate check");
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
export type Rule = z.infer<typeof rule>;
export const project = z.strictObject({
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

export function plan(
  config: z.infer<typeof project>,
  bindings: ReadonlyMap<string, readonly Check[]>,
) {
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
    return { caseId, rule, missing };
  });
}
