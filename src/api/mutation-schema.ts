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

export const mutationScenario = z.strictObject({
  id,
  kind: z.literal("mutation"),
  description: z.string().trim().min(1).optional(),
  prepare: z.strictObject({
    account: id, method: z.literal("POST"), path: collectionPath, status: success, body,
    markerField: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/u),
    idPointer: pointer, markerPointer: pointer,
  }),
  action: z.strictObject({
    account: id, method: z.literal("PATCH"), path: itemPath, body,
    expect: z.discriminatedUnion("access", [
      z.strictObject({ access: z.literal("allow"), status: success }),
      z.strictObject({ access: z.literal("deny"), status: denied }),
    ]),
  }),
  verify: z.strictObject({
    account: id, method: z.literal("GET"), path: itemPath, status: success, pointer,
    expect: z.union([z.strictObject({ equals: scalar }), z.strictObject({ unchanged: z.literal(true) })]),
  }),
  cleanup: z.strictObject({
    account: id, method: z.literal("DELETE"), path: itemPath, status: success,
    timeoutMs: z.number().int().min(100).max(5000).default(2000),
  }),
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
