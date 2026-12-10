import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { observationPlan, type Assertion, type LocatorSpec, type Screen, type UIPlan, type UIProject } from "./ui-project.js";
import type { Observation, Outcome } from "./evaluation.js";

export interface UIResult {
  layer: string;
  group: "prerequisite" | "permission" | "scope";
  outcome: Outcome;
  expected: string;
  observed?: string;
  observedAt?: string;
  step?: Pick<UIPlan["steps"][number], "id" | "purpose" | "profile" | "screen" | "binding" | "expectedContext" | "expectedObject">;
  reason: string;
  diagnostic?: { code: string; detail?: string; profile: string; element: string };
}
function locate(parent: Page | Locator, spec: LocatorSpec) {
  switch (spec.by) {
    case "role": return parent.getByRole(spec.role, { name:spec.name, exact:true, includeHidden:true });
    case "label": return parent.getByLabel(spec.label, {exact:true});
    case "testId": return parent.getByTestId(spec.testId);
  }
}
export class Unavailable extends Error {
  constructor(message:string, readonly code = "read_unavailable", readonly detail?:string) { super(message); }
}
export function launchUI(headless = true) {
  return chromium.launch({headless, executablePath:process.env.ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH});
}
export async function navigate(page:Page,url:string) {
  const response = await page.goto(url,{waitUntil:"domcontentloaded",timeout:15000}).catch(() => {
    throw new Unavailable("Prepared page could not be loaded","page_unavailable",
      "Prepared page could not be loaded. Check the URL and the project's certificate setting.");
  });
  if (page.url() !== url) throw new Unavailable("Prepared page unavailable or redirected",
    "page_redirected", "Prepared page redirected. Check the URL and recapture the session if redirected to login.");
  if (!response?.ok()) {
    const status = response?.status();
    throw new Unavailable("Prepared page unavailable or redirected", status === 401 ? "session_rejected" : "page_unavailable",
      "Prepared page returned HTTP "+(status ?? "unknown")+". Check access and the URL. Recapture the session if expired.");
  }
}
export function browserContext(browser:Browser, environment:UIProject["environment"], storageState?:string) {
  return browser.newContext({storageState, ignoreHTTPSErrors:environment.ignoreHTTPSErrors});
}
type Reading = {matches:boolean; observed:string; code?:string};
type ScreenReader = ReturnType<typeof reader>;
export async function inspectContainer(page:Page, spec:LocatorSpec) {
  const found = locate(page,spec);
  const count = await found.count();
  return {count, found:count === 1 ? found : undefined};
}
export function reader(page: Page, screen: Screen, expectedIdentity: string) {
  return async (name:string) => {
    const element = screen.elements.find(e => e.id === name)!;
    const {count:scopes, found:scope} = await inspectContainer(page,screen.containers.find(c => c.id === element.within)!.locator);
    if (!scope) throw new Unavailable("Container has "+scopes+" matches. Choose a unique container.",
      scopes ? "container_ambiguous" : "container_missing");
    if (!await scope.isVisible()) throw new Unavailable("Container is hidden", "container_hidden");
    const spec = element.locator;
    const query = spec.by === "exactText"
      ? (typeof spec.text === "string" ? spec.text : expectedIdentity)
      : undefined;
    const found = spec.by === "exactText"
      ? scope.getByText(query!, {exact:true}).filter({visible:true})
      : locate(scope,spec);
    const count = await found.count();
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
    const control = await found.evaluate(e => e.matches("button,input:not([type=hidden]),select,textarea,option,optgroup,fieldset") ||
      ["button","checkbox","textbox","combobox","menuitem","radio","switch","tab","option"].includes(e.getAttribute("role") ?? ""),
      undefined,{timeout});
    if (!control) throw new Unavailable("Enabled state requires a supported control", "unsupported_element_type");
  }
  if (check === "value") {
    const supported = await found.evaluate(e => e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement ||
      (e instanceof HTMLInputElement && ["text","number","search","email","url","tel"].includes(e.type)), undefined, {timeout});
    if (!supported) throw new Unavailable("Unsupported or sensitive input type", "unsupported_element_type");
  }
}

async function sample(read:ScreenReader, assertion:Assertion, timeout:number, reportText:boolean):Promise<Reading> {
  const found = await read(assertion.element);
  const visible = found ? await found.isVisible() : false;
  const presence = visible ? "visible" : found ? "hidden" : "absent";
  switch (assertion.check) {
    case "absent": case "hidden": case "visible":
      return {matches:presence === assertion.check, observed:presence, code:presence};
  }
  if (!found || !visible) return {matches:false, observed:presence, code:presence};
  await checkElementType(found,assertion.check,timeout);
  switch (assertion.check) {
    case "enabled": case "disabled": {
      const observed = await found.isEnabled({timeout}) ? "enabled" : "disabled";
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

type ReadResult = Pick<UIResult,"outcome"|"observed"|"reason"> & {code?:string; detail?:string};
async function waitForReading(page:Page, url:string, read:ScreenReader, a:Assertion, timeout:number,
  signal:AbortSignal, prerequisite:boolean, reportText = false, mappingOnly = false):Promise<ReadResult> {
  const end = Date.now() + timeout;
  do {
    signal.throwIfAborted();
    const redirected:ReadResult = {outcome:"INCONCLUSIVE", reason:"Navigation left the prepared screen", code:"page_redirected"};
    if (page.url() !== url) return redirected;
    let observed:Reading | undefined;
    let problem = new Unavailable("Observation could not be read");
    try {
      observed = mappingOnly ? await inspectMapping(read,a,Math.min(1000,timeout)) : await sample(read,a,Math.min(1000,timeout),reportText);
    } catch (error) {
      if (error instanceof Unavailable) problem = error;
    }
    if (page.url() !== url) return redirected;
    if (observed?.matches) return {outcome:"PASS",observed:observed.observed,reason:"Expectation verified",code:observed.code};
    // Finish on the last full poll. A one-millisecond extra read can erase a
    // well-observed mismatch by timing out inside Playwright.
    if (end - Date.now() <= 50) {
      if (!observed) return {outcome:"INCONCLUSIVE",reason:problem.message,code:problem.code,detail:problem.detail};
      return {outcome:prerequisite ? "INCONCLUSIVE" : "FAIL", observed:observed.observed,
        code:observed.code, reason:prerequisite ? "Prerequisite not established" : "Observed UI differs from expectation"};
    }
    await delay(50,undefined,{signal});
  } while (true);
}

async function inspectMapping(read:ScreenReader,a:Assertion,timeout:number):Promise<Reading> {
  const control = await read(a.element);
  if (!control) return {matches:a.check==="absent", observed:a.check==="absent"
    ? "0 matches. Absence is permitted. Confirm the mapping under a profile that exposes it if available."
    : "0 matches. Check the element and container.", code:a.check==="absent" ? "absence_unverified" : "absent"};
  if (a.check==="tooltip") {
    await control.hover({timeout,force:true});
    const tip = await read(a.tooltip);
    if (!tip || !await tip.isVisible()) return {matches:false,observed:"Tooltip mapping unavailable after hover",code:"tooltip_unavailable"};
  }
  await checkElementType(control,a.check,timeout);
  return {matches:true,observed:"1 match ("+(await control.isVisible() ? "visible" : "hidden")+")"};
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
  return [...preceding,{profile:plan.rule.subject,screen:plan.screen,path:undefined,
    entries:visitEntries(plan.prerequisites,plan.assertions)}];
}

export function identityVisit(project:UIProject, profile:string) {
  for (const plan of observationPlan(project)) {
    const visit = visits(plan).find(v => v.profile === profile);
    if (visit) return { screen:project.screens.find(s => s.id === visit.screen)!,
      path:visit.path ?? project.fixtures.find(f => f.id === plan.fixture)!.path };
  }
}

export async function verifyIdentity(page:Page, url:string, screen:Screen, expected:string, timeout:number, signal:AbortSignal) {
  const result = await waitForReading(page,url,reader(page,screen,expected),
    {element:screen.identity,check:"text",equals:expected},timeout,signal,true,true);
  if (result.outcome !== "PASS") throw new Unavailable(result.reason,result.code,
    result.detail ?? `Expected identity "${expected}", observed ${result.code === "text_mismatch" ? JSON.stringify(result.observed) : result.observed ?? result.reason}.`);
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
  record:(obs:Observation)=>void, signal:AbortSignal, purpose:"observe"|"diagnose"="observe") {
  signal.throwIfAborted();
  const browser = await launchUI();
  const stop = () => { void browser.close().catch(() => {}); };
  signal.addEventListener("abort",stop,{once:true});
  try {
    signal.throwIfAborted();
    for (const plan of plans) {
      signal.throwIfAborted();
      const sequence = visits(plan);
      const rows = withScope(sequence.flatMap(v=>v.entries.map(e=>e.row)));
      const obs:Observation = {caseId:plan.caseId,browserSubject:null,apiSubject:null,cleanup:"unnecessary",uiChecks:rows};
      record(obs);
      const fixture = project.fixtures.find(f => f.id === plan.fixture)!;
      for (const visit of sequence) {
        signal.throwIfAborted();
        let context:BrowserContext | undefined;
        let stage = "Browser session unavailable";
        try {
          const profile = project.profiles.find(p => p.id === visit.profile)!;
          const url = new URL(visit.path ?? fixture.path,project.environment.baseURL).href;
          context = await browserContext(browser,project.environment,resolve(dirname(path),profile.storageState));
          stage = "Prepared page could not be loaded";
          const page = await context.newPage();
          await navigate(page,url);
          const read = reader(page,project.screens.find(s => s.id === visit.screen)!,profile.expectedIdentity);
          stage = "Observation interrupted";
          for (const {row,assertion,guard} of visit.entries) {
            const prerequisite = row.group === "prerequisite";
            const {code,detail,...result} = await waitForReading(page,url,read,assertion,project.environment.timeoutMs,signal,
              prerequisite || purpose==="diagnose",Boolean(row.step) || (purpose==="diagnose" && prerequisite),
              purpose==="diagnose" && !prerequisite);
            if (!guard) {
              for (const binding of visit.entries) {
                if (!binding.guard) break;
                const {code,detail,...still} = await waitForReading(page,url,read,binding.assertion,200,signal,true);
                if (still.outcome !== "PASS") {
                  Object.assign(binding.row,still,{observedAt:new Date().toISOString()});
                  if (purpose==="diagnose") binding.row.diagnostic = {code:code ?? "prerequisite_changed",
                    detail,profile:visit.profile,element:binding.assertion.element};
                  throw new Unavailable("Screen prerequisites changed","prerequisite_changed");
                }
              }
            }
            Object.assign(row,result,{observedAt:new Date().toISOString()});
            if (purpose==="diagnose") row.diagnostic = {code:code ?? (prerequisite ? "prerequisite_verified" : "element_resolved"),
              detail,profile:visit.profile,element:assertion.element};
            if (row.layer === "identity" && result.outcome === "PASS") obs.browserSubject = profile.expectedIdentity;
            if (prerequisite && result.outcome !== "PASS") break;
          }
        } catch (error) {
          const pending = visit.entries.find(e => e.row.outcome === "NOT_RUN");
          if (pending) {
            Object.assign(pending.row,{outcome:"INCONCLUSIVE",observedAt:new Date().toISOString(),
              reason:signal.aborted ? "Run interrupted" : error instanceof Unavailable ? error.message : stage});
            if (purpose==="diagnose") pending.row.diagnostic = {
              code:signal.aborted ? "interrupted" : error instanceof Unavailable ? error.code :
                !context ? "session_unavailable" : "page_unavailable",
              detail:error instanceof Unavailable ? error.detail : undefined,profile:visit.profile,element:pending.assertion.element,
            };
          }
        } finally {
          if (context) await context.close().catch(error => { if (!signal.aborted) throw error; });
        }
        if (visit.entries.some(e => e.row.group === "prerequisite" && e.row.outcome !== "PASS")) break;
      }
    }
  } finally {
    signal.removeEventListener("abort",stop);
    await browser.close();
  }
}

