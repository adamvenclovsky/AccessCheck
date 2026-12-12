import type { Page, Request, Response, Route } from "@playwright/test";
import { setTimeout as delay } from "node:timers/promises";
import { credentialValue, missingCredentials } from "./credentials.js";
import { checkPage, diagnosticURL, locate, navigate, navigationProblem, Unavailable } from "./ui-observation.js";
import { defaultLoginTimeoutMs, type LoginBindings, type UIProject } from "./ui-project.js";

type Profile = UIProject["profiles"][number];
export type MapLogin = (page:Page)=>Promise<LoginBindings>;
export type LoginEvidence = (page:Page)=>Promise<boolean>;
const setupContext = "automatic form sign-in";

type SetupStage = "browser launch"|"navigation"|"login-page readiness"|"preview";
export function loginSetupFailure(error:Unavailable,stage:SetupStage,requested:string,page?:Page,timeout?:number) {
  return new Unavailable(error.message,error.code,[
    `[${error.code}] ${error.message}`,
    `Requested login URL: ${diagnosticURL(requested)}`,
    `Final observed URL: ${page ? diagnosticURL(page.url()) : "unavailable (no application page opened)"}`,
    `Failed stage: ${stage}`,
    ...(timeout ? [`Timeout: ${timeout} ms`] : []),
    "Authentication: not attempted.",
  ].join("\n"));
}

export type RecoverLoginPage = (error:Unavailable,page:Page,options:{retry:boolean;recheck:boolean})=>Promise<"retry"|"recheck">;

async function openLoginSetup(page:Page,url:string,timeout:number,signal:AbortSignal,progress?: (message:string)=>void,recover?:RecoverLoginPage) {
  let action:"retry"|"recheck" = "retry";
  let retried = false;
  let rechecked = false;
  for (;;) {
    let stage:SetupStage = "navigation";
    try {
      signal.throwIfAborted();
      if (action === "retry") {
        progress?.(`Opening the configured sign-in page: ${diagnosticURL(url)}`);
        await navigate(page,url,setupContext,{waitUntil:"commit",timeout});
      } else {
        // The user explicitly requested another look at this application tab.
        if (page.url() === "about:blank")
          throw new Unavailable("The application tab is still at about:blank.","page_unavailable");
        await checkPage(page,url,setupContext,"not evaluated");
      }
      stage = "login-page readiness";
      await page.locator('input[type="password"]:visible').first().waitFor({state:"visible",timeout});
      await checkPage(page,url,setupContext,"not evaluated");
      signal.throwIfAborted();
      return;
    } catch (error) {
      signal.throwIfAborted();
      const problem = error instanceof Unavailable ? error :
        stage === "login-page readiness" && error instanceof Error && error.name === "TimeoutError" && !page.isClosed()
          ? new Unavailable("The login page did not show a visible password input before the deadline.","login_readiness_timeout")
          : navigationProblem(error,page,url,setupContext);
      const failure = loginSetupFailure(problem,stage,url,page,stage === "navigation" && action === "recheck" ? undefined : timeout);
      if (!recover) throw failure;
      const open = !page.isClosed() && page.context().browser()?.isConnected();
      action = await recover(failure,page,{
        retry:Boolean(open && !retried),
        recheck:Boolean(open && !rechecked && ["navigation_timeout","login_readiness_timeout"].includes(problem.code)),
      });
      if (action === "retry") retried = true;
      else rechecked = true;
    }
  }
}

export function missingLoginMapping(profile:Profile) {
  return profile.authMode === "form" && !profile.form?.bindings;
}

export function unavailableLoginCredentials(profile:Profile) {
  if (profile.authMode !== "form" || !profile.form) return;
  const missing = missingCredentials(profile.form.credentials);
  if (missing.length)
    return new Unavailable(`Account ${profile.id} needs non-empty credential variables: ${missing.join(", ")}. Authentication was not attempted.`,
      "login_secret_missing");
}

export function loginMappingUnavailable(profile:Profile) {
  return new Unavailable(`Account ${profile.id} needs a login form mapping. Authentication and dependent permission checks were not attempted.`,
    "login_mapping_missing");
}

export async function signInForm(page:Page, origin:string, profile:Profile,signal:AbortSignal, mapLogin?:MapLogin,
  progress?:(message:string)=>void,recover?:RecoverLoginPage,evidence?:LoginEvidence) {
  const form = profile.form;
  if (!form) throw new Unavailable(`Account ${profile.id} needs form sign-in settings.`,"login_configuration_missing");
  const url = new URL(form.page,origin);
  if (url.origin !== origin || url.username || url.password)
    throw new Unavailable("The configured sign-in page must be on the application origin.","login_unsupported");
  const timeout = form.timeoutMs ?? defaultLoginTimeoutMs;
  const mapped = Boolean(form.bindings);
  if (!form.bindings) {
    if (!mapLogin) throw loginMappingUnavailable(profile);
    await openLoginSetup(page,url.href,timeout,signal,progress,recover);
    try { form.bindings = await mapLogin(page); }
    catch (error) {
      if (error instanceof Unavailable) throw loginSetupFailure(error,"preview",url.href,page);
      throw error;
    }
  }
  const unavailable = unavailableLoginCredentials(profile);
  if (unavailable) throw unavailable;
  const username = credentialValue(form.credentials.username_env)!;
  const password = credentialValue(form.credentials.password_env)!;
  if (mapped) await navigate(page,url.href,setupContext,{waitUntil:"commit",timeout});
  const {userField,passField,submit} = await inspectLoginForm(page,profile,form.bindings);
  await checkPage(page,url.href,setupContext,"not evaluated");
  const context = page.context();
  const browserNetwork = await context.newCDPSession(page);
  let blockedDestination = false;
  let blockedNavigation = false;
  const sameOrigin = (address:string) => URL.canParse(address) && new URL(address).origin === origin;
  const unsupportedDestination = () => new Unavailable(
    "Automatic sign-in can only use the configured application origin and tab. Review the flow or use manual sign-in.","login_unsupported");
  const recordBlocked = (type:string) => {
    if (type === "document") blockedNavigation = true;
    if (["document","fetch","xhr"].includes(type)) blockedDestination = true;
  };
  // Intercept the browser's actual requests, including each redirect hop.
  browserNetwork.on("Fetch.requestPaused",({requestId,request,resourceType}) => {
    if (sameOrigin(request.url)) {
      void browserNetwork.send("Fetch.continueRequest",{requestId}).catch(() => {});
    } else {
      recordBlocked(resourceType.toLowerCase());
      void browserNetwork.send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"}).catch(() => {});
    }
  });
  const keepInTab = async (route:Route) => {
    let applicationTab = false;
    try {
      applicationTab = route.request().frame().page() === page;
    } catch { /* A new-window navigation may lack a frame until it commits. */ }
    if (applicationTab && sameOrigin(route.request().url())) {
      await route.continue().catch(() => {});
      return;
    }
    recordBlocked(route.request().resourceType());
    await route.abort().catch(() => {});
  };
  let submitted = false;
  let firstRequest:Request|undefined;
  let responseStatus:number|undefined;
  let requestFinished = false;
  let networkError:Unavailable|undefined;
  const request = (value:Request) => {
    if (submitted && !firstRequest && sameOrigin(value.url()) &&
        ["document","fetch","xhr"].includes(value.resourceType())) firstRequest = value;
  };
  const response = (value:Response) => { if (firstRequest === value.request()) responseStatus = value.status(); };
  const finished = (value:Request) => { if (firstRequest === value) requestFinished = true; };
  const failed = (value:Request) => {
    if (firstRequest !== value) return;
    const reason = navigationProblem(Error(value.failure()?.errorText),page,url.href,setupContext);
    networkError = new Unavailable(reason.message,reason.code === "page_unavailable" ? "login_network_error" : reason.code);
  };
  try {
    await context.route("**/*",keepInTab);
    await browserNetwork.send("Fetch.enable",{patterns:[{urlPattern:"*",requestStage:"Request"}]});
    page.on("request",request).on("response",response).on("requestfinished",finished).on("requestfailed",failed);
    progress?.(`Signing in as ${profile.id} using the mapped controls...`);
    const before = evidence && await evidence(page);
    const actionDeadline = performance.now()+timeout;
    const actionTimeout = () => ({timeout:Math.max(1,actionDeadline-performance.now())});
    try {
      await userField.fill(username,actionTimeout());
      await passField.fill(password,actionTimeout());
    } catch {
      throw new Unavailable(`Could not fill the mapped sign-in inputs for ${profile.id}.`,"login_inputs_unfillable");
    }
    await checkPage(page,url.href,setupContext,"not evaluated");
    try { await submit.click({...actionTimeout(),trial:true}); }
    catch (error) {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      throw new Unavailable(`The sign-in button did not become actionable for ${profile.id} within the ${timeout} ms input and submission limit. No submission was attempted.`,
        "login_submit_unavailable");
    }
    signal.throwIfAborted();
    submitted = true;
    await submit.click({...actionTimeout(),noWaitAfter:true});
    const evidenceDeadline = performance.now()+timeout;
    while (performance.now() < evidenceDeadline) {
      signal.throwIfAborted();
      if (blockedNavigation) throw unsupportedDestination();
      if (sameOrigin(page.url())) {
        if (evidence && !before && await evidence(page)) return;
        // A disappearing login field permits the subsequent identity check.
        // If a submission request started, let it finish before advancing past a loading state.
        if ((!firstRequest || requestFinished) && !await passField.first().isVisible() &&
            (responseStatus === undefined || responseStatus < 400)) return;
      }
      if (blockedDestination || networkError || responseStatus !== undefined && responseStatus >= 400) break;
      await delay(50,undefined,{signal});
    }
    if (blockedDestination) throw unsupportedDestination();
    if (networkError) throw networkError;
    if (!sameOrigin(page.url())) throw unsupportedDestination();
    if (responseStatus !== undefined && responseStatus >= 400)
      throw new Unavailable(`The application returned HTTP ${responseStatus} during sign-in for ${profile.id}.`,"form_login_failed");
    throw new Unavailable(`Authentication could not be verified for ${profile.id} within ${timeout} ms after activating sign-in.`,
      "login_verification_timeout");
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Unavailable) throw error;
    if (blockedDestination) throw unsupportedDestination();
    if (page.isClosed()) throw new Unavailable("The sign-in window closed.","window_closed");
    throw new Unavailable(`Sign-in could not complete for ${profile.id}. Review the mapped controls and application behavior.`,"form_login_failed");
  } finally {
    page.off("request",request).off("response",response).off("requestfinished",finished).off("requestfailed",failed);
    await browserNetwork.detach().catch(() => {});
    await context.unroute("**/*",keepInTab).catch(() => {});
  }
}

export async function inspectLoginForm(page:Page,profile:Profile,fields:LoginBindings) {
  const userField = locate(page,fields.username,page);
  const passField = locate(page,fields.password,page);
  const submit = locate(page,fields.submit,page);
  const deadline = performance.now()+(profile.form?.timeoutMs ?? defaultLoginTimeoutMs);
  const opts = () => ({timeout:Math.max(1,deadline-performance.now())});
  const controls = [[userField,'input:is([type="text"],[type="email"],[type="tel"],[type="search"],:not([type]))'],
    [passField,'input[type="password"]'],[submit,'button,input[type="submit"],input[type="button"],input[type="image"],[role="button"]']] as const;
  for (const [index,[field,selector]] of controls.entries()) {
    const name = ["username","password","sign-in button"][index];
    try {
      await field.first().waitFor({state:"visible",...opts()});
      if (await field.count() === 1 && await field.evaluate((node,rule) => node.matches(rule),selector,opts())) continue;
    } catch { /* Do not include locator or browser payloads in diagnostics. */ }
    throw new Unavailable(`The mapped ${name} for ${profile.id} must match exactly one visible, supported element.`,"login_mapping_invalid");
  }
  return {userField,passField,submit};
}
