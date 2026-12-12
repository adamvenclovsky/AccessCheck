import type { ElementHandle, Locator, Page } from "@playwright/test";
import { Back, Cancelled, Prompts } from "./onboard-input.js";
import { loginSetupFailure } from "./form-login.js";
import { locate, reader, Unavailable } from "./ui-observation.js";
import type { LocatorSpec, Screen } from "./ui-project.js";

type Point = {x:number;y:number};
type AccountReference = {name:string;node:ElementHandle<Element>};
export type PickTask = "identity" | "account" | "ready" | "context" | "object" | "control" | "row" | "login-username" | "login-password" | "login-submit";
const instructions:Record<PickTask,string> = {
  "login-username":"Select the username or email input.",
  "login-password":"Select the password input on the sign-in form.",
  "login-submit":"Select the sign-in button. A greyed-out button can also be selected. AccessCheck will fill the fields before using it during sign-in.",
  identity:"Select your signed-in name or account ID, for example Morgan Vale in the account area. This confirms who is signed in. Choose the account name itself.",
  account:"Select the small area around your signed-in name. This keeps the check from finding that name in a document or elsewhere on the page.",
  ready:"Select a heading or marker specific to this page's content, for example Document library. Avoid the sidebar or a header shown on every page. This confirms the page has loaded before checking permissions.",
  context:"Select the active workspace, team or organization name, for example Field notes. This confirms you are working in the intended place.",
  object:"Select the name or number of this particular item, for example D-7. A heading such as Documents identifies the page, while D-7 identifies the document.",
  control:"Select the button, link or field whose availability you want to check, for example Archive. You can point to its icon or text.",
  row:"Select a blank part of the row or card containing both the item name and control, for example the D-7 card with Archive. This ties the check to that item.",
};

const pickerHTML = `<!doctype html><html lang="en"><meta charset="utf-8"><title>AccessCheck selection mode</title>
<style>
body { margin: 0; background: #e8edf5; color: #17233c; font: 16px system-ui, sans-serif }
header { position: sticky; z-index: 3; top: 0; padding: 12px 18px; background: #142442; color: white }
h1 { font-size: 19px; margin: 0 0 6px }
p { margin: 5px 0 }
button { font: inherit; margin: 4px 8px 0 0; padding: 5px 12px; cursor: pointer }
#surface { position: relative; width: max-content; cursor: crosshair }
img { display: block; max-width: 100%; user-select: none }
#outline { position: absolute; pointer-events: none; box-sizing: border-box; border: 3px solid #1268ee; background: #1268ee22 }
#reference { position: absolute; pointer-events: none; box-sizing: border-box; border: 2px dashed #a14800 }
</style>
<header><h1>AccessCheck selection mode</h1><p id="account"></p><p id="task"></p>
<p>Selecting in the preview does not activate the application control. To use the keyboard, focus the preview, move with the arrow keys and press Enter. Press Escape to cancel.</p>
<p id="preview" role="status">Preparing preview from the application...</p>
<button id="confirm" disabled>Confirm selection</button><button id="again" disabled>Select again</button><button id="refresh" disabled>Refresh preview from the application</button><button id="cancel">Cancel selection</button><button id="return">Return to application</button><button id="exit">Save and exit</button>
<details><summary>Help</summary><p id="help"></p><p>Use Return to application to reveal the element manually, then reopen the preview. Mapping steps cannot replay menus during a run.</p></details></header>
<div id="surface" hidden tabindex="0" aria-label="Page preview"><img alt="Snapshot of the application page" draggable="false"><div id="reference" hidden></div><div id="outline" hidden></div></div>
<script>
const surface = document.querySelector('#surface'), image = surface.querySelector('img');
const outline = document.querySelector('#outline'), preview = document.querySelector('#preview');
const confirm = document.querySelector('#confirm'), again = document.querySelector('#again');
const refresh = document.querySelector('#refresh');
let point, locked = false, revision = 0, ready = false;
window.previewState = (state,message) => {
  revision++;
  ready = state === 'ready';
  locked = false;
  point = undefined;
  surface.hidden = !ready;
  outline.hidden = true;
  confirm.disabled = again.disabled = true;
  refresh.disabled = state === 'loading';
  preview.textContent = message;
};
refresh.onclick = () => {
  window.previewState('loading','Preparing preview from the application...');
  window.accessCheckChoice('refresh');
};
const limit = (value, max) => Math.round(Math.max(0, Math.min(value, max - 1)));
async function show(x,y,select) {
  if (!ready || locked) return;
  point = {x:limit(x,image.naturalWidth),y:limit(y,image.naturalHeight)};
  const request = ++revision;
  if (select) locked = true;
  let hit;
  try { hit = await window.accessCheckPreview(point,select); }
  catch { hit = {failure:true,description:'The application preview could not be inspected. Refresh it before selecting.'}; }
  if (request !== revision) return;
  if (hit.failure) { window.previewState('failed',hit.description); return; }
  outline.hidden = !hit.rect;
  if (hit.rect) Object.assign(outline.style,{left:hit.rect.x+'px',top:hit.rect.y+'px',width:hit.rect.width+'px',height:hit.rect.height+'px'});
  preview.textContent = hit.description;
  if (select) { confirm.disabled = !hit.rect; again.disabled = false; if (hit.rect) confirm.focus(); else again.focus(); }
}
let frame = 0;
surface.addEventListener('pointermove',event => {
  if (!ready || locked || frame || event.target !== image) return;
  frame = requestAnimationFrame(() => { frame = 0; void show(event.offsetX,event.offsetY,false); });
});
image.addEventListener('click',event => void show(event.offsetX,event.offsetY,true));
surface.addEventListener('keydown',event => {
  const offsets = {ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16],Enter:[0,0]};
  if (!(event.key in offsets)) return;
  event.preventDefault();
  const start = point ?? {x:image.naturalWidth/2,y:image.naturalHeight/2};
  const [dx,dy] = offsets[event.key];
  void show(start.x+dx,start.y+dy,event.key==='Enter');
  surface.scrollIntoView({block:'nearest'});
});
confirm.onclick = () => { if (ready && !confirm.disabled && point) window.accessCheckChoice(point); };
again.onclick = () => { locked = false; confirm.disabled = again.disabled = true; outline.hidden = true; preview.textContent = 'Point to another element.'; surface.focus(); };
const cancel = () => window.accessCheckChoice(null);
document.querySelector('#cancel').onclick = cancel;
document.querySelector('#return').onclick = () => window.accessCheckChoice('application');
document.querySelector('#exit').onclick = () => window.accessCheckChoice('exit');
document.addEventListener('keydown',event => { if(event.key==='Escape') cancel(); });
</script>`;

function hitElement({point,task}:{point:Point;task:PickTask}) {
  const node = document.elementFromPoint(point.x,point.y);
  function supported(element:Element) {
    if (element.closest("iframe,frame,canvas,object,embed,video,select option,[contenteditable=true]")) return false;
    for (let ancestor:Element|null = element; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.getRootNode() !== document || ancestor.shadowRoot || ancestor.localName.includes("-")) return false;
    }
    return true;
  }
  if (!node || !supported(node)) return null;
  if (task === "login-username") return node instanceof HTMLInputElement && ["text","email","tel","search"].includes(node.type) ? node : null;
  if (task === "login-password") return node instanceof HTMLInputElement && node.type === "password" ? node : null;
  if (node.closest("input[type=password]")) return null;
  if (task === "control" || task === "login-submit") {
    const controls = task === "login-submit" ? "button,input[type=submit],input[type=button],input[type=image],[role=button]" :
      "button,a[href],input,textarea,select,[role=button],[role=link],[role=checkbox],[role=switch],[role=tab],[role=combobox],[role=menuitem]";
    const direct = node.closest(controls);
    if (direct) return direct;
    const enclosesPoint = (rect:DOMRect) => point.x >= rect.left && point.x < rect.right &&
      point.y >= rect.top && point.y < rect.bottom;
    // Pointer-transparent controls are skipped by elementFromPoint. Stay inside the
    // hit area so an unrelated foreground element cannot select a control behind it.
    const matches = Array.from(node.querySelectorAll(controls)).filter(control => {
      if (getComputedStyle(control).pointerEvents !== "none" || !supported(control) ||
          !control.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
          !Array.from(control.getClientRects()).some(enclosesPoint)) return false;
      for (let parent = control.parentElement; parent && parent !== node; parent = parent.parentElement) {
        const {overflowX,overflowY} = getComputedStyle(parent);
        const rect = parent.getBoundingClientRect();
        if ((overflowX !== "visible" && (point.x < rect.left || point.x >= rect.right)) ||
            (overflowY !== "visible" && (point.y < rect.top || point.y >= rect.bottom))) return false;
      }
      return true;
    });
    return matches.length === 1 ? matches[0]! : null;
  }
  if (task === "ready" && node.closest("a[href],button,input,select,textarea,[role=button],[role=link]")) return null;
  if (task === "row") return node.closest("tr,li,article,[role=row],[role=listitem]") ?? node;
  return node instanceof HTMLElement && !node.matches("html,body") ? node : null;
}

function selectionInstruction(task:PickTask,controlLabel?:string) {
  return task === "control" && controlLabel ?
    `Point to ${controlLabel} or its icon. A greyed-out control can still be selected.` : instructions[task];
}

const previewTimeout = 5000;

function visibleApplicationContent() {
  if (!document.body) return false;
  const onScreen = (rect:DOMRect) => rect.width > 0 && rect.height > 0 &&
    rect.right > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.left < innerWidth;
  const visible = (element:Element) =>
    element.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true});
  const walker = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!node.textContent?.trim() || !parent || !visible(parent)) continue;
    range.selectNodeContents(node);
    if (Array.from(range.getClientRects()).some(onScreen)) return true;
  }
  return Array.from(document.querySelectorAll("img,svg,input:not([type=hidden]),textarea,select,button"))
    .some(element => (!(element instanceof HTMLImageElement) || element.complete && element.naturalWidth > 0) &&
      visible(element) && onScreen(element.getBoundingClientRect()));
}

function applicationClosed() {
  return new Unavailable("The application window closed or stopped responding.","window_closed");
}

export class PickerClosed extends Back {}

export async function pickElement(page:Page,task:PickTask,signal:AbortSignal,reference?:AccountReference,
  controlLabel?:string,identity?:string,expectedURL = page.url()):Promise<ElementHandle<Element>> {
  signal.throwIfAborted();
  if (page.isClosed()) throw applicationClosed();
  const picker = await page.context().newPage().catch(() => {
    signal.throwIfAborted();
    if (page.isClosed() || page.context().browser()?.isConnected() === false) throw applicationClosed();
    throw new Unavailable("Chromium could not open the selection tab. Reopen selection from the application.","preview_render");
  });
  type Choice = Point|null|"application"|"exit"|"refresh"|"picker-closed"|"picker-crashed"|"app-closed";
  let choose:(point:Choice)=>void = () => {};
  let screenshot:Buffer|undefined;
  let sourceClosed = false;
  const lostSource = () => { sourceClosed = true; choose("app-closed"); };
  const abort = () => { void picker.close().catch(() => {}); };
  page.on("close",lostSource);
  page.on("crash",lostSource);
  picker.once("close",() => choose("picker-closed"));
  picker.once("crash",() => choose("picker-crashed"));
  signal.addEventListener("abort",abort,{once:true});

  const status = (state:string,message:string) => picker.evaluate(({state,message}) => {
    (window as unknown as {previewState:(state:string,message:string)=>void}).previewState(state,message);
  },{state,message});
  const checkSource = () => {
    if (sourceClosed || page.isClosed()) throw applicationClosed();
    if (page.url() !== expectedURL)
      throw new Unavailable("The application left the prepared address. Return to that page before refreshing.","selection_stale");
  };
  const capture = async () => {
    const hasLoginInputs = task.startsWith("login-") || await page.locator('input[type="password"]').count() > 0;
    return page.screenshot({scale:"css",timeout:previewTimeout,
      mask:hasLoginInputs ? [page.locator('input:not([type="submit"],[type="button"],[type="image"]),textarea,[contenteditable]')] : undefined});
  };
  const previewChanged = async () => {
    checkSource();
    return !screenshot?.equals(await capture());
  };
  const prepare = async () => {
    screenshot = undefined;
    try {
      checkSource();
      const visibleContent = await page.waitForFunction(visibleApplicationContent,undefined,{polling:100,timeout:previewTimeout}).catch(error => {
        checkSource();
        if (error instanceof Error && error.name === "TimeoutError")
          throw new Unavailable("Timed out waiting for visible application content. Refresh when the prepared page has rendered.","preview_timeout");
        throw error;
      });
      await visibleContent.dispose();
      if (picker.isClosed() || signal.aborted) return;
      const image = await capture().catch(error => {
        checkSource();
        throw new Unavailable(error instanceof Error && error.name === "TimeoutError" ?
          "Timed out capturing the application page." : "Chromium could not capture the application page.","preview_capture");
      });
      checkSource();
      const anchor = reference && await reference.node.boundingBox();
      await picker.evaluate(({data,anchor}) => {
        const image = document.querySelector("img")!;
        if (image.src.startsWith("blob:")) URL.revokeObjectURL(image.src);
        const bytes = Uint8Array.from(atob(data),char => char.charCodeAt(0));
        image.src = URL.createObjectURL(new Blob([bytes],{type:"image/png"}));
        const outline = document.querySelector<HTMLElement>("#reference")!;
        outline.hidden = !anchor;
        if (anchor) Object.assign(outline.style,{left:anchor.x+"px",top:anchor.y+"px",width:anchor.width+"px",height:anchor.height+"px"});
      },{data:image.toString("base64"),anchor});
      const decoded = await picker.waitForFunction(() => document.querySelector("img")!.complete,undefined,{timeout:previewTimeout}).catch(() => {
        throw new Unavailable("Timed out displaying the preview image. Refresh the preview to try again.","preview_timeout");
      });
      await decoded.dispose();
      const rendered = await picker.evaluate(() => {
        const image = document.querySelector("img")!;
        if (!image.naturalWidth || !image.naturalHeight) return "decode";
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 96;
        const context = canvas.getContext("2d")!;
        context.drawImage(image,0,0,canvas.width,canvas.height);
        const pixels = new Uint32Array(context.getImageData(0,0,canvas.width,canvas.height).data.buffer);
        return pixels.some(pixel => pixel !== pixels[0]) ? "ready" : "blank";
      });
      if (rendered !== "ready") throw new Unavailable(rendered === "blank" ?
        "Chromium captured a blank application preview. Check the application tab, then refresh." :
        "The preview image could not be displayed. Refresh the preview to try again.","preview_render");
      checkSource();
      screenshot = image;
      await status("ready","Point to an element.");
    } catch (error) {
      if (picker.isClosed() || sourceClosed || signal.aborted) return;
      const problem = error instanceof Unavailable ? error :
        new Unavailable("The application preview could not be prepared. Refresh it to try again.","preview_render");
      const message = task.startsWith("login-") ? loginSetupFailure(problem,"preview",expectedURL,page,previewTimeout).detail : undefined;
      await status("failed",message ?? problem.message);
    }
  };

  try {
    await picker.route(/^https?:\/\//u,route => route.abort());
    await picker.exposeFunction("accessCheckChoice",(choice:Choice) => choose(choice));
    await picker.exposeFunction("accessCheckPreview",async (point:Point,selected:boolean) => {
      if (!screenshot || (selected ? await previewChanged() : page.url() !== expectedURL))
        return {failure:true,description:"The application page changed. Refresh the preview before selecting."};
      const handle = await page.evaluateHandle(hitElement,{point,task});
      try {
        const node = handle.asElement();
        if (!node) return {description:task === "control" ?
          "No supported control selected at this point. Choose Select again and point to the visible control, its text or its icon." :
          "No supported element selected at this point. Choose Select again and point to a visible part of the page."};
        return await node.evaluate((element,task) => {
          const {x,y,width,height} = element.getBoundingClientRect();
          const safeText = task === "account" || task === "row" || element.matches("input,textarea,select") ? "" :
            ((element as HTMLElement).innerText ?? "").trim().replace(/\s+/gu," ").slice(0,80);
          return {rect:{x,y,width,height},description:safeText ? `Selected preview: ${safeText}` : `Selected preview: ${task === "account" ? "account area" : task === "row" ? "item area" : element.localName}`};
        },task);
      } finally { await handle.dispose(); }
    });
    let selection = new Promise<Choice>(resolve => { choose = resolve; });
    await picker.setContent(pickerHTML,{timeout:previewTimeout});
    await picker.evaluate(({message,task,identity,help}) => {
      const taskMessage = document.querySelector<HTMLElement>("#task")!;
      taskMessage.textContent = message;
      taskMessage.dataset.task = task;
      document.querySelector("#account")!.textContent = identity ? "Active account "+identity : "";
      document.querySelector("#help")!.textContent = help;
    },{task,identity,help:instructions[task],message:reference ?
      `You selected ${reference.name}, outlined with a dashed border. Point to the surrounding area. Its highlight must enclose the name.` : selectionInstruction(task,controlLabel)});
    await picker.bringToFront();
    if (sourceClosed || page.isClosed()) throw applicationClosed();
    let refresh = true;
    for (;;) {
      if (refresh) {
        const preparation = prepare();
        // Keep Return, Cancel and Save and exit available while Chromium is capturing.
        const first = await Promise.race([preparation.then(() => "prepared" as const),selection]);
        if (first !== "prepared") selection = Promise.resolve(first);
      }
      const point = await selection;
      signal.throwIfAborted();
      if (sourceClosed || page.isClosed() || point === "app-closed") throw applicationClosed();
      if (point === "picker-closed") {
        if (task.startsWith("login-")) throw new Unavailable("The login selection tab closed.","window_closed");
        throw new PickerClosed("The selection tab closed.");
      }
      if (point === "picker-crashed") throw new Unavailable("Chromium stopped displaying the selection tab.","preview_render");
      if (point === null) throw new Back();
      if (point === "exit") throw new Cancelled();
      if (point === "application") throw new Unavailable("The application tab is open. Reveal the element manually, then reopen selection.","selection_returned");
      selection = new Promise<Choice>(resolve => { choose = resolve; });
      if (point === "refresh") { refresh = true; continue; }
      refresh = false;
      try {
        if (await previewChanged()) {
          await status("failed","The application page changed. Refresh the preview before selecting.");
          continue;
        }
        const handle = await page.evaluateHandle(hitElement,{point,task});
        const node = handle.asElement();
        if (node) return node as ElementHandle<Element>;
        await handle.dispose();
        await status("failed","The selected element is no longer available. Refresh the preview before selecting.");
      } catch (error) {
        if (sourceClosed || page.isClosed()) throw applicationClosed();
        await status("failed",error instanceof Unavailable ? error.message : "The selection could not be verified. Refresh the preview.");
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (sourceClosed || page.isClosed()) throw applicationClosed();
    if (error instanceof Back || error instanceof Cancelled || error instanceof Unavailable) throw error;
    if (picker.isClosed()) throw new PickerClosed("The selection tab closed.");
    throw new Unavailable("Chromium could not display the selection tab. Reopen selection from the application.","preview_render");
  } finally {
    signal.removeEventListener("abort",abort);
    page.off("close",lostSource);
    page.off("crash",lostSource);
    await picker.close().catch(() => {});
    await page.bringToFront().catch(() => {});
  }
}

export async function retryControlSelection(prompts:Prompts) {
  const action = await prompts.choose("control.retry","How would you like to continue?",
    ["retry","back-step","finish"],"finish",true,
    {retry:"Try selecting again", "back-step":"Go back",finish:"Save progress and exit"});
  if (action === "back-step") throw new Back();
  if (action === "finish") throw new Cancelled();
}

export async function select(prompts:Prompts,page:Page,task:PickTask,reference?:AccountReference,controlLabel?:string,
  identity?:string):Promise<ElementHandle<Element>> {
  prompts.show(selectionInstruction(task,controlLabel));
  const expectedURL = page.url();
  for (;;) {
    if (!prompts.directSelection) await prompts.choose("pick."+task,
      "Open selection mode once the element is visible. Confirm in the preview, select again, or press Escape to return.",
      ["select"],"select",true,{select:"Select in browser"});
    try { return await pickElement(page,task,prompts.signal,reference,controlLabel,identity,expectedURL); }
    catch (error) {
      if (!(error instanceof Unavailable) || error.code === "window_closed") throw error;
      prompts.show(error.message);
      if (prompts.directSelection) {
        const action = await prompts.choose("pick.reopen","When the element is visible in the application, reopen selection.",
          ["reopen","finish"],"finish",true,{reopen:"Reopen selection",finish:"Save progress and exit"});
        if (action === "finish") throw new Cancelled();
      } else if (task === "control") await retryControlSelection(prompts);
    }
  }
}

export async function candidates(node:ElementHandle<Element>,withText:boolean):Promise<LocatorSpec[]> {
  return node.evaluate((element,withText) => {
    const tag = element.localName;
    const result:LocatorSpec[] = [];
    const stable = (value:string|null):value is string => Boolean(value && value.length < 100 &&
      !/(?:[a-f0-9]{8,}|\d{4,}|^:r|^css-[a-z\d]+$)/iu.test(value));
    const testId = element.getAttribute("data-testid");
    if (stable(testId)) result.push({by:"testId",testId});
    for (const name of ["id","name","aria-label","class"] as const) {
      const values = name === "class" ? Array.from(element.classList) : [element.getAttribute(name)];
      for (const value of values) if (stable(value)) result.push({by:"markup",tag,attribute:{name,value}});
    }
    const text = (element.matches("input,textarea,[contenteditable]") ? "" : (element as HTMLElement).innerText ?? "").trim().replace(/\s+/gu," ");
    const submit = element instanceof HTMLInputElement && ["submit","button","reset"].includes(element.type);
    const name = element.getAttribute("aria-label") || (submit ? element.value : text);
    const role = tag === "button" || submit ? "button" : tag === "a" ? "link" : /^h[1-6]$/u.test(tag) ? "heading" : undefined;
    if (withText && role && stable(name)) {
      const firstClass = result.findIndex(spec => spec.by === "markup" && spec.attribute?.name === "class");
      result.splice(firstClass < 0 ? result.length : firstClass,0,{by:"role",role,name});
    }
    if (withText && stable(text)) result.push({by:"markup",tag,text});
    if (!withText) result.push({by:"markup",tag});
    return result;
  },withText);
}

export async function matchesNode(locator:Locator,node:ElementHandle<Element>) {
  return await locator.count() === 1 && await locator.evaluate((element,target) => element === target,node,{timeout:1000});
}

export async function ruleFor(page:Page,scope:Page | Locator,node:ElementHandle<Element>,withText:boolean,contains?:string) {
  const options = (await candidates(node,withText)).flatMap(spec => {
    if (!contains) return [spec];
    if (spec.by === "markup") return [{...spec,contains}];
    return [];
  });
  for (const spec of options) {
    if (await matchesNode(locate(scope,spec,page),node)) return spec;
  }
}

export async function confirmedElement(page:Page,screen:Screen,id:string,identity:string,node:ElementHandle<Element>) {
  try {
    const found = await reader(page,screen,identity)(id);
    return found && await matchesNode(found,node);
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
    return false;
  }
}
