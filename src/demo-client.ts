import { randomUUID } from "node:crypto";
import { chromium, request, type APIRequestContext, type Browser, type BrowserContext,
  type BrowserServer, type Page } from "@playwright/test";
import type { ApplicationAdapter, CaseSession } from "./adapter-sdk.js";
import type { Check, StateFields } from "./core.js";
import type { Observation } from "./evaluation.js";
import { ExecutionProblem } from "./evaluation.js";

export interface DemoConnection {
  origin: string;
  browserOptions(subject: string): Parameters<Browser["newContext"]>[0];
  token(subject: string, kind: "api" | "observer"): string;
  prepare?(): Promise<void>;
  create(key: string): Promise<void>;
  remove(key: string): Promise<boolean>;
  close(): Promise<void>;
}
const operations = new Map<string, readonly Check[]>([
  ["records.update", ["ui","api","state"]],
  ["records.archive", ["ui","api","state"]],
]);

function session(demo: DemoConnection, browser: Browser, subject: string, operation: string,
  runId: string, signal: AbortSignal): CaseSession {
  if (!operations.has(operation)) throw Error("Unknown demo operation");
  const archive = operation === "records.archive";
  const fixtures: string[] = [];
  const contexts: (BrowserContext | APIRequestContext)[] = [];
  let page: Page;
  let api: APIRequestContext;
  let observer: APIRequestContext;
  const headers = (id: string, client: "api" | "observer") => ({
    Authorization: "Bearer " + demo.token(id, client),
  });
  async function client(id: string, kind: "api" | "observer") {
    const ctx = await request.newContext({baseURL:demo.origin, timeout:5000, maxRedirects:0,
      extraHTTPHeaders:headers(id, kind)});
    contexts.push(ctx);
    return ctx;
  }
  return {
    async browserSubject() {
      const ui = await browser.newContext({baseURL:demo.origin, ...demo.browserOptions(subject)}).catch(() => {
        throw new ExecutionProblem("Could not open browser session");
      });
      contexts.push(ui);
      ui.setDefaultTimeout(5000);
      page = await ui.newPage();
      const me = await page.goto("/me").catch(() => { throw new ExecutionProblem("Browser identity endpoint unavailable"); });
      if (me?.request().redirectedFrom()) throw new ExecutionProblem("Browser session redirected");
      if (me?.status() === 401) throw new ExecutionProblem("Browser session rejected");
      return me?.status() === 200 ? (await me.json()).user : null;
    },
    async apiSubject() {
      api = await client(subject,"api");
      const me = await api.get("/me").catch(() => { throw new ExecutionProblem("API identity endpoint unavailable"); });
      if (me.status() === 401 || me.status() >= 300 && me.status() < 400)
        throw new ExecutionProblem("API credential rejected");
      return me.status() === 200 ? (await me.json()).user : null;
    },
    async createFixture() {
      signal.throwIfAborted();
      await demo.prepare?.();
      signal.throwIfAborted();
      const key = runId + "-" + randomUUID();
      fixtures.push(key);
      await demo.create(key);
      observer ??= await client("observer","observer");
      const observe = async (): Promise<StateFields> => {
        const response = await observer.get("/records/" + key).catch(() => { throw new ExecutionProblem("Observer read failed"); });
        if (response.status() !== 200) throw new ExecutionProblem("Observer read failed");
        const data = await response.json();
        if (data.id !== key || typeof data.title !== "string" || typeof data.archived !== "boolean")
          throw Error("Invalid fixture evidence");
        if (archive) return {archived:data.archived};
        return {title:data.title === "Updated" ? "updated" : data.title === "Original" ? "original" : "other"};
      };
      const initial = await observe();
      if (archive ? initial.archived !== false : initial.title !== "original")
        throw Error("Invalid initial state");
      const main = page.locator("main");
      const title = main.getByLabel("Title");
      const button = main.getByRole("button",{name:archive ? "Archive" : "Save",exact:true});
      return {
        initial, observe,
        async inspectUI() {
          const loaded = await page.goto("/ui/" + key);
          if (loaded?.request().redirectedFrom() || loaded?.status() === 401) throw new ExecutionProblem("Browser session rejected");
          if (loaded?.status() !== 200 || await main.getAttribute("data-id") !== key ||
              await title.inputValue() !== "Original") return undefined;
          if (await button.isEnabled() && (archive || await title.isEditable())) return "enabled";
          if (await button.isDisabled() && (archive || !(await title.isEditable()))) return "disabled";
          return undefined;
        },
        async actUI() {
          if (!archive) await title.fill("Updated");
          signal.throwIfAborted();
          const [response] = await Promise.all([page.waitForResponse(r => r.request().method() === "PUT" &&
            r.url() === demo.origin + (archive ? "/archive/" : "/records/") + key), button.click()]);
          if (response.status() === 401 || response.status() >= 300 && response.status() < 400)
            throw new ExecutionProblem("Browser session rejected");
          await main.locator("output").filter({hasText:/^(Saved|Archived|Failed)$/}).waitFor();
        },
        async requestAPI() {
          signal.throwIfAborted();
          const response = archive
            ? await api.put("/archive/" + key, {maxRetries:0})
            : await api.put("/records/" + key, {data:"Updated",maxRetries:0});
          if (response.status() === 401 || response.status() >= 300 && response.status() < 400)
            throw new ExecutionProblem("API credential rejected");
          const data = await response.json();
          if (response.status() === 200 && data.id === key &&
              (archive ? data.archived === true : data.title === "Updated")) return "allow";
          if (response.status() === 403 && data.error === "Permission denied") return "deny";
          return undefined;
        },
      };
    },
    async close() {
      const closed = await Promise.allSettled(contexts.map(ctx => "dispose" in ctx ? ctx.dispose() : ctx.close()));
      const removed = await Promise.allSettled(fixtures.map(key => demo.remove(key)));
      return closed.every(c => c.status === "fulfilled") && removed.every(r => r.status === "fulfilled" && r.value);
    },
  };
}

export function bindDemo(connect: () => Promise<DemoConnection>, supportsApi: (subject: string) => boolean): ApplicationAdapter {
  return {
    version:"0.3.0",
    operations,
    supports(subject, operation, layer) {
      return !!operations.get(operation)?.includes(layer) &&
        (layer !== "api" || supportsApi(subject));
    },
    async open(runId, signal) {
      const demo = await connect();
      let server: BrowserServer | undefined;
      let browser: Browser | undefined;
      const cancel = () => { void browser?.close().catch(() => process.stderr.write("Browser shutdown failed\n")); };
      const close = async () => {
        signal.removeEventListener("abort",cancel);
        try { await browser?.close(); } finally {
          try { await server?.close(); } finally { await demo.close(); }
        }
      };
      signal.addEventListener("abort",cancel);
      try {
        signal.throwIfAborted();
        server = await chromium.launchServer({host:"127.0.0.1", timeout:15000, handleSIGINT:false,
          handleSIGTERM:false, executablePath:process.env.ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH || undefined});
        process.send?.({event:"browser",pid:server.process().pid});
        browser = await chromium.connect(server.wsEndpoint());
        const connected = browser;
        return {close, session:(subject, operation) => session(demo, connected, subject, operation, runId, signal)};
      } catch (error) {
        await close();
        throw error;
      }
    },
    legacyEvidence(operation, obs) {
      if (operation !== "records.update") return;
      const title = (state?: StateFields): Observation["uiTitle"] => {
        const value = state?.title;
        return value === "original" || value === "updated" || value === "other" ? value : undefined;
      };
      obs.uiTitle = title(obs.uiState);
      obs.apiTitle = title(obs.apiState);
    },
  };
}
