import { loginSetupFailure, loginMappingUnavailable, missingLoginMapping, signInForm, unavailableLoginCredentials, type LoginEvidence, type MapLogin, type RecoverLoginPage } from "./form-login.js";
import type { Browser, Page } from "@playwright/test";
import { Cancelled, Prompts } from "./onboard-input.js";
import type { UIProject } from "./ui-project.js";
import { browserLaunchTimeout, navigationProblem, Unavailable } from "./ui-observation.js";

type Profile = UIProject["profiles"][number];

export class LiveSessions {
  private browser?:Browser;
  private readonly crashed = new WeakSet<Page>();
  private pages = new Map<string,{page:Page; ignoreHTTPSErrors:boolean; formKey:string}>();
  private formFailures = new Map<string,Unavailable>();
  private verified = new Set<string>();
  private reauthenticated = new Set<string>();
  private readonly signal:AbortSignal;
  private readonly interactive?:Prompts;
  onCertificateFailure?: (error:Unavailable)=>void;
  constructor(source:Prompts|AbortSignal, private readonly launch:()=>Promise<Browser>,
    private readonly progress?:(message:string)=>void) {
    this.interactive = source instanceof Prompts ? source : undefined;
    this.signal = source instanceof Prompts ? source.signal : source;
    this.signal.addEventListener("abort",this.stop,{once:true});
  }
  get prompts() {
    if (!this.interactive) throw new Unavailable("Manual sign-in requires an interactive terminal.","manual_login_required");
    return this.interactive;
  }
  private formKey(env:UIProject["environment"],profile:Profile) {
    const form = profile.form;
    return JSON.stringify([this.key(env,profile),env.ignoreHTTPSErrors,
      form && [form.page,form.credentials.username_env,form.credentials.password_env,form.bindings,form.timeoutMs]]);
  }
  markVerified(env:UIProject["environment"],profile:Profile) {
    this.verified.add(this.formKey(env,profile));
  }
  rejectForm(env:UIProject["environment"],profile:Profile,error:Unavailable) {
    this.formFailures.set(this.formKey(env,profile),error);
  }
  resetFormFailure(env:UIProject["environment"],profile:Profile) {
    this.formFailures.delete(this.formKey(env,profile));
  }
  async recoverExpired(env:UIProject["environment"],profile:Profile) {
    const key = this.formKey(env,profile);
    if (!this.verified.has(key) || this.reauthenticated.has(key)) {
      this.rejectForm(env,profile,new Unavailable(`The prepared page rejected the form session for account ${profile.id} (HTTP 401).`,"form_session_rejected"));
      return false;
    }
    this.reauthenticated.add(key);
    await this.discard(env,profile);
    return true;
  }
  private stop = () => { void this.close(); };
  async close() {
    this.signal.removeEventListener("abort",this.stop);
    this.pages.clear();
    await this.browser?.close().catch(() => {});
  }
  private key(env:UIProject["environment"],profile:Profile) {
    return JSON.stringify([env.baseURL,profile.id,profile.expectedIdentity]);
  }
  unavailable(env:UIProject["environment"],profile:Profile) {
    const page = this.pages.get(this.key(env,profile))?.page;
    return Boolean(page && (page.isClosed() || this.crashed.has(page)) || this.browser && !this.browser.isConnected());
  }
  async discard(env:UIProject["environment"],profile:Profile) {
    const key = this.key(env,profile);
    const page = this.pages.get(key)?.page;
    this.pages.delete(key);
    await page?.context().close().catch(() => {});
    if (!this.browser?.isConnected()) this.browser = undefined;
  }
  async page(env:UIProject["environment"],profile:Profile,mapLogin?:MapLogin,recover?:RecoverLoginPage,evidence?:LoginEvidence) {
    this.signal.throwIfAborted();
    if (!mapLogin || !missingLoginMapping(profile)) {
      const unavailable = unavailableLoginCredentials(profile);
      if (unavailable) throw unavailable;
      if (missingLoginMapping(profile)) throw loginMappingUnavailable(profile);
    }
    const key = this.key(env,profile);
    const previous = this.pages.get(key);
    const formKey = this.formKey(env,profile);
    const failed = this.formFailures.get(formKey);
    if (profile.authMode === "form" && failed) throw failed;
    if (previous && (previous.ignoreHTTPSErrors !== env.ignoreHTTPSErrors || previous.formKey !== formKey))
      await this.discard(env,profile);
    if (this.unavailable(env,profile))
      throw new Unavailable("The sign-in window closed","window_closed");
    const current = this.pages.get(key);
    if (current) return current.page;
    const setupURL = mapLogin && profile.form && new URL(profile.form.page,env.baseURL).href;
    const launchFailure = (error:Unavailable,timeout?:number) => setupURL ? loginSetupFailure(error,"browser launch",setupURL,undefined,timeout) : error;
    const show = this.progress ?? (this.interactive && (message => this.interactive!.show(message)));
    if (!this.browser) show?.(this.interactive ? "Opening Chromium for "+(profile.authMode === "form" ? "project setup." : "manual sign-in.") :
      "Starting Chromium in the background. No browser window will open.");
    this.browser ??= await this.launch().catch(error => {
      if (setupURL && error instanceof Error && error.name === "TimeoutError")
        throw launchFailure(new Unavailable("Chromium did not start before the deadline.","browser_launch_timeout"),browserLaunchTimeout);
      throw launchFailure(new Unavailable(profile.authMode === "form" ?
        "Could not open Chromium. Install Playwright Chromium and check the browser dependencies." :
        "Could not open Chromium. Use an interactive desktop with Playwright Chromium installed.","browser_unavailable"));
    });
    if (this.signal.aborted) { await this.close(); this.signal.throwIfAborted(); }
    const context = await this.browser.newContext({ignoreHTTPSErrors:env.ignoreHTTPSErrors,
      serviceWorkers:profile.authMode === "form" ? "block" : undefined}).catch(error => {
      if (!setupURL) throw error;
      throw launchFailure(new Unavailable("Chromium could not create the sign-in context.",
        this.browser?.isConnected() ? "browser_unavailable" : "window_closed"));
    });
    try {
      const page = await context.newPage().catch(error => {
        if (!setupURL) throw error;
        throw launchFailure(new Unavailable("Chromium could not open the sign-in tab.","window_closed"));
      });
      page.on("crash",() => this.crashed.add(page));
      if (profile.authMode === "form") await signInForm(page,env.baseURL,profile,this.signal,mapLogin,show,recover,evidence);
      else {
        show?.(`Opening the sign-in page for ${profile.id}. Sign in in Chromium, then confirm here.`);
        await this.openLogin(page,env.baseURL);
        await this.confirm(profile);
      }
      this.signal.throwIfAborted();
      if (page.isClosed()) throw new Unavailable("The sign-in window closed","window_closed");
      this.pages.set(key,{page,ignoreHTTPSErrors:env.ignoreHTTPSErrors,formKey:this.formKey(env,profile)});
      return page;
    } catch (error) {
      await context.close().catch(() => {});
      if (profile.authMode === "form" && error instanceof Unavailable && !(mapLogin && error.code === "certificate_error"))
        this.rejectForm(env,profile,error);
      throw error;
    }
  }
  private async openLogin(page:Page,url:string) {
    try { await page.goto(url,{waitUntil:"domcontentloaded",timeout:15000}); }
    catch (error) { throw navigationProblem(error,page,url,"manual sign-in window"); }
  }
  private async confirm(profile:Profile) {
    await this.prompts.choose("manual.login."+profile.id,`Sign in as ${profile.expectedIdentity} in this browser window. AccessCheck will keep this window and verify your account on the prepared page after confirmation.`,["done"],undefined,true,{done:"I have signed in"});
  }
  async recover(env:UIProject["environment"],profile:Profile,code:string,reason:string) {
    const page = this.pages.get(this.key(env,profile))?.page;
    const closed = code === "window_closed" || this.unavailable(env,profile);
    const login = closed || ["login_redirect","session_rejected","text_mismatch"].includes(code);
    const action = login ? "signin" : "retry";
    const label = closed ? "Reopen Chromium and sign in" : login ? "Sign in again" : "Retry the check";
    const guidance = closed ? "The account window closed. Reopen it and sign in to continue." : ["page_unavailable","dns_error","connection_error","navigation_timeout"].includes(code) ? "Check the connection and page address. Your sign-in may still be valid." : "";
    const choice = await this.prompts.choose("manual.recovery",`Account ${profile.expectedIdentity}. ${reason}. ${guidance} Completed evidence is retained. Inspect the window or check your connection, then choose how to proceed. Continuing restarts the interrupted check from its prerequisites.`,[action,"finish"],"finish",true,{[action]:label,finish:"Save progress and exit"});
    if (choice === "finish") throw new Cancelled();
    if (closed) await this.discard(env,profile);
    else if (login && page) {
      // The tester keeps the live account window during reauthentication.
      if (code !== "login_redirect") await this.openLogin(page,env.baseURL);
      await this.confirm(profile);
    }
  }
}
