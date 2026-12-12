import { createServer } from "node:http";
import { test, expect } from "@playwright/test";
import { signInForm } from "../dist/form-login.js";
import { pickElement, ruleFor } from "../dist/onboard-picker.js";
import { launchUI } from "../dist/ui-observation.js";

async function listen(handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  return {origin:"http://127.0.0.1:"+server.address().port,close:async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }};
}

for (const kind of ["form","button","rejected","unverified","redirect","outside"]) {
  test(`one-page JavaScript sign-in ${kind}`,async () => {
    const submissions = [], outsideRequests = [];
    const outside = await listen((request,response) => {
      outsideRequests.push(request.method);
      response.writeHead(200).end();
    });
    const app = await listen(async (request,response) => {
      if (request.url === "/authenticate") {
        let body = "";
        for await (const chunk of request) body += chunk;
        submissions.push(JSON.parse(body));
        if (kind === "redirect") return response.writeHead(307,{location:outside.origin+"/redirected"}).end();
        return response.writeHead(kind === "rejected" ? 401 : 200).end("done");
      }
      const wrapper = kind === "form" ? "form" : "section";
      response.writeHead(200,{"content-type":"text/html"}).end(`<!doctype html>
        <h1>Library access</h1><${wrapper} id="login">
          <label>Email <input id="email" type="email"></label>
          <label>Password <input id="password" type="password"></label>
          <button type="${kind === "form" ? "submit" : "button"}" disabled>Sign in</button>
        </${wrapper}>
        <p id="identity" hidden></p>
        <script>
          const login = document.querySelector("#login");
          const button = login.querySelector("button");
          login.addEventListener("input",() => { button.disabled = !email.value || !password.value; });
          ${kind === "form" ? "login" : "button"}.addEventListener("${kind === "form" ? "submit" : "click"}", async event => {
            event.preventDefault();
            const response = await fetch("${kind === "outside" ? outside.origin+"/outside" : "/authenticate"}",{
              method:"POST",body:JSON.stringify({username:email.value,password:password.value})
            }).catch(() => undefined);
            if (response?.ok && ${kind !== "unverified"}) {
              document.querySelector("#identity").textContent = "Local Reader";
              document.querySelector("#identity").hidden = false;
              if (${kind !== "button"}) login.hidden = true;
            }
          });
        </script>`);
    });
    const browser = await launchUI();
    const signal = new AbortController().signal;
    const env = {AC_JS_FIXTURE_USER:"reader@example.test",AC_JS_FIXTURE_PASSWORD:"fictional-js-secret"};
    const previous = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]));
    Object.assign(process.env,env);
    try {
      const context = await browser.newContext({serviceWorkers:"block"});
      const page = await context.newPage();
      const profile = {id:"reader",expectedIdentity:"Local Reader",authMode:"form",form:{page:"/login",timeoutMs:1500,
        credentials:{username_env:"AC_JS_FIXTURE_USER",password_env:"AC_JS_FIXTURE_PASSWORD"}}};
      const input = value => ({by:"markup",tag:"input",attribute:{name:"id",value}});
      const login = signInForm(page,app.origin,profile,signal,async () => {
        const opened = context.waitForEvent("page");
        const selection = pickElement(page,"login-submit",signal);
        const picker = await opened;
        try {
          const preview = picker.locator("img");
          await expect(preview).toBeVisible();
          const box = await page.getByRole("button",{name:"Sign in"}).boundingBox();
          await preview.click({position:{x:box.x+box.width/2,y:box.y+box.height/2}});
          await picker.locator("#confirm").click();
          const element = await selection;
          try {
            expect(submissions).toEqual([]);
            await expect(page.locator("#email")).toHaveValue("");
            await expect(page.locator("#password")).toHaveValue("");
            return {username:input("email"),password:input("password"),submit:await ruleFor(page,page,element,true)};
          } finally { await element.dispose(); }
        } finally {
          await picker.close().catch(() => {});
          await selection.catch(() => {});
        }
      },undefined,undefined,async candidate => kind === "button" && await candidate.locator("#identity").isVisible());
      const code = {rejected:"form_login_failed",unverified:"login_verification_timeout",redirect:"login_unsupported",outside:"login_unsupported"}[kind];
      if (code) {
        const failure = await login.catch(error => error);
        expect(failure).toMatchObject({code});
        expect(failure.message).not.toContain(env.AC_JS_FIXTURE_PASSWORD);
      } else {
        await login;
        await expect(page).toHaveURL(app.origin+"/login");
        await expect(page.locator("#identity")).toHaveText("Local Reader");
      }
      expect(submissions).toEqual(kind === "outside" ? [] :
        [{username:env.AC_JS_FIXTURE_USER,password:env.AC_JS_FIXTURE_PASSWORD}]);
      expect(outsideRequests).toEqual([]);
    } finally {
      for (const [key,value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await browser.close();
      await app.close();
      await outside.close();
    }
  });
}
