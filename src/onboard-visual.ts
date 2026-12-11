import type { ElementHandle, Page } from "@playwright/test";
import { Back, Cancelled, Prompts } from "./onboard-input.js";
import { candidates, confirmedElement, matchesNode, retryControlSelection, ruleFor, select, type PickTask } from "./onboard-picker.js";
import { inspectContainer, locate, reader, Unavailable } from "./ui-observation.js";
import type { LocatorSpec, Screen } from "./ui-project.js";

type Mapping = {container?:Screen["containers"][number]; element:Screen["elements"][number]; text?:string};
const pageRule:LocatorSpec = {by:"markup",tag:"body"};

async function selectedText(node:ElementHandle<Element>) {
  const text = (await node.evaluate(node => (node as HTMLElement).innerText ?? "")).trim();
  return text && text.length <= 160 && !text.includes("\n") ? text : undefined;
}

export class ReviewIdentity extends Back {}

type IdentityProposal = {mapping:Mapping; screen:Screen};
const accountWords = /(?:^|[^a-z])(?:account|profile|avatar|identity|user-menu)(?:[^a-z]|$)/iu;

async function proposeIdentity(page:Page,area:ElementHandle<Element>,name:ElementHandle<Element>,
  identity:string,automatic:boolean):Promise<IdentityProposal | string> {
  const shape = await area.evaluate((region,target) => ({
    same:region === target,
    contains:region.contains(target),
    content:!!region.closest("main,article,table,[role=main],[role=grid]"),
    broad:region.matches("main,article,table,[role=main],[role=grid]") ||
      !!region.querySelector("main,article,table,[role=main],[role=grid]"),
    labels:["Account","My account","Profile","Signed in as"].filter(label =>
      Array.from(region.querySelectorAll("span,div,label,strong")).some(element => element !== target &&
        !element.contains(target) && (element as HTMLElement).innerText?.trim() === label)),
  }),name);
  if (shape.same) return "You selected the name itself. The surrounding area must include the outlined name.";
  if (!shape.contains) return "The selected area does not contain the outlined account name.";
  if (shape.broad) return "The selected area includes the main page content. Choose the smaller area around the signed-in name.";
  if (automatic && shape.content) return "This area is inside the page content.";
  const rules = await candidates(area,false);
  const scoped = rules.filter(rule => {
    if (rule.by === "testId") return !automatic || accountWords.test(rule.testId);
    if (rule.by !== "markup") return false;
    if (!rule.attribute) return ["header","nav"].includes(rule.tag);
    return !automatic || accountWords.test(rule.attribute.value);
  });
  for (const label of shape.labels)
    for (const rule of rules)
      if (rule.by === "markup") scoped.push({...rule,contains:label});
  let duplicate = 0;
  for (const locator of scoped) {
    const region = locate(page,locator,page);
    const count = await region.count();
    if (count > 1) { duplicate = count; continue; }
    if (!await matchesNode(region,area)) continue;
    const container = {id:"account",locator};
    const direct = (await candidates(name,false)).filter(rule => rule.by === "testId" ||
      rule.by === "markup" && rule.attribute && rule.attribute.name !== "class");
    const alternatives:Screen["elements"][number]["locator"][] = [
      {by:"exactText",text:{from:"expectedIdentity"}},...direct];
    let problem = "The selected area did not give one match for the expected account name.";
    for (const nameRule of alternatives) {
      const element = {id:"identity",within:"account",locator:nameRule};
      const screen:Screen = {id:"target",ready:"identity",identity:"identity",containers:[container],elements:[element]};
      try {
        const found = await reader(page,screen,identity)("identity");
        if (found && await matchesNode(found,name) && (await found.innerText({timeout:1000})).trim() === identity)
          return {mapping:{container,element},screen};
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        if (error.code === "element_ambiguous")
          problem = "This area contains more than one match for the account name.";
      }
    }
    return problem;
  }
  if (duplicate) return `The selected area matches ${duplicate} places on this page. Choose a smaller area with a distinctive account label.`;
  return "AccessCheck could not establish a reusable way to find this area. Look for an account area with its own heading, label or identifiable controls.";
}

async function automaticProposals(page:Page,name:ElementHandle<Element>,identity:string) {
  const ancestors = await name.evaluateHandle(element => {
    const areas: Element[] = [];
    for (let parent = element.parentElement; parent && !parent.matches("body,html"); parent = parent.parentElement)
      areas.push(parent);
    return areas;
  });
  try {
    const handles = [...(await ancestors.getProperties()).values()];
    try {
      const results:IdentityProposal[] = [];
      for (const handle of handles) {
        const area = handle.asElement() as ElementHandle<Element>|null;
        if (!area) continue;
        const proposal = await proposeIdentity(page,area,name,identity,true);
        if (typeof proposal !== "string") results.push(proposal);
      }
      return results;
    } finally { await Promise.all(handles.map(handle => handle.dispose())); }
  } finally { await ancestors.dispose(); }
}

async function approveIdentity(prompts:Prompts,page:Page,proposal:IdentityProposal,identity:string,hasNext:boolean) {
  const scope = proposal.mapping.container!;
  const area = locate(page,scope.locator,page);
  const name = await reader(page,proposal.screen,identity)("identity").catch(error => {
    if (!(error instanceof Unavailable)) throw error;
    return undefined;
  });
  if (!name) return "stale";
  const areaHighlight = await area.highlight({style:{border:"2px solid #a14800"}}).catch(() => undefined);
  const nameHighlight = await name.highlight().catch(() => undefined);
  try {
    return await prompts.choose("identity.proposal",`AccessCheck found ${identity} once in the highlighted area. It will look for the signed-in name only in this area.`,
      ["use",...(hasNext ? ["next"] : []),"different","finish"],"use",true,
      {use:"Use the highlighted name and its surrounding area",next:"Show another surrounding area",
        different:"Select a different account name",finish:"Save progress and exit"});
  } finally {
    await nameHighlight?.dispose().catch(() => {});
    await areaHighlight?.dispose().catch(() => {});
  }
}

export async function identityRecovery(prompts:Prompts,offerArea = false,offerReview = true) {
  const next = await prompts.choose("identity.recovery","What would you like to do?",
    [...(offerArea ? ["area"] : []),"different",...(offerReview ? ["review"] : []),"back-step","finish"],"finish",true,
    {area:"Keep this name and select its surrounding area",different:offerReview ? "Select a different account name" : "Select the account name and its surrounding area again",
      review:"Review the expected account name", "back-step":"Go back to earlier setup choices",finish:"Save progress and exit"});
  if (next === "review") throw new ReviewIdentity();
  if (next === "back-step") throw new Back();
  if (next === "finish") throw new Cancelled();
  return next;
}

export async function visualIdentity(prompts:Prompts,page:Page,identity:string):Promise<Mapping> {
  for (;;) {
    const picked = await select(prompts,page,"identity",undefined,undefined,identity);
    const reference = await picked.evaluateHandle((element,expected) => {
      for (let node:Element|null = element; node && !node.matches("body,html"); node = node.parentElement)
        if ((node as HTMLElement).innerText?.trim() === expected) return node;
      return null;
    },identity);
    const node = reference.asElement() as ElementHandle<Element>|null;
    try {
      if (!node) {
        prompts.show(`That selection does not show the signed-in name you entered (${identity}). Select the name itself, or enter back to correct the account answer.`);
        await identityRecovery(prompts);
        continue;
      }
      const proposals = await automaticProposals(page,node,identity);
      let proposal = proposals.shift();
      if (!proposal)
        prompts.show(`AccessCheck found the name ${identity}, but its surrounding structure did not provide a unique account area. It needs a reusable area so the same name elsewhere cannot satisfy the check.`);
      for (;;) {
        if (proposal) {
          const decision = await approveIdentity(prompts,page,proposal,identity,Boolean(proposals.length));
          if (decision === "use") return proposal.mapping;
          if (decision === "finish") throw new Cancelled();
          if (decision === "different") break;
          if (decision === "next") { proposal = proposals.shift(); continue; }
          prompts.show("The highlighted name no longer resolves on this page. Select it again to refresh the selection.");
          if (await identityRecovery(prompts) === "different") break;
        }
        if (await identityRecovery(prompts,true) === "different") break;
        const region = await select(prompts,page,"account",{name:identity,node},undefined,identity);
        try {
          const result = await proposeIdentity(page,region,node,identity,false);
          if (typeof result === "string") {
            prompts.show(result);
            proposal = undefined;
          } else proposal = result;
        } finally { await region.dispose(); }
      }
    } finally { await reference.dispose(); await picked.dispose(); }
  }
}

export async function visualElement(prompts:Prompts,page:Page,task:Exclude<PickTask,"identity"|"account"|"row">,
  screen:Screen,identity:string,item?:string,inList = false,controlLabel?:string):Promise<Mapping> {
  for (;;) {
    const node = await select(prompts,page,task,undefined,controlLabel,identity);
    try {
      const text = task === "context" || task === "object" || task === "ready" ? await selectedText(node) : undefined;
      if ((task === "context" || task === "object") && !text) {
        prompts.show("Choose the short visible name or number itself, such as D-7 or Field notes.");
        continue;
      }
      if (task === "control" && screen.elements.some(e => e.id === screen.ready) &&
          await confirmedElement(page,screen,screen.ready,identity,node)) {
        prompts.show("The permission control is also the saved readiness marker. Map a separate page heading before selecting this control.");
        throw new Unavailable("Choose a separate page readiness marker","readiness_control_conflict");
      }
      let container = {id:"page",locator:pageRule};
      let scope = locate(page,container.locator,page);
      let locator = inList && task === "control" ? undefined : await ruleFor(page,scope,node,true);
      if (!locator && task === "control") {
        if (!item) {
          prompts.show("A control was selected, but no unique reusable locator was found. For repeated controls, go back and choose an item check.");
          await retryControlSelection(prompts);
          continue;
        }
        prompts.show(inList ? `Select the row or card for ${item}.` :
          `The control is repeated or has no unique name. Select the row or card for ${item}.`);
        const row = await select(prompts,page,"row",undefined,undefined,identity);
        try {
          const itemElement = screen.elements.find(e => e.id === "object");
          const itemScope = itemElement && screen.containers.find(c => c.id === itemElement.within);
          const shownItem = itemScope && (await inspectContainer(page,itemScope.locator)).found?.getByText(item,{exact:true}).filter({visible:true});
          const itemNode = shownItem && await shownItem.count() === 1 ? await shownItem.elementHandle() : undefined;
          try {
            if (itemNode && await row.evaluate((area,{control,record}) =>
              area !== control && area.contains(control) && area.contains(record),{control:node,record:itemNode})) {
              const rowRule = await ruleFor(page,page,row,false,item);
              if (rowRule) {
                container = {id:"item-row",locator:rowRule};
                scope = locate(page,rowRule,page);
                locator = await ruleFor(page,scope,node,true);
              }
            }
          } finally { await itemNode?.dispose(); }
        } finally { await row.dispose(); }
      }
      if (locator) {
        const element = {id:task,within:container.id,locator};
        const candidate = {...screen,containers:[...screen.containers.filter(c => c.id !== container.id),container],elements:[element]};
        if (await confirmedElement(page,candidate,task,identity,node)) return {container,element,text};
      }
      if (task === "control") {
        prompts.show("A control was selected, but no unique reusable locator was found for it in that area.");
        await retryControlSelection(prompts);
      } else if (task === "context") {
        prompts.show("Workspace mapping needs a unique visible element. The selected indicator could not be resolved uniquely. Choose a more specific indicator.");
      } else prompts.show("AccessCheck could not find just that element again. Select a more specific name or element, or enter back to change the page or item.");
    } finally { await node.dispose(); }
  }
}
