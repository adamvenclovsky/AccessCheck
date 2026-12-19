import { LiveSessions } from "./live-sessions.js";
import { missingLoginMapping, unavailableLoginCredentials } from "./form-login.js";
import { Back, Cancelled, Prompts, terminalIO, type TerminalSession } from "./onboard-input.js";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { observationPlan, type Assertion, type LocatorSpec, type Screen, type UIPlan, type UIProject } from "./ui-project.js";
import type { Observation, Outcome } from "./evaluation.js";

type UITrace = {
  startedAt:string;
  sampledAt:string;
  millisecondsSinceNavigation:number;
  samples:number;
  matches?:number;
  containerMatches?:number;
  control?:{
    playwrightEnabled:boolean;
    htmlDisabledAttribute:boolean;
    matchesNativeDisabled:boolean;
    ariaDisabled:boolean;
    ancestorAriaDisabled:boolean;
    pointerEventsNone:boolean;
    documentTimeMs:number;
  };
};

export interface UIResult {
  layer: string;
  group: "prerequisite" | "permission" | "scope";
  outcome: Outcome;
  expected: string;
  observed?: string;
  observedAt?: string;
  trace?:UITrace;
  step?: Pick<UIPlan["steps"][number], "id" | "purpose" | "profile" | "screen" | "binding" | "expectedContext" | "expectedObject">;
  reason: string;
  diagnostic?: { code: string; detail?: string; profile: string; element: string };
}
export function locate(parent: Page | Locator, spec: LocatorSpec, page:Page):Locator {
  switch (spec.by) {
    case "role": return parent.getByRole(spec.role, { name:spec.name, exact:true, includeHidden:true });
    case "label": return parent.getByLabel(spec.label, {exact:true});
    case "testId": return parent.getByTestId(spec.testId);
    case "markup": {
      const quote = (value:string) => '"' + Array.from(value,c => "\\"+c.codePointAt(0)!.toString(16)+" ").join("") + '"';
      const attr = spec.attribute;
      let found = parent.locator("css:light="+spec.tag+(attr ? "["+attr.name+(attr.name === "class" ? "~=" : "=")+quote(attr.value)+"]" : ""));
      if (spec.text) {
        const words = spec.text.trim().split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&"));
        found = found.filter({hasText:new RegExp("^\\s*"+words.join("\\s+")+"\\s*$","u")});
      }
      if (spec.contains) found = found.filter({has:page.getByText(spec.contains,{exact:true}).filter({visible:true})});
      return found;
    }
  }
}
export class Unavailable extends Error {
  constructor(message:string, readonly code = "read_unavailable", readonly detail?:string) { super(message); }
}
export type VerificationContext = "original login context" | "fresh restored context" | "manual sign-in window" | "automatic form sign-in";
type IdentityStatus = "not evaluated" | "verified" | "failed";

export function diagnosticURL(value:string) {
  if (value === "about:blank") return value;
  if (!URL.canParse(value)) return "unavailable";
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") return "unavailable";
  const path = url.pathname.split("/").map((part,index,parts) =>
    /^(token|access[_-]token|refresh[_-]token|password|credential|secret|session|code|ticket|reset|magic-link)$/iu.test(parts[index-1] ?? "") ||
    /[=;]|%3d|%3b/iu.test(part) || part.length >= 24 ? "[redacted]" : part).join("/");
  return url.origin+path+(url.search ? "?[redacted]" : "")+(url.hash ? "#[redacted]" : "");
}

export function visitDetail(requested:string, observed:string, context:VerificationContext, prerequisite:string,
  identity:IdentityStatus) {
  return `Requested page ${diagnosticURL(requested)}. Final observed page ${diagnosticURL(observed)}. `+
    `Context ${context}. Prerequisite ${prerequisite}. Identity ${identity}.`;
}

export function navigationProblem(error:unknown,page:Page,url:string,context:VerificationContext) {
  const message = error instanceof Error ? error.message : "";
  const browserCode = message.match(/net::(ERR_[A-Z0-9_]+)/u)?.[1];
  let code = "page_unavailable";
  let reason = "The page could not be opened";
  if (page.isClosed() || page.context().browser()?.isConnected() === false ||
      /target page, context or browser has been closed|page crashed/iu.test(message)) {
    code = "window_closed";
    reason = "The browser page closed";
  } else if (browserCode?.startsWith("ERR_CERT_") || browserCode === "ERR_SSL_PINNED_KEY_NOT_IN_CERT_CHAIN") {
    code = "certificate_error";
    reason = "Chromium rejected the HTTPS certificate";
  } else if (browserCode && ["ERR_NAME_NOT_RESOLVED","ERR_NAME_RESOLUTION_FAILED","ERR_DNS_TIMED_OUT","ERR_DNS_SERVER_FAILED"].includes(browserCode)) {
    code = "dns_error";
    reason = "Chromium could not resolve the site name";
  } else if (browserCode === "ERR_CONNECTION_TIMED_OUT" || browserCode === "ERR_TIMED_OUT" ||
      error instanceof Error && error.name === "TimeoutError") {
    code = "navigation_timeout";
    reason = "The page did not load before the deadline";
  } else if (browserCode?.startsWith("ERR_CONNECTION_") || browserCode === "ERR_INTERNET_DISCONNECTED" || browserCode === "ERR_ADDRESS_UNREACHABLE") {
    code = "connection_error";
    reason = "Chromium could not connect to the site";
  }
  if (browserCode) reason += " ("+browserCode+")";
  const detail = visitDetail(url,page.url(),context,reason,"not evaluated")+(code === "certificate_error" ?
    " Verify the certificate or enable the approved HTTPS exception for this project." : "");
  return new Unavailable(reason,code,detail);
}

export const isPageFailure = (code:string) =>
  ["certificate_error","dns_error","connection_error","navigation_timeout","window_closed","fragment_changed","page_redirected","login_redirect","page_unavailable","session_rejected","session_unavailable","browser_unavailable"].includes(code);
export function fragmentOnly(requested:string, observed:string) {
  return requested !== observed && requested.split("#",1)[0] === observed.split("#",1)[0];
}

function samePage(requested:string, observed:string) {
  const a = new URL(requested), b = new URL(observed);
  // URL parsing handles host case, default ports and dot segments. Empty query
  // delimiters are equivalent. Keep path, nonempty query and fragment significant.
  return a.origin === b.origin && a.username === b.username && a.password === b.password &&
    a.pathname === b.pathname && a.search === b.search && a.hash === b.hash &&
    a.href.includes("#") === b.href.includes("#");
}

export async function checkPage(page:Page, url:string, context:VerificationContext, identity:IdentityStatus, settling = false) {
  if (samePage(url,page.url())) return;
  await page.waitForLoadState("domcontentloaded",{timeout:500}).catch(() => {});
  if (settling && fragmentOnly(url,page.url())) {
    // Give a transient client-side fragment one bounded chance to return to the prepared address.
    await page.waitForURL(candidate => samePage(url,candidate.href),{timeout:400,waitUntil:"commit"}).catch(() => {});
  }
  const observed = page.url();
  if (samePage(url,observed)) return;
  const signInLabel = /\b(?:sign[ -]?in|log[ -]?in)\b/iu;
  const [password,signInLabelVisible] = await Promise.all([
    page.locator('input[type="password"]:visible').first().isVisible().catch(() => false),
    page.getByRole("heading",{name:signInLabel}).or(page.getByRole("button",{name:signInLabel}))
      .filter({visible:true}).first().isVisible().catch(() => false),
  ]);
  const final = page.url();
  if (samePage(url,final)) return;
  const login = final === observed && password && signInLabelVisible;
  const requested = new URL(url), landed = new URL(final);
  const changed = [
    requested.origin !== landed.origin && "origin",
    requested.pathname !== landed.pathname && "path",
    requested.search !== landed.search && "query",
    (requested.hash !== landed.hash || requested.href.includes("#") !== landed.href.includes("#")) && "fragment",
    (requested.username !== landed.username || requested.password !== landed.password) && "URL credentials",
  ].filter(Boolean);
  const fragment = fragmentOnly(url,final);
  const reason = login ? "Prepared page redirected to a visible sign-in prompt" : fragment ? "Only the part after # changed. It may select a tab, anchor or application screen" : "Navigation left the prepared page";
  throw new Unavailable(reason,login ? "login_redirect" : fragment ? "fragment_changed" : "page_redirected",
    visitDetail(url,final,context,reason,identity)+` Changed URL components ${changed.join(", ")}.`);
}

export const browserLaunchTimeout = 30000;
export function launchUI(headless = true) {
  return chromium.launch({headless, executablePath:process.env.ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH,timeout:browserLaunchTimeout});
}
export async function navigate(page:Page,url:string,context:VerificationContext,
  options:{waitUntil:"commit"|"domcontentloaded";timeout:number} = {waitUntil:"domcontentloaded",timeout:15000}) {
  let response;
  try {
    response = await page.goto(url,options);
    // A login tab already on the target document can take the same-document
    // navigation path for a fragment URL and return no HTTP response.
    if (!response && samePage(url,page.url())) response = await page.reload(options);
  } catch (error) {
    throw navigationProblem(error,page,url,context);
  }
  const status = response?.status();
  if (status === 401 || status === 403) {
    const reason = "Prepared page returned HTTP "+status;
    throw new Unavailable(reason,status === 401 ? "session_rejected" : "page_unavailable",
      visitDetail(url,page.url(),context,reason,"not evaluated"));
  }
  await checkPage(page,url,context,"not evaluated",true);
  if (!response?.ok()) {
    const reason = "Prepared page returned HTTP "+(status ?? "unknown");
    throw new Unavailable(reason,"page_unavailable",visitDetail(url,page.url(),context,reason,"not evaluated"));
  }
}
export function browserContext(browser:Browser, environment:UIProject["environment"], storageState?:string) {
  return browser.newContext({storageState, ignoreHTTPSErrors:environment.ignoreHTTPSErrors});
}
type Reading = {matches:boolean; observed:string; code?:string};
type ScreenReader = ReturnType<typeof reader>;
export async function inspectContainer(page:Page, spec:LocatorSpec) {
  const found = locate(page,spec,page);
  const count = await found.count();
  return {count, found:count === 1 ? found : undefined};
}
export function reader(page: Page, screen: Screen, expectedIdentity: string) {
  return async (name:string,trace?:UITrace) => {
    const element = screen.elements.find(e => e.id === name);
    if (!element) throw new Unavailable("Missing UI mapping for "+name,"mapping_missing");
    const container = screen.containers.find(c => c.id === element.within);
    if (!container) throw new Unavailable("Missing container mapping for "+name,"mapping_missing");
    const {count:scopes, found:scope} = await inspectContainer(page,container.locator);
    if (trace) trace.containerMatches = scopes;
    if (!scope) throw new Unavailable("Container has "+scopes+" matches. Choose a unique container.",
      scopes ? "container_ambiguous" : "container_missing");
    if (!await scope.isVisible()) throw new Unavailable("Container is hidden", "container_hidden");
    const spec = element.locator;
    const query = spec.by === "exactText"
      ? (typeof spec.text === "string" ? spec.text : expectedIdentity)
      : undefined;
    const found = spec.by === "exactText"
      ? scope.getByText(query!, {exact:true}).filter({visible:true})
      : locate(scope,spec,page);
    const count = await found.count();
    if (trace) trace.matches = count;
    if (count > 1) throw new Unavailable("Ambiguous element", "element_ambiguous", count+" matching elements. Narrow the container or locator.");
    if (count && query !== undefined) {
      const normalize = (s:string) => s.trim().replace(/\s+/gu," ");
      if (normalize(await found.innerText({timeout:1000})) !== normalize(query))
        throw new Unavailable("Rendered text differs from locator text");
    }
    return count ? found : undefined;
  };
}

async function checkElementType(found:Locator, check:Assertion["check"], timeout:number) {
  if (check === "enabled" || check === "disabled") {
    const control = await found.evaluate(e => e.matches("a[href],button,input:not([type=hidden]),select,textarea,option,optgroup,fieldset") ||
      ["button","link","checkbox","textbox","combobox","menuitem","radio","switch","tab","option"].includes(e.getAttribute("role") ?? ""),
      undefined,{timeout});
    if (!control) throw new Unavailable("Enabled state requires a supported control", "unsupported_element_type");
  }
  if (check === "value") {
    const supported = await found.evaluate(e => e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement ||
      (e instanceof HTMLInputElement && ["text","number","search","email","url","tel"].includes(e.type)), undefined, {timeout});
    if (!supported) throw new Unavailable("Unsupported or sensitive input type", "unsupported_element_type");
  }
}

async function sample(read:ScreenReader, assertion:Assertion, timeout:number, reportText:boolean,trace?:UITrace):Promise<Reading> {
  const found = await read(assertion.element,trace);
  const visible = found ? await found.isVisible() : false;
  const presence = visible ? "visible" : found ? "hidden" : "absent";
  switch (assertion.check) {
    case "absent": case "hidden": case "visible":
      return {matches:presence === assertion.check, observed:presence, code:presence};
    case "notVisible":
      return {matches:!visible, observed:presence, code:presence};
  }
  if (!found || !visible) return {matches:false, observed:presence, code:presence};
  await checkElementType(found,assertion.check,timeout);
  switch (assertion.check) {
    case "enabled": case "disabled": {
      const enabled = await found.isEnabled({timeout});
      if (trace) {
        trace.sampledAt = new Date().toISOString();
        const dom = await found.evaluate(element => ({
          htmlDisabledAttribute:element.hasAttribute("disabled"),
          matchesNativeDisabled:element.matches(":disabled"),
          ariaDisabled:element.getAttribute("aria-disabled") === "true",
          ancestorAriaDisabled:Boolean(element.parentElement?.closest('[aria-disabled="true"]')),
          pointerEventsNone:getComputedStyle(element).pointerEvents === "none",
          documentTimeMs:Math.round(performance.now()),
        }),undefined,{timeout}).catch(() => undefined);
        if (dom) trace.control = {playwrightEnabled:enabled,...dom};
      }
      const observed = enabled ? "enabled" : "disabled";
      return {matches:observed === assertion.check, observed};
    }
    case "tooltip": {
      await found.hover({timeout, force:true});
      const tip = await read(assertion.tooltip);
      if (!tip || !await tip.isVisible()) return {matches:false, observed:"tooltip unavailable"};
      const matches = (await tip.innerText({timeout})).trim() === assertion.equals;
      return {matches, observed:matches ? "matching tooltip" : "different tooltip"};
    }
    case "text": case "value": {
      const actual = assertion.check === "text" ? (await found.innerText({timeout})).trim() : await found.inputValue({timeout});
      const matches = actual === assertion.equals;
      return {matches, observed:reportText ? actual.slice(0,200) : matches ? "matching " + assertion.check : "different " + assertion.check,
        code:matches ? undefined : "text_mismatch"};
    }
  }
}

type ReadResult = Pick<UIResult,"outcome"|"observed"|"reason"|"trace"> & {code?:string; detail?:string};
async function waitForReading(page:Page, url:string, read:ScreenReader, a:Assertion, timeout:number,
  signal:AbortSignal, prerequisite:boolean, context:VerificationContext, identity:IdentityStatus,
  reportText = false, mappingOnly = false, navigationStarted?:number):Promise<ReadResult> {
  const started = Date.now();
  const end = started + timeout;
  // Enabled and disabled are observations at the verified page state. Repeating
  // only on disagreement would give a transient match the power to decide the case.
  const snapshot = !mappingOnly && (a.check === "enabled" || a.check === "disabled");
  let samples = 0;
  do {
    signal.throwIfAborted();
    await checkPage(page,url,context,identity);
    const now = Date.now();
    const trace: UITrace|undefined = navigationStarted === undefined ? undefined : {
      startedAt:new Date(started).toISOString(),sampledAt:new Date(now).toISOString(),
      millisecondsSinceNavigation:now-navigationStarted,samples:++samples,
    };
    let observed:Reading | undefined;
    let problem = new Unavailable("Observation could not be read");
    try {
      observed = mappingOnly ? await inspectMapping(read,a,Math.min(1000,timeout)) : await sample(read,a,Math.min(1000,timeout),reportText,trace);
    } catch (error) {
      if (error instanceof Unavailable) problem = error;
    }
    await checkPage(page,url,context,identity);
    if (trace) trace.millisecondsSinceNavigation = Date.parse(trace.sampledAt)-navigationStarted!;
    if (observed?.matches) return {outcome:"PASS",observed:observed.observed,reason:"Expectation verified",code:observed.code,trace};
    // Finish on the last full poll. A one-millisecond extra read can erase a
    // well-observed mismatch by timing out inside Playwright.
    if (snapshot || end - Date.now() <= 50) {
      if (!observed) return {outcome:"INCONCLUSIVE",reason:problem.message,code:problem.code,detail:problem.detail,trace};
      return {outcome:prerequisite ? "INCONCLUSIVE" : "FAIL", observed:observed.observed,
        code:observed.code, trace, reason:prerequisite ? "Prerequisite not established" : "Observed UI differs from expectation"};
    }
    await delay(50,undefined,{signal});
  } while (true);
}

async function inspectMapping(read:ScreenReader,a:Assertion,timeout:number):Promise<Reading> {
  const control = await read(a.element);
  const mayBeMissing = a.check === "absent" || a.check === "notVisible";
  if (!control) return {matches:mayBeMissing, observed:mayBeMissing
    ? "0 matches. Absence is permitted. Confirm the mapping under a profile that exposes it if available."
    : "0 matches. Check the element and container.", code:mayBeMissing ? "absence_unverified" : "absent"};
  if (a.check==="tooltip") {
    await control.hover({timeout,force:true});
    const tip = await read(a.tooltip);
    if (!tip || !await tip.isVisible()) return {matches:false,observed:"Tooltip mapping unavailable after hover",code:"tooltip_unavailable"};
  }
  await checkElementType(control,a.check,timeout);
  const visible = await control.isVisible();
  return {matches:true,observed:visible ? "1 match (visible)" : "1 match (hidden)",
    code:visible ? "element_resolved" : "element_hidden"};
}

type Guard = {layer:string; element:string; equals?:string};
type Entry = {row:UIResult; assertion:Assertion; guard:boolean};

function visitEntries(guards:Guard[], assertions:Assertion[], step?:UIResult["step"]):Entry[] {
  function entry(layer:string, assertion:Assertion, guard:boolean):Entry {
    const expected = [assertion.element,assertion.check,...("tooltip" in assertion ? [assertion.tooltip] : []),
      ...("equals" in assertion ? [assertion.equals] : [])].join(" ");
    return {assertion, guard, row:{layer:step ? "step."+step.id+"."+layer : layer,
      group:guard || step ? "prerequisite" : "permission",step,expected,
      outcome:"NOT_RUN",reason:"Prerequisites or execution incomplete"}};
  }
  return [...guards.map(g=>entry(g.layer,g.equals === undefined ? {element:g.element,check:"visible"} :
    {element:g.element,check:"text",equals:g.equals},true)),
    ...assertions.map((a,i)=>entry((step ? "condition." : "ui.")+(i+1),a,false))];
}

function visits(plan:UIPlan) {
  const preceding = plan.steps.map(({path,guards,assertions,...step})=>({
    profile:step.profile,screen:step.screen,path,entries:visitEntries(guards,assertions,step)
  }));
  const entries = visitEntries(plan.prerequisites,plan.assertions);
  for (const {row,assertion} of entries)
    if (plan.unmapped.includes(assertion.element)) row.reason = "Missing UI mapping for "+assertion.element;
  return [...preceding,{profile:plan.rule.subject,screen:plan.screen,path:undefined,entries}];
}

export async function identityVisibleOn(page:Page,url:string,screen:Screen,expected:string) {
  if (page.url() !== url) return false;
  try { return Boolean(await (await reader(page,screen,expected)(screen.identity))?.isVisible()); }
  catch { return false; }
}

export function identityVisit(project:UIProject, profile:string) {
  for (const plan of observationPlan(project)) {
    const visit = visits(plan).find(v => v.profile === profile);
    if (visit) return { screen:project.screens.find(s => s.id === visit.screen)!,
      path:visit.path ?? project.fixtures.find(f => f.id === plan.fixture)!.path };
  }
}

export async function verifyIdentity(page:Page, url:string, screen:Screen, expected:string, timeout:number, signal:AbortSignal,
  context:VerificationContext) {
  const result = await waitForReading(page,url,reader(page,screen,expected),
    {element:screen.identity,check:"text",equals:expected},timeout,signal,true,context,"not evaluated",true);
  if (result.outcome !== "PASS") {
    const evidence = result.code === "text_mismatch" ? ` Expected identity ${JSON.stringify(expected)}, observed ${JSON.stringify(result.observed)}.` : "";
    throw new Unavailable(result.reason,result.code,
      visitDetail(url,page.url(),context,"signed-in identity could not be verified","failed")+evidence+
      (result.detail ? " "+result.detail : ""));
  }
}

function withScope(rows:UIResult[]) {
  for (const layer of ["api","state"]) rows.push({layer,group:"scope",expected:"Outside scope",
    outcome:"NOT_APPLICABLE",reason:layer === "api" ? "Server-side authorization was not tested" : "Resulting state was not tested"});
  return rows;
}
export function observationResults(plan:UIPlan):UIResult[] {
  return withScope(visits(plan).flatMap(v=>v.entries.map(e=>e.row)));
}

export async function collectUI(project:UIProject, path:string, plans:UIPlan[],
  record:(obs:Observation)=>void, signal:AbortSignal, purpose:"observe"|"diagnose"="observe", borrowed?:LiveSessions,nonInteractive = false,
  progress?:(message:string)=>void, menuTerminal?:TerminalSession, cancelRun?:()=>void) {
  signal.throwIfAborted();
  let browser:Browser|undefined;
  const traceUI = purpose === "observe" && process.env.ACCESSCHECK_UI_TRACE === "1";
  const selected = new Set(plans.flatMap(plan => [plan.rule.subject,...plan.steps.map(s => s.profile)]));
  const manualAccounts = project.profiles.filter(profile => selected.has(profile.id) && profile.authMode === "manual");
  const needsManual = manualAccounts.length > 0;
  if (nonInteractive && needsManual)
    throw new Unavailable("Selected accounts use manual sign-in: "+manualAccounts.map(profile => profile.id).join(", ")+
      ". Use form or saved sign-in with --non-interactive.","manual_login_required");
  const ownedTerminal = needsManual && !borrowed && !menuTerminal && process.stdin.isTTY && process.stdout.isTTY ?
    terminalIO(signal,process.stderr) : undefined;
  const terminal = ownedTerminal ?? menuTerminal;
  const owned = needsManual && !borrowed && terminal ?
    new LiveSessions(new Prompts(terminal.io,terminal.signal),() => launchUI(false)) : undefined;
  const live = borrowed ?? owned;
  const formSessions = borrowed ?? new LiveSessions(signal,() => launchUI(),progress);
  const announcedSaved = new Set<string>();
  const announcedIdentity = new Set<string>();
  const checkingIdentity = new Set<string>();
  let runningChecks = false;
  const stop = () => { void browser?.close().catch(() => {}); };
  signal.addEventListener("abort",stop,{once:true});
  try {
    signal.throwIfAborted();
    for (const plan of plans) {
      signal.throwIfAborted();
      const interruptions:NonNullable<Observation["interruptions"]> = [];
      const completed = new Map<string,UIResult>();
      for (let attempt = 0; attempt < 2; attempt++) {
        let repeat = false;
        const sequence = visits(plan);
        const rows = withScope(sequence.flatMap(v=>v.entries.map(e=>e.row)));
        const obs:Observation = {caseId:plan.caseId,browserSubject:null,apiSubject:null,cleanup:"unnecessary",uiChecks:rows,interruptions};
        for (const row of rows) if (completed.has(row.layer)) Object.assign(row,completed.get(row.layer));
        const first = sequence.length === 1 ? sequence[0]?.entries[0] : undefined;
        const subjectProfile = project.profiles.find(profile => profile.id === plan.rule.subject)!;
        if (first?.row.layer === "identity" && plan.unmapped.includes(first.assertion.element) &&
            !missingLoginMapping(subjectProfile) && !unavailableLoginCredentials(subjectProfile)) {
          const {row,assertion} = first;
          row.outcome = "INCONCLUSIVE";
          row.diagnostic = {code:"mapping_missing",profile:plan.rule.subject,element:assertion.element};
          record(obs);
          break;
        }
        record(obs);
        const fixture = project.fixtures.find(f => f.id === plan.fixture)!;
        for (const visit of sequence) {
          signal.throwIfAborted();
          const url = new URL(visit.path ?? fixture.path,project.environment.baseURL).href;
          const profile = project.profiles.find(p => p.id === visit.profile)!;
          const manual = profile.authMode === "manual";
          const form = profile.authMode === "form";
          const screen = project.screens.find(s => s.id === visit.screen)!;
          const verification = manual ? "manual sign-in window" : form ? "automatic form sign-in" : "fresh restored context";
          let context:BrowserContext | undefined;
          let stage = "Browser session unavailable";
          let identity:IdentityStatus = "not evaluated";
          try {
            let page:Page;
            if (form) page = await formSessions.page(project.environment,profile,undefined,undefined,
              page => identityVisibleOn(page,url,screen,profile.expectedIdentity));
            else if (manual) {
              if (!live) {
                const reason = "Manual sign-in requires an interactive terminal and Chromium desktop. Run doctor or run directly in PowerShell.";
                console.error(reason);
                throw new Unavailable(reason,"manual_login_required",reason);
              }
              page = await live.page(project.environment,profile);
            } else {
              if (!profile.storageState) throw new Unavailable("Saved sign-in is missing. Refresh it in onboarding.","session_unavailable");
              if (!browser) progress?.("Starting Chromium in the background. No browser window will open.");
              browser ??= await launchUI();
              if (!announcedSaved.has(profile.id)) {
                progress?.(`Restoring saved sign-in for ${profile.id}...`);
                announcedSaved.add(profile.id);
              }
              context = await browserContext(browser,project.environment,resolve(dirname(path),profile.storageState!));
              page = await context.newPage();
            }
            stage = "Prepared page could not be loaded";
            const navigationStarted = Date.now();
            if (form && profile.form && page.url() === url && new URL(profile.form.page,project.environment.baseURL).href === url)
              await checkPage(page,url,verification,"not evaluated");
            else await navigate(page,url,verification);
            const read = reader(page,screen,profile.expectedIdentity);
            stage = "Observation interrupted";
            for (const {row,assertion,guard} of visit.entries) {
              const retained = completed.get(row.layer);
              if (retained) { Object.assign(row,retained); continue; }
              const prerequisite = row.group === "prerequisite";
              if (visit.screen === plan.screen && plan.unmapped.includes(assertion.element)) {
                if (!prerequisite && purpose !== "diagnose") continue;
                row.outcome = "INCONCLUSIVE";
                row.diagnostic = {code:"mapping_missing",profile:profile.id,element:assertion.element};
                if (prerequisite) break;
                continue;
              }
              const isIdentity = row.layer === "identity" || row.layer === `step.${row.step?.id}.identity`;
              if (isIdentity && !checkingIdentity.has(profile.id)) {
                progress?.(`Verifying identity for ${profile.id}...`);
                checkingIdentity.add(profile.id);
              }
              if (!prerequisite && purpose === "observe" && !runningChecks) {
                progress?.("Running checks...");
                runningChecks = true;
              }
              const {code,detail,...result} = await waitForReading(page,url,read,assertion,project.environment.timeoutMs,signal,
                prerequisite || purpose==="diagnose",verification,identity,Boolean(row.step) || row.layer === "context" || traceUI && row.layer === "ready" || ((manual || form || purpose==="diagnose") && prerequisite),
                purpose==="diagnose" && !prerequisite,
                traceUI && (row.layer === "ready" || row.layer.endsWith(".ready") || assertion.check === "enabled" || assertion.check === "disabled") ? navigationStarted : undefined);
              if (!guard) {
                for (const binding of visit.entries) {
                  if (!binding.guard) break;
                  const {code,detail,...still} = await waitForReading(page,url,read,binding.assertion,200,signal,true,verification,identity);
                  if (still.outcome !== "PASS") {
                    Object.assign(binding.row,still,{observedAt:new Date().toISOString()});
                    if (purpose==="diagnose" || manual) binding.row.diagnostic = {code:code ?? "prerequisite_changed",
                      detail,profile:visit.profile,element:binding.assertion.element};
                    throw new Unavailable("Screen prerequisites changed","prerequisite_changed");
                  }
                }
              }
              Object.assign(row,result,{observedAt:new Date().toISOString()});
              if (isIdentity) identity = result.outcome === "PASS" ? "verified" : "failed";
              if (purpose==="diagnose" || (manual || form || row.layer === "context") && prerequisite && result.outcome !== "PASS") row.diagnostic = {code:code ?? (prerequisite ? "prerequisite_verified" : "element_resolved"),
                detail:isIdentity && identity === "failed" ?
                  visitDetail(url,page.url(),verification,"signed-in identity could not be verified",identity)+(detail ? " "+detail : "") :
                  detail,profile:visit.profile,element:assertion.element};
              if (form && isIdentity && result.outcome === "PASS") formSessions.markVerified(project.environment,profile);
              if (isIdentity && result.outcome === "PASS" && !announcedIdentity.has(profile.id)) {
                progress?.(`Identity verified for ${profile.id}.`);
                announcedIdentity.add(profile.id);
              }
              if (form && isIdentity && code === "text_mismatch")
                formSessions.rejectForm(project.environment,profile,new Unavailable(
                  `The signed-in identity did not match account ${profile.id}.`,"form_identity_mismatch"));
              if (row.layer === "identity" && result.outcome === "PASS") obs.browserSubject = profile.expectedIdentity;
              if (prerequisite && result.outcome !== "PASS" || manual && result.outcome === "INCONCLUSIVE") break;
            }
          } catch (error) {
            if (error instanceof Cancelled || error instanceof Back || terminal?.signal.aborted) {
              cancelRun?.();
              throw new Unavailable("Manual verification stopped","interrupted");
            }
            const code = signal.aborted ? "interrupted" : manual && live?.unavailable(project.environment,profile) ? "window_closed" : error instanceof Unavailable ? error.code :
              !context ? "session_unavailable" : stage === "Prepared page could not be loaded" ? "page_unavailable" : "read_unavailable";
            const pending = visit.entries.find(e => e.row.outcome === "NOT_RUN" && (!isPageFailure(code) || e.guard)) ??
              (isPageFailure(code) ? visit.entries.find(e => e.guard) : undefined);
            if (pending) {
              const detail = error instanceof Unavailable ? error.detail :
                isPageFailure(code) ? visitDetail(url,"",verification,stage,identity) : undefined;
              Object.assign(pending.row,{outcome:"INCONCLUSIVE",observedAt:new Date().toISOString(),
                reason:signal.aborted ? "Run interrupted" : error instanceof Unavailable ? error.message : stage});
              if (purpose==="diagnose" || manual || form || isPageFailure(code)) pending.row.diagnostic = {
                code,detail,profile:visit.profile,element:pending.assertion.element,
              };
            }
          } finally {
            if (context) await context.close().catch(error => { if (!signal.aborted) throw error; });
          }
          const blocker = visit.entries.find(e => e.row.group === "prerequisite" && e.row.outcome !== "PASS" || manual && e.row.outcome === "INCONCLUSIVE");
          if (blocker) {
            const diagnosis = blocker.row.diagnostic;
            if (diagnosis?.code === "certificate_error" && borrowed?.onCertificateFailure && !signal.aborted) {
              borrowed.onCertificateFailure(new Unavailable(blocker.row.reason,diagnosis.code,diagnosis.detail));
              return;
            }
            if (diagnosis?.code === "mapping_missing" || blocker.row.layer === "context" && diagnosis?.code === "text_mismatch") break;
            if (form && diagnosis?.code === "session_rejected" && !signal.aborted) {
              repeat = !attempt && await formSessions.recoverExpired(project.environment,profile);
              if (attempt) formSessions.rejectForm(project.environment,profile,
                new Unavailable(`Form session recovery was exhausted for account ${profile.id}.`,"form_session_rejected"));
              interruptions.push({at:new Date().toISOString(),profile:profile.id,code:diagnosis.code,restarted:repeat});
              break;
            }
            if (manual && live && !signal.aborted) {
              const row = blocker.row;
              const code = live.unavailable(project.environment,profile) ? "window_closed" : row.diagnostic?.code ?? "read_unavailable";
              const identityMismatch = code === "text_mismatch" && blocker.assertion.element === project.screens.find(s => s.id === visit.screen)?.identity;
              const reason = code === "text_mismatch" ? `Expected ${row.expected}, observed ${row.observed}` : row.diagnostic?.detail ?? row.reason;
              interruptions.push({at:new Date().toISOString(),profile:profile.id,code,restarted:false});
              if (attempt || code === "browser_unavailable") {
                live.prompts.show(`Account ${profile.expectedIdentity}. Recovery is unresolved. ${reason}. Completed evidence is retained.`);
                return;
              }
              try { await live.recover(project.environment,profile,code === "text_mismatch" && !identityMismatch ? "prerequisite_changed" : code,reason); }
              catch (error) {
                if (error instanceof Back || error instanceof Cancelled) {
                  cancelRun?.();
                  if (!borrowed) return;
                }
                throw error;
              }
              for (const prior of rows.filter(r => r.group === "permission" && ["PASS","FAIL"].includes(r.outcome)))
                completed.set(prior.layer,{...prior});
              interruptions[0]!.restarted = true;
              repeat = true;
            }
            break;
          }
        }
        if (!repeat) break;
      }
    }
  } finally {
    signal.removeEventListener("abort",stop);
    await browser?.close();
    await owned?.close();
    if (!borrowed) await formSessions.close();
    ownedTerminal?.close();
  }
}

