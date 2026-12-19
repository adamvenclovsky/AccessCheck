import { z } from "zod";
import { id } from "../core.js";
import { isPointer } from "./json-pointer.js";

const pointer = z.string().refine(isPointer, "Expected a JSON Pointer");
const collectionPath = z.string().regex(/^\/(?!\/)[^?#{}\\\s]+$/u, "Expected a collection path without bindings or a query");
const itemPath = z.string().regex(/^\/(?!\/)[^?#{}\\\s]+\/\{fixtureId\}$/u, "Use a resource path ending in /{fixtureId}");
const success = z.array(z.number().int().min(200).max(299)).min(1);
const denied = z.array(z.number().int().min(400).max(499).refine(status => status !== 401)).min(1);
const body = z.record(z.string(), z.json());
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const markerField = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/u);
const mutationAccess = z.discriminatedUnion("access", [
  z.strictObject({ access: z.literal("allow"), status: success }),
  z.strictObject({ access: z.literal("deny"), status: denied }),
]);
const cleanupStep = z.strictObject({
  account: id, method: z.literal("DELETE"), path: itemPath, status: success,
  timeoutMs: z.number().int().min(100).max(5000).default(2000),
});

export const mutationScenario = z.strictObject({
  id,
  kind: z.literal("mutation"),
  description: z.string().trim().min(1).optional(),
  prepare: z.strictObject({
    account: id, method: z.literal("POST"), path: collectionPath, status: success, body,
    markerField,
    idPointer: pointer, markerPointer: pointer,
  }),
  action: z.strictObject({
    account: id, method: z.literal("PATCH"), path: itemPath, body,
    expect: mutationAccess,
  }),
  verify: z.strictObject({
    account: id, method: z.literal("GET"), path: itemPath, status: success, pointer,
    expect: z.union([z.strictObject({ equals: scalar }), z.strictObject({ unchanged: z.literal(true) })]),
  }),
  cleanup: cleanupStep,
}).superRefine((s, ctx) => {
  const issue = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (Object.hasOwn(s.prepare.body, s.prepare.markerField))
    issue(["prepare","body"], "The markerField is reserved for the generated fixture marker");
  if (!s.prepare.idPointer || !s.prepare.markerPointer || s.prepare.idPointer === s.prepare.markerPointer)
    issue(["prepare","markerPointer"], "Provide distinct ID and marker field pointers");
  for (const phase of ["action","verify","cleanup"] as const)
    if (s[phase].path !== s.prepare.path + "/{fixtureId}")
      issue([phase,"path"], "Use the preparation collection path followed by /{fixtureId}");
  if (s.verify.account === s.action.account)
    issue(["verify","account"], "Use an independently authorized reader distinct from the tested account");
  if ((s.action.expect.access === "deny") !== ("unchanged" in s.verify.expect))
    issue(["verify","expect"], "Use unchanged for a denial and equals for an allowed update");
});

export type MutationScenario = z.infer<typeof mutationScenario>;
export const mutationPhases = ["prepare","action","verify","cleanup"] as const;
export type MutationPhase = typeof mutationPhases[number];

function lookupPath(binding: "marker" | "fixtureId") {
  return z.string().refine(value => {
    const [path, query] = value.split("?");
    if (!path || !collectionPath.safeParse(path).success || !query || value.split("?").length !== 2 ||
        /[#\\\s]/u.test(query)) return false;
    const parts = query.split("&");
    const filtered = parts.filter(part => /^[A-Za-z_][A-Za-z0-9_-]*=\{(?:marker|fixtureId)\}$/u.test(part));
    if (filtered.length !== 1 || filtered[0]!.split("=")[1] !== "{" + binding + "}") return false;
    const name = filtered[0]!.split("=")[0];
    return parts.filter(part => new URLSearchParams(part).has(name!)).length === 1 &&
      parts.every(part => filtered.includes(part) || !/[{}]/u.test(part));
  }, `Use a same-origin GET path with {${binding}} as one complete query value`);
}

const lookup = z.strictObject({
  account:id, method:z.literal("GET"), path:lookupPath("marker"),
  status:success.refine(statuses => !statuses.some(status => [202,204,205,206].includes(status)),
    "Lookup requires a complete JSON response status"),
  itemsPointer:pointer, totalPointer:pointer, completePointer:pointer, idPointer:pointer, markerPointer:pointer,
});
const setup = z.strictObject({
  account:id, method:z.literal("POST"), path:collectionPath, body, markerField,
});
const createShape = z.strictObject({
  id, kind:z.literal("create"), description:mutationScenario.shape.description,
  action:setup.extend({expect:mutationAccess}),
  verify:lookup.extend({values:z.array(z.strictObject({pointer,equals:scalar})).default([])}),
  cleanup:cleanupStep,
});
const deleteShape = z.strictObject({
  id, kind:z.literal("delete"), description:mutationScenario.shape.description,
  prepare:setup.extend({status:success}),
  action:z.strictObject({account:id,method:z.literal("DELETE"),path:itemPath,expect:mutationAccess}),
  verify:lookup.extend({byIdPath:lookupPath("fixtureId")}),
  cleanup:cleanupStep,
});

export type ExistenceScenario = z.infer<typeof createShape> | z.infer<typeof deleteShape>;
function validateExistence(s: ExistenceScenario, ctx: z.RefinementCtx) {
  const issue = (path: string[], message: string) => ctx.addIssue({code:"custom",path,message});
  const setup = s.kind === "create" ? s.action : s.prepare;
  const setupPhase = s.kind === "create" ? "action" : "prepare";
  if (Object.hasOwn(setup.body,setup.markerField))
    issue([setupPhase,"body"],"The markerField is reserved for the generated fixture marker");
  if (s.cleanup.path !== setup.path + "/{fixtureId}")
    issue(["cleanup","path"],"Use the collection path followed by /{fixtureId}");
  if (s.kind === "delete" && s.action.path !== s.cleanup.path)
    issue(["action","path"],"Use the same fixture resource path as cleanup");
  if (s.kind === "create" && s.action.expect.access === "allow" && !s.verify.values.length)
    issue(["verify","values"],"Specify at least one expected value for an allowed creation");
  if (!s.verify.idPointer || !s.verify.markerPointer || s.verify.idPointer === s.verify.markerPointer)
    issue(["verify","markerPointer"],"Specify distinct ID and marker pointers");
  const envelope = [s.verify.itemsPointer,s.verify.totalPointer,s.verify.completePointer];
  if (envelope.includes("") || new Set(envelope).size !== envelope.length)
    issue(["verify"],"Specify distinct fields for items, total and completeness");
  if (s.action.expect.status.includes(202) || s.cleanup.status.includes(202) ||
      s.kind === "delete" && s.prepare.status.includes(202))
    issue(["action"],"The lifecycle requires synchronous writes. HTTP 202 is unsupported.");
}

export const createScenario = createShape.superRefine(validateExistence);
export const deleteScenario = deleteShape.superRefine(validateExistence);

export function lifecycleSteps(scenario: MutationScenario | ExistenceScenario) {
  return [
    ...("prepare" in scenario ? [{phase:"prepare" as const,step:scenario.prepare}] : []),
    {phase:"action" as const,step:scenario.action},
    {phase:"verify" as const,step:scenario.verify},
    {phase:"cleanup" as const,step:scenario.cleanup},
  ];
}
