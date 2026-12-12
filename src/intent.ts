import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { isAlias, parseDocument, visit } from "yaml";
import { z } from "zod";
import { id } from "./core.js";
import { credentialRefs, loginBindings, loginTimeout, targetPath, uiShape, validOrigin, type UIProject } from "./ui-project.js";

const required = z.string().trim().min(1);
const signIn = z.enum(["manual","saved","form"]);
const expectation = z.enum(["visible-enabled","visible-disabled","not-visible"]);
const target = z.strictObject({id,page:required,control:required});
export const intentSchema = z.strictObject({
  version:z.literal(1),
  name:required,
  application:z.strictObject({url:required,sign_in:signIn.optional(),ignore_https_errors:z.boolean().optional()}),
  login:z.strictObject({page:required,timeout_ms:loginTimeout.optional()}).optional(),
  accounts:z.record(id,z.strictObject({identity:required,sign_in:signIn.optional(),credentials:credentialRefs.optional()})),
  workspaces:z.record(id,z.strictObject({name:required})).optional(),
  checks:z.array(z.strictObject({id,description:required,accounts:z.array(id).min(1),
    page:required.optional(),control:required.optional(),targets:z.array(target).min(1).optional(),
    workspace:required.nullable().optional(),workspace_ref:id.optional(),item:required.optional(),expect:expectation})).min(1),
});
type IntentInput = z.infer<typeof intentSchema>;
export type IntentCheck = {
  id:string; checkId:string; targetId?:string; description:string; account:string;
  page:string; control:string; item?:string; workspace:string|null; expect:z.infer<typeof expectation>;
};
export type Intent = Omit<IntentInput,"checks"> & {checks:IntentCheck[]; sourceCheckCount:number};

export const intentName = "checks.yaml";
export const mappingName = "checks-mappings.json";
export const intentTemplate = `# yaml-language-server: $schema=${new URL("../schemas/checks-v1.json",import.meta.url).href}
# Describe what should happen. AccessCheck will ask you to select the UI later.
version: 1
name: Document permissions  # A name for this project.

application:
  url: https://app.example.test  # Replace with the site origin from the address bar.
  sign_in: manual  # manual (default), saved (reuse a session file), or form (unattended login).
  # Keep false for sites with trusted HTTPS certificates.
  # For a test site your team approves using with an untrusted certificate, set true.
  ignore_https_errors: false

accounts:
  reader:  # A label you choose, separate from the application role and signed-in identity.
    identity: Morgan Vale  # Visible signed-in name or account ID shown by the app.
    # sign_in: saved  # Optional account override. Use only if saved sign-in works.

checks:
  - id: reader-cannot-create  # Unique label for this check.
    description: Readers cannot create documents  # What this check protects.
    accounts: [reader]  # Choose labels from accounts above. Use [reader] or [reader, operator].
    page: /documents  # Address path from the browser, including any needed query.
    workspace: null  # null means no workspace requirement. Otherwise give the visible name.
    control: Create document  # Describe the control as it appears on the page.
    expect: visible-disabled  # The visible control is disabled.
    # visible-enabled: the control is visible and enabled.
    # not-visible: the control is hidden or absent after prerequisites pass.

# For unattended form sign-in, replace application and accounts with these
# sections, and add login at the root. Keep the checks above.
# application:
#   url: https://app.example.test
#   sign_in: form
#   ignore_https_errors: false
# login:
#   page: /sign-in
#   timeout_ms: 30000  # Optional login stage limit. Range 1 to 120000 ms.
# accounts:
#   reader:
#     identity: Morgan Vale
#     credentials:
#       username_env: AC_READER_USERNAME  # Variable names, never credential values.
#       password_env: AC_READER_PASSWORD
#
# Set the values in your environment or in credentials.env next to this file.
# Keep credentials.env private. Values already in the environment take precedence.
# Setup can create the file with the names above. Use quotes around values with # or spaces.
#
# A check uses page + control or targets, never both.
# Accounts, workspace and expect apply to every target.
# Targets are independent page observations.
# To reuse a named workspace, define workspaces above checks:
# workspaces:
#   library_team:
#     name: Field notes
# Then use workspace_ref: library_team instead of workspace.
#
# Add this item under checks to use more than one target:
#   - id: cannot-archive
#     description: Readers see disabled archive controls
#     accounts: [reader]
#     workspace: null
#     expect: visible-disabled
#     targets:
#       - id: journals
#         page: /library/journals
#         control: Archive journal
#       - id: guides
#         page: /library/guides
#         control: Archive guide
`;

export const isIntentFile = (path:string) => [".yaml",".yml"].includes(extname(path).toLowerCase());
const key = (parts:unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const sessionKey = (intent:Intent,account:string) =>
  key([intent.application.url,account,intent.accounts[account]!.identity]);
export const scopeKey = (intent:Intent,check:IntentCheck) =>
  key([sessionKey(intent,check.account),check.page,check.workspace,check.item]);
export const bindingKey = (intent:Intent,check:IntentCheck) =>
  key([scopeKey(intent,check),check.control]);
export const workspaceBindingKey = (intent:Intent,check:IntentCheck) =>
  key([sessionKey(intent,check.account),check.page,check.item,check.control]);
export const expectations = {"visible-enabled":"enabled","visible-disabled":"disabled","not-visible":"notVisible"} as const;
export const expectedLabels = {"visible-enabled":"visible and enabled","visible-disabled":"visible but disabled","not-visible":"hidden or absent"} as const;

const screen = uiShape.shape.screens.element;
const binding = z.strictObject({key:required,scope:required,identityScope:required.optional(),workspaceBinding:required.optional(),blocked:z.literal("workspace").optional(),readyText:required.optional(),containers:z.array(screen.shape.containers.element),
  elements:z.array(screen.shape.elements.element)});
const mappingSchema = z.strictObject({version:z.literal(1),bindings:z.record(id,binding),sessions:z.record(z.string(),required),loginForms:z.record(z.string(),loginBindings).optional()});
export type IntentMappings = z.infer<typeof mappingSchema>;
export async function readMappings(path:string) {
  const snapshot = await readFile(join(dirname(path),mappingName),"utf8").catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  const mappings = snapshot === undefined ? {version:1 as const,bindings:{},sessions:{}} : mappingSchema.parse(JSON.parse(snapshot));
  return {snapshot,mappings:mappings as IntentMappings};
}

export async function readIntent(path:string):Promise<Intent> {
  const doc = parseDocument(await readFile(path,"utf8"),{version:"1.2",schema:"core",uniqueKeys:true});
  if (doc.errors.length || doc.warnings.length)
    throw Error((doc.errors[0] ?? doc.warnings[0])!.message.split("\n")[0]!.replace(/:$/u,"")+". Edit the YAML and validate again.");
  visit(doc,(_,node) => {
    if (isAlias(node) || node && "tag" in Object(node) && (node as {tag?:string}).tag)
      throw Error("YAML aliases and explicit tags are unsupported. Write the values directly.");
  });
  const input:unknown = doc.toJS({maxAliasCount:0});
  const rawChecks = (input as {checks?:unknown} | null)?.checks;
  if (Array.isArray(rawChecks)) {
    for (const [index,entry] of rawChecks.entries()) {
      if (!entry || typeof entry !== "object") continue;
      const label = typeof entry.id === "string" ? entry.id : index+1;
      if (Object.hasOwn(entry,"account")) {
        const account = id.safeParse(entry.account);
        throw Error(account.success ?
          `Check ${label}: replace account: ${account.data} with accounts: [${account.data}]. If accounts already exists, keep only the array.` :
          `Check ${label}: remove account and use accounts: [reader], even for one account.`);
      }
      if (!Array.isArray(entry.accounts))
        throw Error(`Check ${label}: use accounts: [reader], even for one account. Choose labels defined under accounts.`);
      if (!entry.accounts.length)
        throw Error(`Check ${label}: accounts cannot be empty. Choose at least one account defined above.`);
    }
  }
  const result = intentSchema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    const index = issue.path[0] === "checks" && typeof issue.path[1] === "number" ? issue.path[1] : undefined;
    const checks = (input as {checks?:{id?:unknown}[]} | null)?.checks;
    const check = index === undefined ? undefined : checks?.[index]?.id;
    const field = index === undefined ? issue.path.join(".") : `Check ${typeof check === "string" ? check : index+1}, ${issue.path.slice(2).join(".") || "entry"}`;
    throw Error(`${field || "Intent"}: ${issue.message}. Edit the YAML and validate again.`);
  }
  const intent = result.data;
  if (!validOrigin(intent.application.url)) throw Error("application.url must be an HTTPS origin or an HTTP loopback origin. Put the page path in the check.");
  if (!Object.keys(intent.accounts).length) throw Error("Define at least one account under accounts.");
  if (intent.login) {
    const page = intent.login.page.startsWith("/") && targetPath(intent.login.page,intent.application.url);
    if (!page) throw Error("login.page must be a same-origin path without sign-in data.");
    intent.login.page = page;
  }
  for (const [label,account] of Object.entries(intent.accounts)) {
    if ((account.sign_in ?? intent.application.sign_in) !== "form") continue;
    if (!intent.login) throw Error(`Account ${label} uses form sign-in. Set login.page.`);
    if (!account.credentials) throw Error(`Account ${label} uses form sign-in. Set credentials.username_env and credentials.password_env.`);
  }
  const ids = new Set<string>();
  const cases:IntentCheck[] = [];
  const caseIds = new Set<string>();
  for (const check of intent.checks) {
    if (ids.has(check.id)) throw Error(`Duplicate check ID ${check.id}. Give each check a unique id.`);
    ids.add(check.id);
    const invalid = (message:string):never => { throw Error(`Check ${check.id}: ${message}`); };
    const accounts = check.accounts;
    if (new Set(accounts).size !== accounts.length) invalid("Remove duplicate account labels from accounts.");
    for (const account of accounts)
      if (!Object.hasOwn(intent.accounts,account))
        invalid(`account ${account} is not defined. Available accounts: ${Object.keys(intent.accounts).join(", ")}.`);

    if ((check.workspace !== undefined) === Boolean(check.workspace_ref))
      invalid("Specify either workspace (a name or null) or workspace_ref.");
    let workspace = check.workspace ?? null;
    if (check.workspace_ref) {
      const definitions = intent.workspaces ?? {};
      if (!Object.hasOwn(definitions,check.workspace_ref)) invalid(`Unknown workspace_ref ${check.workspace_ref}. Define it under workspaces.`);
      workspace = definitions[check.workspace_ref]!.name;
    }

    if (check.targets ? check.page || check.control || check.item : !check.page || !check.control)
      invalid("Specify page and control (with optional item), or a targets list.");
    const targets = check.targets ?? [{id:undefined,page:check.page!,control:check.control!}];
    if (new Set(targets.map(t => t.id)).size !== targets.length) invalid("Give each target a unique id within the check.");
    for (const t of targets) {
      const page = t.page.startsWith("/") && targetPath(t.page,intent.application.url);
      if (!page) throw Error(`Check ${check.id}${t.id ? ", target "+t.id : ""}, page must be a same-site path free of sign-in data. Copy the prepared page path from the browser.`);
      for (const account of accounts) {
        const caseId = [check.id,account,t.id ?? "page"].map(part => part.length+"-"+part).join(".");
        if (caseIds.has(caseId)) invalid(`Case ID ${caseId} is already in use. Rename the check.`);
        caseIds.add(caseId);
        cases.push({id:caseId,checkId:check.id,targetId:t.id,description:check.description,account,page,
          control:t.control,item:check.item,workspace,expect:check.expect});
      }
    }
  }
  return {...intent,checks:cases,sourceCheckCount:intent.checks.length};
}

export function intentSummary(intent:Intent) {
  const count = (n:number,singular:string,plural:string) => `${n} ${n === 1 ? singular : plural}`;
  return [count(Object.keys(intent.accounts).length,"account","accounts"),count(intent.sourceCheckCount,"check","checks"),
    count(intent.checks.length,"executable case","executable cases")].join(", ")+".";
}

export const loginKey = (intent:Intent) => key([intent.application.url,intent.login?.page]);

export function intentProfile(intent:Intent,mappings:IntentMappings,account:string):UIProject["profiles"][number] {
  const {identity,sign_in,credentials} = intent.accounts[account]!;
  const authMode = sign_in ?? intent.application.sign_in ?? "manual";
  return {id:account,expectedIdentity:identity,authMode,
    form:authMode === "form" && intent.login && credentials ?
      {page:intent.login.page,credentials,bindings:mappings.loginForms?.[loginKey(intent)],timeoutMs:intent.login.timeout_ms} : undefined,
    storageState:mappings.sessions[sessionKey(intent,account)]};
}
export function intentEnvironment(intent:Intent):UIProject["environment"] {
  return {id:"yaml-intent",target:"browser-observation",baseURL:intent.application.url,timeoutMs:3000,ignoreHTTPSErrors:intent.application.ignore_https_errors ?? false};
}
export function caseBinding(intent:Intent,mappings:IntentMappings,check:IntentCheck) {
  const match = bindingKey(intent,check);
  for (const id of [check.id,check.checkId]) {
    const mapped = Object.hasOwn(mappings.bindings,id) ? mappings.bindings[id] : undefined;
    if (mapped?.key === match) return mapped;
  }
}
export function workspaceBinding(intent:Intent,mappings:IntentMappings,check:IntentCheck) {
  const prior = Object.hasOwn(mappings.bindings,check.id) ? mappings.bindings[check.id] : undefined;
  return prior?.workspaceBinding === workspaceBindingKey(intent,check) ? prior : undefined;
}
export function mappingReady(intent:Intent,mappings:IntentMappings,check:IntentCheck) {
  const mapped = caseBinding(intent,mappings,check);
  return mapped !== undefined &&
    ["identity","ready","control",...(check.workspace === null ? [] : ["context"]),...(check.item ? ["object"] : [])]
      .every(id => mapped.elements.some(e => e.id === id));
}

export async function compileIntent(path:string):Promise<UIProject> {
  const intent = await readIntent(path);
  const {mappings} = await readMappings(path);
  return intentProject(intent,mappings);
}

export function intentProject(intent:Intent,mappings:IntentMappings):UIProject {
  const ids = [...new Set(intent.checks.map(c => c.account))];
  return {
    schemaVersion:3,environment:intentEnvironment(intent),
    profiles:ids.map(account => intentProfile(intent,mappings,account)),
    screens:intent.checks.map(c => {
      const {containers,elements,readyText} = caseBinding(intent,mappings,c) ?? workspaceBinding(intent,mappings,c) ?? {containers:[],elements:[]};
      return {id:c.id,containers,elements,identity:"identity",ready:"ready",readyText,
        object:c.item ? "object" : undefined,context:c.workspace === null ? undefined : "context"};
    }),
    fixtures:intent.checks.map(c => ({id:c.id,screen:c.id,path:c.page,scope:c.item ? undefined : "page",
      objectText:c.item,contextText:c.workspace ?? undefined,preconditions:[]})),
    scenarios:intent.checks.map(c => ({id:c.id,mode:"observe",profile:c.account,fixture:c.id,
      operation:c.id,presentation:{description:c.description,target:c.targetId ?? new URL(c.page,intent.application.url).pathname,control:c.control},assertions:[{element:"control",check:expectations[c.expect]}]})),
    suite:intent.checks.map(c => c.id),
  };
}
