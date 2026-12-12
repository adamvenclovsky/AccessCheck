import { createServer } from "node:http";
import { test, expect } from "@playwright/test";
import { signInForm } from "../dist/form-login.js";
import { pickElement, ruleFor } from "../dist/onboard-picker.js";
import { launchUI } from "../dist/ui-observation.js";

for (const state of ["native","aria","transparent","permanent"]) {
  test(`maps the ${state} sign-in button without acting on the form`,async () => {
    const submissions = [];
    const disabled = state === "aria" ? 'aria-disabled="true"' : "disabled";
    const style = state === "transparent" ? "button:disabled { pointer-events:none }" : "";
    const server = createServer(async (request,response) => {
      if (request.method === "POST") {
        let body = "";
        for await (const chunk of request) body += chunk;
        submissions.push(Object.fromEntries(new URLSearchParams(body)));
        response.writeHead(303,{location:"/done"}).end();
      } else if (request.url === "/done") {
        response.writeHead(200,{"content-type":"text/html"}).end("<h1>Signed in</h1>");
      } else {
        response.writeHead(200,{"content-type":"text/html"}).end(`<!doctype html>
          <style>${style}</style>
          <h1>Library sign-in</h1><form method="post">
            <label>Username <input id="username" name="username"></label>
            <label>Password <input id="password" name="password" type="password"></label>
            <button type="submit" name="operation" value="login" ${disabled}>
              <span aria-hidden="true">→</span> <span>Sign in</span>
            </button>
          </form>
          <script>
            const form = document.querySelector("form");
            form.addEventListener("input", () => {
              if (${state !== "permanent"} && form.elements.username.value && form.elements.password.value) {
                form.querySelector("button").disabled = false;
                form.querySelector("button").removeAttribute("aria-disabled");
              }
            });
          </script>`);
      }
    });
    await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
    const origin = "http://127.0.0.1:"+server.address().port;
    const browser = await launchUI();
    const signal = new AbortController().signal;
    const env = {AC_DISABLED_FORM_USER:"local-reader",AC_DISABLED_FORM_PASSWORD:"fictional-password"};
    const previous = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]));
    Object.assign(process.env,env);
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      const profile = {id:"reader",expectedIdentity:"Reader",authMode:"form",form:{page:"/login",timeoutMs:1500,
        credentials:{username_env:"AC_DISABLED_FORM_USER",password_env:"AC_DISABLED_FORM_PASSWORD"}}};
      const markup = value => ({by:"markup",tag:"input",attribute:{name:"id",value}});
      const login = signInForm(page,origin,profile,signal,async () => {
        const submit = page.getByRole("button",{name:"Sign in"});
        const target = submit.locator(state === "transparent" ? "span[aria-hidden]" : "span:not([aria-hidden])");
        const opened = context.waitForEvent("page");
        const selection = pickElement(page,"login-submit",signal);
        const picker = await opened;
        const preview = picker.locator("img");
        try {
          await expect(preview).toBeVisible();
          const box = await target.boundingBox();
          await preview.click({position:{x:box.x+box.width/2,y:box.y+box.height/2}});
          await expect(picker.locator("#confirm")).toBeEnabled({timeout:2000});
          await expect(page.locator("#username")).toHaveValue("");
          await expect(page.locator("#password")).toHaveValue("");
          await expect(submit).toBeDisabled();
          expect(submissions).toEqual([]);
          await picker.locator("#confirm").click();
          const selected = await selection;
          try {
            await expect(page.locator("#username")).toHaveValue("");
            await expect(page.locator("#password")).toHaveValue("");
            await expect(submit).toBeDisabled();
            expect(submissions).toEqual([]);
            return {username:markup("username"),password:markup("password"),submit:await ruleFor(page,page,selected,true)};
          } finally { await selected.dispose(); }
        } finally {
          await picker.close().catch(() => {});
          await selection.catch(() => {});
        }
      });
      if (state === "permanent") {
        await expect(login).rejects.toMatchObject({code:"login_submit_unavailable",message:expect.stringContaining("did not become actionable")});
        expect(submissions).toEqual([]);
      } else {
        await login;
        expect(submissions).toEqual([{username:env.AC_DISABLED_FORM_USER,password:env.AC_DISABLED_FORM_PASSWORD,operation:"login"}]);
      }
    } finally {
      for (const [key,value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await browser.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
}
