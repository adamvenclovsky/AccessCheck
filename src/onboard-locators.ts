import type { Locator, Page } from "@playwright/test";
import { element, locator, type LocatorSpec, type Screen } from "./ui-project.js";
import { diagnosticURL, inspectContainer, reader, Unavailable } from "./ui-observation.js";
import { Back, Cancelled, Prompts } from "./onboard-input.js";

type ElementLocator = Screen["elements"][number]["locator"];
async function enter(prompts:Prompts, key:string, scoped:boolean, identity:boolean):Promise<ElementLocator> {
  const exact = scoped ? ["text",...(identity ? ["account-text"] : [])] : [];
  for (let attempt = 0;; attempt++) {
    await retry(prompts,key,attempt);
    const form = await prompts.choose(key+".form",scoped ? "What kind of element can you see?" : "What kind of page region contains the element?",
      scoped ? ["button","link","label",...exact,"heading","advanced","assistance"] : ["banner","navigation","main","region","group","advanced","assistance"],
      undefined,true,{label:"Input field with a visible label",text:"Visible text","account-text":"The signed-in account name",
        banner:"Page header",navigation:"Navigation area",main:"Main content",region:"Named section",group:"Group",
        advanced:"Advanced rule for finding an element",assistance:"Get technical assistance and save progress"});
    if (form === "assistance") assistance(prompts);
    const kind = form === "advanced" ? await prompts.choose(key+".advanced","Which rule did your technical tester provide?",
      ["test-id","role","label","json"],undefined,true) : form;
    const ask = (field:string,message:string) => prompts.ask(key+"."+field,message,undefined,undefined,undefined,true);
    let value:unknown;
    switch (kind) {
      case "test-id": value = {by:"testId",testId:await ask("testId","Exact data-testid")}; break;
      case "role": {
        const role = await prompts.choose(key+".role","What type of UI element is this? A role here means button, heading or another UI type.",locator.options[0].shape.role.options,undefined,true);
        const name = await prompts.ask(key+".name","Name the page exposes for this element. Leave blank if unnamed.",undefined,() => true,undefined,true);
        value = {by:"role",role,name};
        break;
      }
      case "label": value = {by:"label",label:await ask("label","Exact label shown for the field")}; break;
      case "text": value = {by:"exactText",text:await ask("text","Exact visible text inside the container")}; break;
      case "account-text": value = {by:"exactText",text:{from:"expectedIdentity"}}; break;
      case "json":
        try { value = JSON.parse(await ask("json","Locator JSON")); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          prompts.show("[malformed_locator] Enter a valid JSON object.");
          continue;
        }
        break;
      default:
        value = {by:"role",role:kind,name:await prompts.ask(key+".name",
          scoped ? "What words appear on it? Copy the wording exactly, for example Archive." :
            "What name identifies this region? For example Document. Leave blank if unnamed.",
          undefined,value => !scoped || Boolean(value),undefined,true)};
    }
    const result = (scoped ? element.shape.locator : locator).safeParse(value);
    if (result.success) return result.data;
    prompts.show("[malformed_locator] "+result.error.issues.map(i => i.message).join(" "));
  }
}

function assistance(prompts:Prompts):never {
  prompts.show("Saved answers are kept. Ask a technical tester for a unique region and an element rule for this page. Start onboarding in the same folder to continue.");
  throw new Cancelled();
}

async function retry(prompts:Prompts,key:string,attempts:number) {
  if (attempts < 2) return;
  const choice = await prompts.choose(key+".retry","The page still did not give one usable match.",
    ["revise","earlier","assistance"],"assistance",true,
    {revise:"Try another rule",earlier:"Review earlier answers",assistance:"Save and stop for technical assistance"});
  if (choice === "earlier") throw new Back();
  if (choice === "assistance") assistance(prompts);
}

async function approve(prompts:Prompts,key:string,found:Locator) {
  const visible = await found.isVisible();
  const description = await found.evaluate(node => {
    const role = node.getAttribute("role");
    return node.tagName.toLowerCase()+(role ? " (role "+role+")" : "");
  },undefined,{timeout:1000});
  prompts.show(`1 match. ${description}, ${visible ? "visible" : "hidden"}.`);
  const highlight = visible ? await found.highlight().catch(() => undefined) : undefined;
  try { return await prompts.choose(key+".accept","Is this the element you meant?",["accept","revise"],"accept",true) === "accept"; }
  catch (error) { if (error instanceof Back) return false; throw error; }
  finally { await highlight?.dispose().catch(() => {}); }
}

export async function mapContainer(prompts:Prompts,page:Page,key:string,message:string):Promise<LocatorSpec> {
  prompts.show(message);
  for (let attempt = 0;; attempt++) {
    await retry(prompts,key,attempt);
    prompts.show(`Searching ${diagnosticURL(page.url())} for the ${key} region.`);
    const spec = locator.parse(await prompts.form(() => enter(prompts,key,false,false)));
    const {found,count} = await inspectContainer(page,spec);
    if (!found) prompts.show(count ? `[container_ambiguous] ${count} matches. Name a more specific region.` : "[container_missing] 0 matches. Check the region name and whether the correct page has loaded.");
    else if (!await found.isVisible()) prompts.show("[container_hidden] 1 match. Choose a visible container.");
    else if (await approve(prompts,key,found)) return spec;
  }
}

export async function mapElement(prompts:Prompts,page:Page,screen:Screen,key:string,expectedIdentity:string,
  message:string, options:{defaultScope:string; allowAbsent?:boolean; requireVisible?:boolean}) {
  prompts.show(message);
  for (let attempt = 0;; attempt++) {
    await retry(prompts,key,attempt);
    const mapped = await prompts.form(async () => {
      const within = key === "identity" ? "account" : await prompts.choose(key+".within","Which part of the page includes it?",screen.containers.map(c => c.id),options.defaultScope,true,
        {account:"Account area",detail:"Item details"});
      prompts.show(`Searching ${diagnosticURL(page.url())} in the ${within === "account" ? "account area" : "item details"}.`);
      return {id:key,within,locator:await enter(prompts,key,true,key === "identity")};
    });
    try {
      const found = await reader(page,{...screen,elements:[mapped]},expectedIdentity)(key);
      if (!found) {
        prompts.show("[absent] 0 matches. Check the exact wording, the selected page area and whether this account can see the element.");
        if (options.allowAbsent && await prompts.choose(key+".accept",
          "Keep this rule for the other account or an element expected to be missing?",["accept","revise"],"revise",true) === "accept") return mapped;
      } else if (options.requireVisible && !await found.isVisible()) prompts.show("[hidden] 1 match. Choose visible evidence.");
      else if (await approve(prompts,key,found)) return mapped;
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      prompts.show(`[${error.code}] ${error.detail ?? error.message}`);
    }
  }
}
