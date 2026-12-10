import type { Locator, Page } from "@playwright/test";
import { element, locator, type LocatorSpec, type Screen } from "./ui-project.js";
import { inspectContainer, reader, Unavailable } from "./ui-observation.js";
import { Prompts } from "./onboard-input.js";

type ElementLocator = Screen["elements"][number]["locator"];
async function enter(prompts:Prompts, key:string, scoped:boolean, identity:boolean):Promise<ElementLocator> {
  const exact = scoped ? ["text",...(identity ? ["account-text"] : [])] : [];
  for (;;) {
    const form = await prompts.choose(key+".form","How should AccessCheck find it?",["test-id","role","label",...exact,"json"],"test-id",true);
    const ask = (field:string,message:string) => prompts.ask(key+"."+field,message,undefined,undefined,undefined,true);
    let value:unknown;
    switch (form) {
      case "test-id": value = {by:"testId",testId:await ask("testId","Exact data-testid")}; break;
      case "role": {
        const role = await prompts.choose(key+".role","Accessible role",locator.options[0].shape.role.options,undefined,true);
        const name = await prompts.ask(key+".name","Exact accessible name (empty if unnamed)",undefined,() => true,undefined,true);
        value = {by:"role",role,name};
        break;
      }
      case "label": value = {by:"label",label:await ask("label","Exact label shown for the field")}; break;
      case "text": value = {by:"exactText",text:await ask("text","Exact visible text inside the container")}; break;
      case "account-text": value = {by:"exactText",text:{from:"expectedIdentity"}}; break;
      default:
        try { value = JSON.parse(await ask("json","Locator JSON")); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          prompts.show("[malformed_locator] Enter a valid JSON object.");
          continue;
        }
    }
    const result = (scoped ? element.shape.locator : locator).safeParse(value);
    if (result.success) return result.data;
    prompts.show("[malformed_locator] "+result.error.issues.map(i => i.message).join(" "));
  }
}

async function approve(prompts:Prompts,key:string,page:Page,found:Locator) {
  const visible = await found.isVisible();
  const description = await found.evaluate(node => {
    const role = node.getAttribute("role");
    return node.tagName.toLowerCase()+(role ? " (role "+role+")" : "");
  },undefined,{timeout:1000});
  prompts.show(`1 match. ${description}, ${visible ? "visible" : "hidden"}.`);
  const highlight = visible ? await found.highlight().catch(() => undefined) : undefined;
  try { return await prompts.choose(key+".accept","Use this mapping?",["accept","revise"],"accept",true) === "accept"; }
  finally { await highlight?.dispose().catch(() => {}); }
}

export async function mapContainer(prompts:Prompts,page:Page,key:string,message:string):Promise<LocatorSpec> {
  prompts.show(message);
  while (true) {
    const spec = locator.parse(await enter(prompts,key,false,false));
    const {found,count} = await inspectContainer(page,spec);
    if (!found) prompts.show(count ? `[container_ambiguous] ${count} matches. Choose a unique container.` : "[container_missing] 0 matches on this screen.");
    else if (!await found.isVisible()) prompts.show("[container_hidden] 1 match. Choose a visible container.");
    else if (await approve(prompts,key,page,found)) return spec;
  }
}

export async function mapElement(prompts:Prompts,page:Page,screen:Screen,key:string,expectedIdentity:string,
  message:string, options:{defaultScope:string; allowAbsent?:boolean; requireVisible?:boolean}) {
  prompts.show(message);
  while (true) {
    const within = await prompts.choose(key+".within","Which container includes it?",screen.containers.map(c => c.id),options.defaultScope,true);
    const mapped = {id:key,within,locator:await enter(prompts,key,true,key === "identity")};
    try {
      const found = await reader(page,{...screen,elements:[mapped]},expectedIdentity)(key);
      if (!found) {
        prompts.show("[absent] 0 matches in "+within+".");
        if (options.allowAbsent && await prompts.choose(key+".accept",
          "This profile expects absence. Keep the mapping for live checks?",["accept","revise"],"revise",true) === "accept") return mapped;
      } else if (options.requireVisible && !await found.isVisible()) prompts.show("[hidden] 1 match. Choose visible evidence.");
      else if (await approve(prompts,key,page,found)) return mapped;
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      prompts.show(`[${error.code}] ${error.detail ?? error.message}`);
    }
  }
}
