import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

export type Question = {id:string; message:string; defaultValue?:string};
export interface OnboardIO {
  answer(question:Question, signal:AbortSignal):Promise<string>;
  show(message:string):void;
}
export class Cancelled extends Error {}
export class Back extends Error {}

const guidance:Record<string,string> = {
  "identity.when":"Select your signed-in account on this page if its name or ID is visible. Look for Morgan Vale in the account area. You can also select it after opening the page to check.",
  "target.kind":"Choose a page check for a shared control, such as Create document. Choose an item check for a control belonging to one record, such as Archive for D-7. An item check verifies the record before inspecting the control.",
  "target.layout":"Choose On its own page when the screen shows one record. Choose In a list or grid for a row or card, such as D-7 among several documents. AccessCheck will keep the control within that item.",
  "target.workspace":"Choose yes when the current workspace affects the check. For example, select the visible Field notes workspace name before checking its documents. Choose no if the check applies without a workspace.",
  "pick.identity":"Look for your signed-in name or ID near your avatar, for example Morgan Vale. If it is in a menu, open the menu before selecting. A future run must see the name when it opens the saved address.",
  "pick.account":"Point to the area immediately around the name near your avatar or account settings. AccessCheck searches there to distinguish Morgan Vale from a copy of the name in page content.",
  "identity.proposal":"Check that the highlighted area belongs to the account that is signed in. Choose Use if the name and its surrounding area are correct. If the highlight shows a document or its author, select a different name.",
  "identity.recovery":"Choose the account name and its surrounding area in the browser. If offered, review the saved account name. Save your progress if you cannot identify a reliable area.",
  "intent.certificate":"Open checks.yaml in your editor. Under application, change the active ignore_https_errors value only for a test site your team approves using with an untrusted certificate. Save the file, then choose Validate and retry. Choose Save progress and exit if you need to check with your team.",
  "prepared.recovery":"Review the prepared page and workspace if the browser opened a different page. Choose Sign in again to open an interactive login window if you want to refresh your session. Choose Save progress and exit to keep your selections and session files.",
  "pick.ready":"Point to a heading or marker, such as Documents, that appears when this page is ready for use. AccessCheck checks it every time it opens the page.",
  "pick.context":"Point to the name of the active workspace, team or organization, for example Field notes in the workspace switcher.",
  "pick.object":"Point to the visible ID or name of a specific item, such as D-7. A general heading like Documents cannot establish which item is open.",
  "pick.control":"Point to the button, link or field whose availability matters, for example Archive. Clicking its picture in selection mode does not activate the application control.",
  "pick.row":"Point to the card or row containing both the selected record ID and its control. Find D-7 and Archive, then point to the space around them.",
  "control.description":"Enter the short name you see on the page, such as Create document. It labels the check. You will point to the actual control in the next step.",
  "control.source":"Choose Yes when the named control is visible with the account shown, including when it is greyed out. Choose No if it is hidden or absent. You will set each account's expectation separately.",
  "control.retry":"Choose Try selecting again to point to a different part of the control or load a fresh preview. Choose Go back to revise an earlier answer, or save your progress and return later.",
  "review.verify":"Verify setup to open the saved address using each account?s selected sign-in mode and check that AccessCheck finds the account, page and selected elements. Choose change to correct a detail, or finish to keep the draft.",
  directory:"Pick a folder outside the AccessCheck checkout for your sessions, project and reports. Copy its path from File Explorer. For example, C:\\Users\\you\\AccessCheck Projects\\Reading Room. If unsure, create an empty folder in your user directory.",
  name:"Give the project a short name so you can recognize it in reports. For example, reading-room. Choose any name that describes your test.",
  origin:"Copy the address of the application from the browser address bar. This opens the application for sign-in. Use just the site, for example https://reading-room.example. If unsure which test site to use, ask your team.",
  "origin.confirm":"Compare the proposed HTTPS address with the site in your browser. Confirm only if it is the same site, for example https://reading-room.example. If unsure, go back and copy the full address.",
  tls:"Keep certificate checking on unless your team confirms this specific test site uses an untrusted HTTPS certificate. For example, choose no for Reading Room. Ask your team if the browser reports a certificate error.",
  profile:"Choose a nickname for this test account so you can recognize it in your report, for example editor. This can be a name you make up.",
  identity:"Read the signed-in name or account ID in the application's account area. AccessCheck uses it to check who is signed in, for example Morgan Vale. If you cannot find it, stop and ask where the application displays it.",
  login:"Sign in in the browser with the requested test account. Choose done once you can see your name, for example Morgan Vale. If you cannot sign in, save and stop to ask for a test account.",
  "target.page":"In the browser, open a page for an existing item, for example document D-7. The page needs to show the item and the button or link you want to check. Leave the tab open. If unsure which item to use, ask for a test item both accounts can open.",
  "target.path":"Copy the address of the item page from the browser. AccessCheck reopens this page for both accounts. For example, /documents/7 or https://reading-room.example/documents/7. Use the same application site. If unsure, go back and open the page in the browser.",
  "target.object":"Copy a short value shown on the item page, such as document number D-7. AccessCheck uses it to confirm it opened the right item. If the page has no stable name or number, ask which visible value identifies it.",
  "target.context":"Choose yes when this check depends on the active workspace, team or organization. For example, the workspace Field notes. Look at the workspace switcher or ask the person who requested the check.",
  "target.contextText":"Copy the visible name from the workspace switcher, for example Field notes. This confirms the active workspace. If unsure, ask which workspace to use.",
  "control.id":"Give the button, link or field a short report nickname, for example Archive or archiveDocument. Look at the page to find what you want to check. If unsure, ask which action's availability matters.",
  expectation:"Enter what the account should see according to the test requirement, for example Visible and disabled. A hidden element still exists in the page. A missing element is not present in the page. Ask for the intended behavior if it is unclear.",
  form:"Pick what you can see on the page, for example a button named Archive, a link named Details, an input labeled Title, or the text D-7. This tells AccessCheck how to find it. For regions or controls that are hard to describe, choose technical assistance.",
  within:"Choose the part of the page that contains the element, such as the account area or item details. Searching within a region distinguishes repeated names. Look at the browser and ask for help if neither region fits.",
  role:"Here role means a UI type such as button or heading. It describes the element AccessCheck should find. Look at the element in the browser or ask a technical tester which type the page exposes.",
  nameField:"Use the name shown on the button, link or heading, for example Archive. The page may expose a different name to assistive technology. Ask a technical tester if the displayed wording does not match.",
  testId:"A test ID is a name added by the application developer, for example document-number. It helps AccessCheck find a specific element. Ask for the exact ID before using this option.",
  label:"Use the text that labels an input, for example Title. AccessCheck uses the label associated with the field. Ask a technical tester if the text you see is not associated with the input.",
  text:"Copy the exact visible words from the selected page region, for example D-7. AccessCheck looks for that text within the region. If it is repeated, ask for a narrower region.",
  json:"Use an existing AccessCheck rule for finding the element, for example {\"by\":\"testId\",\"testId\":\"document-number\"}. Ask a technical tester for the rule if you do not have one.",
  accept:"Look for the highlighted element in the browser. For example, accept the Archive button in the item details if that is what you meant. Choose revise or ask for help if you are unsure.",
  advanced:"Use the rule your technical tester provided. For example, choose test ID if they gave you document-number. Choose back to try a visible name, or cancel to save your progress and ask for help.",
  retry:"Check the browser for the right page and wording. For example, Archive may be in the item details rather than the account area. Review earlier answers if you opened the wrong page. Choose technical assistance if you cannot find a unique match.",
  resume:"Compare the saved page, account names and item with what you see in the browser. Choose edit if you see a mistake, for example a login page in place of /documents/7. Choose finish if you need to check with someone first.",
  recovery:"Choose the answer that needs correcting, for example Page, item identifier and workspace if you opened a login form. Use the actual document page to check it. Choose Save progress and exit if you need help.",
  "recovery.mapping":"Choose the part that was misidentified, for example the account area if the name was found in the wrong place. Look in the browser to see the intended area. Ask a technical tester if you cannot name a unique match.",
  prerequisites:"Choose additional conditions only when required by the test. For example, the Archive check could require the document to be a draft. Ask the person who requested the check if you are unsure. A technical tester can set up these conditions.",
  save:"Read the summary in the terminal. Check the accounts, page, element and expectations, for example reader should see Archive disabled. Save creates project.json. Revise lets you correct an answer if you are unsure.",
  run:"Choose run to compare the prepared accounts with your stated expectations and write reports. For example, it checks whether Archive looks disabled for the reader. Choose finish to use the saved project later.",
  existing:"The folder already contains a saved project. Choose refresh to replace a sign-in session, for example when the reader account has expired. If unsure, run doctor against project.json and read its messages first.",
  "existing.profile":"Choose the test account whose session needs replacing. For example, choose reader if doctor identifies the reader session. Ask whoever manages the test accounts if you are unsure.",
  "existing.save":"Choose update to use the newly checked session for this account, for example after signing the reader in again. Choose finish if you are unsure whether to use the new session.",
};

function helpFor(id:string) {
  const [prefix,suffix] = id.split(".");
  return guidance[id] ?? guidance[id.endsWith(".name") ? "nameField" : suffix ?? ""] ??
    guidance[prefix ?? ""] ??
    "This choice controls the next step. Read the choices shown and use their number or name. For example, choose finish when you want to stop. If unsure, use back to review an earlier answer or cancel to keep your progress.";
}

export function terminalIO(signal:AbortSignal,output:NodeJS.WriteStream = stdout) {
  const terminal = createInterface({input:stdin,output,terminal:true});
  const closed = new AbortController();
  terminal.on("close",() => closed.abort());
  terminal.on("SIGINT",() => closed.abort());
  const active = AbortSignal.any([signal,closed.signal]);
  const io:OnboardIO = {
    answer:({message,defaultValue},signal) => terminal.question(
      message+(defaultValue === undefined ? "" : ` [${defaultValue}]`)+": ",{signal}),
    show:message => { output.write(message+"\n"); },
  };
  return {io,signal:active,close:() => terminal.close()};
}
export type TerminalSession = ReturnType<typeof terminalIO>;

export class Prompts {
  private formState?:{answers:{id:string;value:string}[]; cursor:number; edit?:{id:string;value:string}};
  constructor(readonly io:OnboardIO, readonly signal:AbortSignal,readonly directSelection = false) {}
  show(message:string) { this.io.show(message); }
  async form<T>(questions:()=>Promise<T>):Promise<T> {
    const state = {answers:[] as {id:string;value:string}[],cursor:0,edit:undefined as {id:string;value:string}|undefined};
    this.formState = state;
    try {
      for (;;) {
        state.cursor = 0;
        try { return await questions(); }
        catch (error) {
          if (!(error instanceof Back) || !state.cursor) throw error;
          state.edit = state.answers[state.cursor-1];
          state.answers.length = state.cursor-1;
        }
      }
    } finally { this.formState = undefined; }
  }
  async ask(id:string,message:string,defaultValue?:string, valid:(value:string)=>boolean = value => Boolean(value),
    hint = "Enter a value.", _back = false, options?:readonly string[]):Promise<string> {
    let failures = 0;
    const state = this.formState;
    const saved = state?.answers[state.cursor];
    if (state && saved?.id === id) { state.cursor++; return saved.value; }
    if (state?.edit?.id === id) { defaultValue = state.edit.value; state.edit = undefined; }
    while (true) {
      this.signal.throwIfAborted();
      const input = (await this.io.answer({id,message,defaultValue},this.signal)).trim();
      this.signal.throwIfAborted();
      const command = input.toLowerCase().replace(/^:/u,"");
      if (command === "cancel") throw new Cancelled();
      if (command === "back") throw new Back();
      if (command === "help" || command === "?") {
        this.show(helpFor(id));
        continue;
      }
      const answer = (options && /^[1-9]\d*$/u.test(input) ? options[Number(input)-1] : input || defaultValue) ?? "";
      if (valid(answer)) {
        if (state) state.answers[state.cursor++] = {id,value:answer};
        return answer;
      }
      this.show(hint+" "+(++failures >= 2 ? "Enter back to revise an earlier answer, help for an example, or cancel to save and exit." : "Enter ? for help."));
    }
  }
  async choose<T extends string>(id:string,message:string,options:readonly T[],defaultValue?:T,back = false,labels?:Record<string,string>) {
    return await this.ask(id,message+"\n"+options.map((option,i) => `  ${i+1}. ${labels?.[option] ?? option}`).join("\n")+"\nChoose a number",
      defaultValue,value => options.some(option => option === value),"Choose a listed number or name.",back,options) as T;
  }
}
