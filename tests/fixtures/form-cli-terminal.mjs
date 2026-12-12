import { chromium } from "@playwright/test";
import { basename } from "node:path";

// Drive the real CLI and screenshot picker through pipes in scripted tests.
if (basename(process.argv[1] ?? "") === "cli.js") {
  process.stdin.isTTY = true;
  process.stdin.setRawMode = () => {};
  process.stdout.isTTY = true;
  const launch = chromium.launch.bind(chromium);
  let choseWrongSubmit = false;
  chromium.launch = async options => {
    const browser = await launch({...options,headless:true});
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async options => {
      const context = await newContext(options);
      if (process.env.ACCESSCHECK_FIXTURE_TRACE_SETUP === "1") console.error("Fixture context opened");
      context.on("page",picker => {
        const application = context.pages().find(page => page !== picker);
        if (!application) return;
        void (async () => {
          await picker.locator("img").waitFor({state:"visible",timeout:10000});
          const task = await picker.locator("#task").getAttribute("data-task");
          let selector = {"login-username":"#login-user","login-password":"#login-password","login-submit":"#login-submit",
            identity:"#signed-in",ready:"h1",control:"#create",context:"#workspace"}[task];
          if (process.env.ACCESSCHECK_FIXTURE_TRACE_SELECTION === "1") console.error("Fixture selection "+task);
          if (process.env.ACCESSCHECK_FIXTURE_WRONG_SUBMIT === "1") {
            console.error("Fixture selection "+task);
            if (task === "login-submit" && !choseWrongSubmit) {
              selector = "[data-fixture-other]";
              choseWrongSubmit = true;
            }
          }
          if (!selector) throw Error("Unexpected picker task "+task);
          if (process.env.ACCESSCHECK_FIXTURE_CANCEL_PICK === task) {
            await picker.keyboard.press("Escape");
            return;
          }
          const box = await application.locator(selector).boundingBox();
          await picker.locator("img").click({position:{x:box.x+box.width/2,y:box.y+box.height/2}});
          await picker.getByRole("button",{name:"Confirm selection"}).click();
        })().catch(async error => {
          console.error(error.message);
          await picker.close().catch(() => {});
        });
      });
      return context;
    };
    return browser;
  };
}
