import {
  chromium,
  request,
  type BrowserContext,
  type APIRequestContext,
  type Browser,
  type BrowserServer,
} from "@playwright/test";
import { startDemo } from "./demo.js";
import type { Observation } from "./evaluation.js";

import type { PlannedCase } from "./adapter-sdk.js";
import { demoAdapter } from "./demo-adapter.js";

export async function collect(
  subjects: PlannedCase[],
  runId: string,
  record: (observation: Observation) => void,
  signal: AbortSignal,
) {
  const demo = await startDemo();
  let browser: Browser | undefined;
  let server: BrowserServer | undefined;
  const cancel = () => {
    void browser
      ?.close()
      .catch(() => process.stderr.write("Browser shutdown failed\n"));
  };
  signal.addEventListener("abort", cancel);
  try {
    server = await chromium.launchServer({
      host: "127.0.0.1", timeout: 15000, handleSIGINT: false, handleSIGTERM: false,
      // Optional local/CI override; the default remains Playwright's browser.
      executablePath: process.env.ACCESSCHECK_CHROMIUM_EXECUTABLE_PATH || undefined,
    });
    process.send?.({event:"browser", pid:server.process().pid});
    browser = await chromium.connect(server.wsEndpoint());
    for (const {
      caseId,
      rule: { subject, operation, required },
    } of subjects) {
      signal.throwIfAborted();
      const obs: Observation = {
        caseId,
        browserSubject: null,
        apiSubject: null,
        cleanup: "unnecessary",
      };
      record(obs);
      const contexts: (BrowserContext | APIRequestContext)[] = [];
      const fixtures: string[] = [];
      const headers = (id: string, client: "api" | "browser" | "observer") => ({
        Authorization: "Bearer " + (demo.credential(id, client) ?? "invalid"),
      });
      const apiClient = async (id: string, clientKind: "observer" | "api" = "api") => {
        const client = await request.newContext({
          baseURL: demo.origin,
          extraHTTPHeaders: headers(id, clientKind),
          timeout: 5000,
          maxRedirects: 0,
        });
        contexts.push(client);
        return client;
      };
      try {
        const ui = await browser.newContext({
          baseURL: demo.origin,
          extraHTTPHeaders: headers(subject, "browser"),
        });
        contexts.push(ui);
        ui.setDefaultTimeout(5000);
        const api = await apiClient(subject);
        const page = await ui.newPage();
        const me = await page.goto("/me");
        if (me?.status() === 200) obs.browserSubject = (await me.json()).user;
        const identity = await api.get("/me");
        if (identity.status() === 200)
          obs.apiSubject = (await identity.json()).user;
        if (obs.browserSubject !== subject || obs.apiSubject !== subject)
          continue;
        const observer = await apiClient("observer", "observer");
        const observe = async (key: string) => {
          const response = await observer.get("/records/" + key);
          if (response.status() !== 200)
            throw Error("Observer could not read fixture");
          const data = await response.json();
          if (data.id !== key) throw Error("Observer read wrong fixture");
          return data.title === "Original"
            ? "original"
            : data.title === "Updated"
              ? "updated"
              : "other";
        };
        if (required.includes("ui") || required.includes("state")) {
          try {
            const key = demo.fixture(runId);
            fixtures.push(key);
            if ((await observe(key)) !== "original")
              throw Error("Invalid initial state");
            const loaded = await page.goto("/ui/" + key);
            const main = page.locator("main");
            if (
              loaded?.status() === 200 &&
              (await main.getAttribute("data-id")) === key &&
              (await main.getByLabel("Title").inputValue()) === "Original"
            ) {
              const button = main.getByRole("button", { name: "Save" });
              const editable = await main.getByLabel("Title").isEditable();
              if (editable && (await button.isEnabled())) obs.ui = "enabled";
              if (!editable && (await button.isDisabled())) obs.ui = "disabled";
              if (subject === "editor" && obs.ui === "enabled") {
                await main.getByLabel("Title").fill("Updated");
                signal.throwIfAborted();
                await button.click();
                await main
                  .locator("output")
                  .filter({ hasText: /^(Saved|Failed)$/ })
                  .waitFor();
              }
              obs.uiTitle = await observe(key);
            }
          } catch {
            process.stderr.write("UI observation interrupted\n");
          }
        }
        signal.throwIfAborted();
        if (
          (required.includes("api") || required.includes("state")) &&
          demoAdapter.supports(subject, operation, "api")
        ) {
          const apiKey = demo.fixture(runId);
          fixtures.push(apiKey);
          if ((await observe(apiKey)) !== "original")
            throw Error("Invalid API fixture");
          signal.throwIfAborted();
          try {
            const response = await api.put("/records/" + apiKey, {
              data: "Updated",
              maxRetries: 0,
            });
            const data = await response.json();
            if (
              response.status() === 200 &&
              data.id === apiKey &&
              data.title === "Updated"
            )
              obs.api = "allow";
            if (response.status() === 403 && data.error === "Permission denied")
              obs.api = "deny";
          } finally {
            obs.apiTitle = await observe(apiKey);
          }
        }
      } catch {
        process.stderr.write(
          "Case execution interrupted; available observations retained\n",
        );
      } finally {
        const closed = await Promise.allSettled(
          contexts.map((ctx) =>
            "dispose" in ctx ? ctx.dispose() : ctx.close(),
          ),
        );
        const removed = fixtures.map((key) => demo.remove(key));
        obs.cleanup =
          closed.some((c) => c.status === "rejected") || removed.includes(false)
            ? "failed"
            : "ok";
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    try {
      await browser?.close();
    } finally {
      try { await server?.close(); } finally { await demo.close(); }
    }
  }
}
