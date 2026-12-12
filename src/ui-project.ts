import { z } from "zod";
import { id, type Rule } from "./core.js";

const string = z.string().min(1);
export const locator = z.discriminatedUnion("by", [
  z.strictObject({ by: z.literal("role"), role: z.enum(["banner","navigation","main","region","group","heading","button","link","textbox","tooltip","status","list","listitem","checkbox","dialog"]), name: z.string() }),
  z.strictObject({ by: z.literal("label"), label: string }),
  z.strictObject({ by: z.literal("testId"), testId: string }),
  z.strictObject({ by:z.literal("markup"), tag:z.string().regex(/^[a-z][a-z0-9-]*$/u),
    attribute:z.strictObject({name:z.enum(["id","class","name","aria-label","data-testid","type"]),value:string}).optional(),
    text:string.optional(), contains:string.optional() }),
]);
export type LocatorSpec = z.infer<typeof locator>;
export const credentialRefs = z.strictObject({
  username_env:z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u),
  password_env:z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u),
});
export const loginBindings = z.strictObject({username:locator,password:locator,submit:locator});
export type LoginBindings = z.infer<typeof loginBindings>;
export const defaultLoginTimeoutMs = 30000;
export const loginTimeout = z.number().int().min(1).max(120000);
const named = z.strictObject({ id, locator });
const scopedText = z.strictObject({
  by: z.literal("exactText"),
  text: z.union([z.string().regex(/\S/), z.strictObject({from:z.literal("expectedIdentity")})]),
});
export const element = named.extend({ within: id, locator: z.union([locator, scopedText]) });
const textCheck = z.strictObject({ element: id, check: z.enum(["text","value"]), equals: z.string() });
const assertion = z.discriminatedUnion("check", [
  z.strictObject({ element: id, check: z.enum(["visible","hidden","absent","notVisible","enabled","disabled"]) }),
  textCheck,
  z.strictObject({ element: id, check: z.literal("tooltip"), tooltip: id, equals: string }),
]);
const screen = z.strictObject({ id, containers: z.array(named).min(1), elements: z.array(element).min(1),
  identity: id, ready: id, readyText:string.optional(), object: id.optional(), context: id.optional(), objectContext: id.optional() });
const fixture = z.strictObject({ id, screen: id, path: string, scope:z.literal("page").optional(), objectText: string.optional(), contextText: string.optional(),
  preconditions: z.array(z.strictObject({ element: id, equals: z.string() })) });
const prerequisiteStep = z.strictObject({
  id, purpose: z.string().trim().min(1), screen: id, path: string, profile: id.optional(),
  binding: z.enum(["fixtureContext","fixtureObject"]),
  assertions: z.array(z.strictObject({element:id, check:z.literal("text"), equals:string})).min(1),
});
const scenario = z.strictObject({ id, mode: z.literal("observe"), profile: id, fixture: id, operation: id,
  presentation:z.strictObject({description:string,target:string,control:string}).optional(),
  steps: z.array(prerequisiteStep).max(8).optional(),
  assertions: z.array(assertion).min(1) });
export const uiShape = z.strictObject({
  schemaVersion: z.literal(3),
  environment: z.strictObject({ id, target: z.literal("browser-observation"), baseURL: z.url(),
    ignoreHTTPSErrors: z.boolean().default(false),
    timeoutMs: z.number().int().min(100).max(30000).default(3000) }),
  profiles: z.array(z.strictObject({ id, expectedIdentity: string, authMode:z.enum(["saved","manual","form"]).optional(), storageState: string.optional(),
    form:z.strictObject({page:string,credentials:credentialRefs,bindings:loginBindings.optional(),timeoutMs:loginTimeout.optional()}).optional() })).min(1),
  screens: z.array(screen).min(1), fixtures: z.array(fixture).min(1),
  scenarios: z.array(scenario).min(1), suite: z.array(id).min(1),
});
export type UIProject = z.infer<typeof uiShape>;
export type Screen = z.infer<typeof screen>;
export type Assertion = z.infer<typeof assertion>;
export function validOrigin(value:string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === value && (url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname)));
}
export function validUIPath(value:string, base:string) {
  return value.startsWith("/") && !value.startsWith("//") && URL.canParse(value,base) &&
    new URL(value,base).origin === new URL(base).origin;
}
export function targetPath(input:string,origin:string) {
  const absolute = /^https?:\/\//iu.test(input);
  if (!input || input.startsWith("//") || (!absolute && /^[a-z][a-z\d+.-]*:/iu.test(input)) ||
      !URL.canParse(input,origin)) return;
  const url = new URL(input,origin);
  const sensitiveKey = /token|ticket|secret|password|credential|^(code|session|signature|api[_-]?key)$/iu;
  if (Array.from(url.searchParams.keys()).some(key => sensitiveKey.test(key)) ||
      /(?:^|\/)(?:oauth2?|callback)(?:\/|$)/iu.test(url.pathname) ||
      /(?:^#|[?&;])(?:access_token|id_token|refresh_token|token|code|state|session_state|ticket)=/iu.test(url.hash)) return;
  const path = url.href.slice(url.origin.length);
  if (url.origin === origin && !url.username && !url.password && validUIPath(path,origin)) return path;
}

export const uiProject = uiShape.superRefine((project, ctx) => {
  type Path = (string | number)[];
  const issue = (path: Path, message: string) => ctx.addIssue({code:"custom", path, message});
  function index<T extends {id:string}>(items: T[], path: Path) {
    const map = new Map<string,T>();
    items.forEach((item,i) => {
      if (map.has(item.id)) issue([...path,i,"id"], "Duplicate ID");
      map.set(item.id,item);
    });
    return map;
  }
  project.profiles.forEach((profile,index) => {
    if ((profile.authMode ?? "saved") === "saved" && !profile.storageState) issue(["profiles",index,"storageState"],"Saved sign-in requires a session file");
    if (profile.authMode === "form" && (!profile.form || !profile.form.page.startsWith("/") || !targetPath(profile.form.page,project.environment.baseURL)))
      issue(["profiles",index,"form"],"Form sign-in requires a same-origin page and credential references");
  });
  const base = project.environment.baseURL;
  if (!validOrigin(project.environment.baseURL)) {
    issue(["environment","baseURL"], "Expected an HTTPS origin or HTTP loopback origin");
  }
  const profiles = index(project.profiles, ["profiles"]);
  const screens = index(project.screens, ["screens"]);
  const fixtures = index(project.fixtures, ["fixtures"]);
  const scenarios = index(project.scenarios, ["scenarios"]);
  function checkPath(value:string, field:Path) {
    if (!validUIPath(value,base)) issue(field, "Expected a same-origin path");
  }
  project.screens.forEach((s,i) => {
    const path = ["screens",i];
    const containers = index(s.containers,[...path,"containers"]);
    const elements = index(s.elements,[...path,"elements"]);
    s.elements.forEach((e,j) => {
      if (!containers.has(e.within)) issue([...path,"elements",j,"within"], "Unknown container");
    });
    for (const field of ["identity","ready","object","context","objectContext"] as const) {
      if (s[field] && !elements.has(s[field]!)) issue([...path,field], "Unknown screen element");
    }
  });
  project.fixtures.forEach((f,i) => {
    const path = ["fixtures",i];
    checkPath(f.path,[...path,"path"]);
    const s = screens.get(f.screen);
    if (!s) return issue([...path,"screen"], "Unknown screen");
    if (f.scope === "page" ? Boolean(s.object || f.objectText || s.objectContext) : !s.object || !f.objectText)
      return issue([...path,"screen"], "Item checks need a visible object binding and page checks must omit it");
    if (Boolean(s.context) !== Boolean(f.contextText)) issue([...path,"contextText"], "Context locator and expected context must be paired");
    const values = new Map<string,string>();
    if (s.object && f.objectText) values.set(s.object,f.objectText);
    if (s.context && f.contextText) {
      if (s.context === s.object && f.contextText !== f.objectText) issue([...path,"contextText"], "Conflicts with expected object");
      values.set(s.context,f.contextText);
    }
    f.preconditions.forEach((p,j) => {
      if (!s.elements.some(e => e.id === p.element)) issue([...path,"preconditions",j,"element"], "Unknown element");
      if (values.has(p.element) && values.get(p.element) !== p.equals) issue([...path,"preconditions",j,"equals"], "Conflicting precondition");
      values.set(p.element,p.equals);
    });
  });
  project.scenarios.forEach((r,i) => {
    const path = ["scenarios",i];
    if (!profiles.has(r.profile)) issue([...path,"profile"], "Unknown profile");
    const f = fixtures.get(r.fixture);
    if (!f) return issue([...path,"fixture"], "Unknown fixture");
    const s = screens.get(f.screen);
    if (!s) return;
    if (r.steps?.length) {
      if (f.scope === "page") issue([...path,"steps"], "Ordered prerequisite visits require an item check");
      if (!f.contextText || !s.context) issue([...path,"fixture"], "Missing active context binding");
      if (r.steps.some(step => step.binding === "fixtureContext") && !s.objectContext)
        issue([...path,"fixture"], "Applying a workspace-wide condition requires the object's workspace binding");
      const bindings = [s.identity,s.context,s.object,...(s.objectContext ? [s.objectContext] : [])];
      if (new Set(bindings).size !== bindings.length)
        issue([...path,"fixture"], "Use separate elements for identity, active context, object and any declared ownership");
    }
    if (s.objectContext && !f.contextText) issue([...path,"fixture"], "Missing expected object context");
    index(r.steps ?? [],[...path,"steps"]);
    r.steps?.forEach((step,j) => {
      const field = [...path,"steps",j];
      checkPath(step.path,[...field,"path"]);
      if (step.profile && !profiles.has(step.profile)) issue([...field,"profile"], "Unknown verification profile");
      const source = screens.get(step.screen);
      if (!source) return issue([...field,"screen"], "Unknown prerequisite screen");
      if (!source.context || (step.binding === "fixtureObject" && !source.object))
        issue([...field,"binding"], "Missing screen context or object binding");
      const bindings = [source.identity,source.context,...(step.binding === "fixtureObject" ? [source.object] : [])];
      if (new Set(bindings).size !== bindings.length)
        issue([...field,"binding"], "Identity, context and object must have separate evidence");
      const expected = new Map<string,string>();
      if (source.context && f.contextText) expected.set(source.context,f.contextText);
      if (step.binding === "fixtureObject" && source.object && f.objectText) expected.set(source.object,f.objectText);
      const account = profiles.get(step.profile ?? r.profile);
      if (account) expected.set(source.identity,account.expectedIdentity);
      step.assertions.forEach((a,k) => {
        if (!source.elements.some(e => e.id === a.element)) issue([...field,"assertions",k,"element"], "Unknown step element");
        if (expected.has(a.element) && expected.get(a.element) !== a.equals)
          issue([...field,"assertions",k,"equals"], "Conflicting step expectation");
        expected.set(a.element,a.equals);
      });
    });
    const seen = new Map<string,Set<string>>();
    const requiredText = new Map(f.preconditions.map(p => [p.element,p.equals]));
    if (s.object && f.objectText) requiredText.set(s.object,f.objectText);
    if (s.objectContext && f.contextText) requiredText.set(s.objectContext,f.contextText);
    if (s.context && f.contextText) requiredText.set(s.context,f.contextText);
    const profile = profiles.get(r.profile);
    if (profile) {
      if (requiredText.has(s.identity) && requiredText.get(s.identity) !== profile.expectedIdentity)
        issue([...path,"profile"], "Identity conflicts with fixture prerequisite");
      requiredText.set(s.identity,profile.expectedIdentity);
    }
    const knownElements = new Set(s.elements.map(e => e.id));
    r.assertions.forEach((a,j) => {
      const field = [...path,"assertions",j];
      if (!knownElements.has(a.element)) issue([...field,"element"], "Unknown element");
      if (a.check === "tooltip" && !knownElements.has(a.tooltip)) issue([...field,"tooltip"], "Unknown tooltip element");
      if (["absent","hidden","notVisible"].includes(a.check) && (a.element === s.ready || requiredText.has(a.element)))
        issue([...field,"check"], "Contradicts a visible prerequisite");
      if (a.check === "text" && requiredText.has(a.element) && requiredText.get(a.element) !== a.equals)
        issue([...field,"equals"], "Contradicts expected prerequisite text");
      const previous = seen.get(a.element) ?? new Set<string>();
      const exclusive = ["absent","hidden","notVisible"];
      if (previous.has(a.check) || (previous.size && (exclusive.includes(a.check) || exclusive.some(x => previous.has(x)))) ||
          (a.check === "enabled" && previous.has("disabled")) || (a.check === "disabled" && previous.has("enabled"))) {
        issue([...field,"check"], "Duplicate or contradictory observation");
      }
      previous.add(a.check);
      seen.set(a.element,previous);
    });
  });
  const selected = new Set<string>();
  project.suite.forEach((key,i) => {
    if (!scenarios.has(key)) issue(["suite",i], "Unknown scenario");
    if (selected.has(key)) issue(["suite",i], "Duplicate scenario selection");
    selected.add(key);
  });
});

export function observationPlan(project: UIProject) {
  return project.suite.map(id => {
    const r = project.scenarios.find(s => s.id === id)!;
    const profile = project.profiles.find(p => p.id === r.profile)!;
    const f = project.fixtures.find(f => f.id === r.fixture)!;
    const s = project.screens.find(s => s.id === f.screen)!;
    const prerequisites = [
      {layer:"identity", element:s.identity, equals:profile.expectedIdentity},
      {layer:"ready", element:s.ready, equals:s.readyText},
      ...(s.object ? [{layer:"object", element:s.object, equals:f.objectText!}] : []),
      ...(s.context ? [{layer:"context",element:s.context,equals:f.contextText!}] : []),
      ...(s.objectContext ? [{layer:"objectContext",element:s.objectContext,equals:f.contextText!}] : []),
      ...f.preconditions.map((p,i) => ({ layer:"precondition." + (i+1), ...p })),
    ];
    const rule: Rule = {id, subject:r.profile, operation:r.operation, required:["ui"], expect:{}};
    const steps = (r.steps ?? []).map(step => {
      const verifier = project.profiles.find(p => p.id === (step.profile ?? r.profile))!;
      const source = project.screens.find(s => s.id === step.screen)!;
      const guards = [
        {layer:"identity",element:source.identity,equals:verifier.expectedIdentity},
        {layer:"ready",element:source.ready,equals:source.readyText},
        {layer:"context",element:source.context!,equals:f.contextText!},
        ...(step.binding === "fixtureObject" ? [{layer:"object",element:source.object!,equals:f.objectText}] : []),
      ];
      return {...step,profile:verifier.id,expectedContext:f.contextText!,
        expectedObject:step.binding === "fixtureObject" ? f.objectText : undefined,guards};
    });
    return {caseId:id, mode:r.mode, steps, rule,presentation:r.presentation, expectedSubject:profile.expectedIdentity, missing:[],
      fixture:f.id, screen:s.id, prerequisites, assertions:r.assertions,
      unmapped:[...prerequisites.map(p => p.element),...r.assertions.map(a => a.element)].filter(e => !s.elements.some(mapped => mapped.id === e))};
  });
}
export type UIPlan = ReturnType<typeof observationPlan>[number];

