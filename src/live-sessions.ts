import type { Browser, Page } from "@playwright/test";
import { Cancelled, Prompts } from "./onboard-input.js";
import type { UIProject } from "./ui-project.js";
import { navigationProblem, Unavailable } from "./ui-observation.js";

type Profile = Pick<UIProject["profiles"][number],"id"|"expectedIdentity">;

export class LiveSessions {
  private browser?:Browser;
  private readonly crashed = new WeakSet<Page>();
  private pages = new Map<string,{page:Page; ignoreHTTPSErrors:boolean}>();
  onCertificateFailure?: (error:Unavailable)=>void;
  constructor(readonly prompts:Prompts, private readonly launch:()=>Promise<Browser>) {
    prompts.signal.addEventListener("abort",this.stop,{once:true});
  }
  private stop = () => { void this.close(); };
  async close() {
    this.prompts.signal.removeEventListener("abort",this.stop);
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
  async page(env:UIProject["environment"],profile:Profile) {
    this.prompts.signal.throwIfAborted();
    const key = this.key(env,profile);
    const previous = this.pages.get(key);
    if (previous && previous.ignoreHTTPSErrors !== env.ignoreHTTPSErrors) await this.discard(env,profile);
    if (this.unavailable(env,profile))
      throw new Unavailable("The sign-in window closed","window_closed");
    const current = this.pages.get(key);
    if (current) return current.page;
    this.browser ??= await this.launch().catch(() => { throw new Unavailable("Could not open Chromium. Use an interactive desktop with Playwright Chromium installed.","browser_unavailable"); });
    if (this.prompts.signal.aborted) { await this.close(); this.prompts.signal.throwIfAborted(); }
    const context = await this.browser.newContext({ignoreHTTPSErrors:env.ignoreHTTPSErrors});
    try {
      const page = await context.newPage();
      page.on("crash",() => this.crashed.add(page));
      await this.openLogin(page,env.baseURL);
      await this.confirm(profile);
      this.prompts.signal.throwIfAborted();
      if (page.isClosed()) throw new Unavailable("The sign-in window closed","window_closed");
      this.pages.set(key,{page,ignoreHTTPSErrors:env.ignoreHTTPSErrors});
      return page;
    } catch (error) { await context.close().catch(() => {}); throw error; }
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
