import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Two fictional detail pages. The action counter makes accidental execution observable in tests.
export async function startObservationDemo(port = 4175, directory = "results/observation-sessions", stateFile, tls) {
  const tokens = new Map(["editor","viewer"].map(profile => [randomUUID(), profile]));
  let actions = 0;
  const expired = new Set();
  const handle = async (request, response) => {
    const state = stateFile ? await readFile(stateFile,"utf8").then(text => text.trim()).catch(() => "normal") : "normal";
    const url = new URL(request.url, "http://localhost");
    const path = url.pathname;
    if (path === "/demo/evidence") {
      response.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({businessActions:actions}));
      return;
    }
    if (path === "/login") {
      response.writeHead(200, {"Content-Type":"text/html; charset=utf-8"});
      response.end(`<!doctype html><title>Reading Room sign-in</title><h1>Choose a fictional account</h1>
        <form action="/login/editor" method="post"><button>Morgan Vale</button></form>
        <form action="/login/viewer" method="post"><button>Rae Finch</button></form>`);
      return;
    }
    if (request.method === "POST" && ["/login/editor","/login/viewer"].includes(path)) {
      const token = randomUUID();
      tokens.set(token,path.split("/").at(-1));
      response.writeHead(303,{"Set-Cookie":`desk=${token}; Path=/; HttpOnly; SameSite=Lax`,Location:"/documents/7"}).end();
      return;
    }
    const token = request.headers.cookie?.match(/(?:^|; )desk=([^;]+)/)?.[1];
    const profile = tokens.get(token);
    if (path === "/demo/sign-out") {
      if (token) expired.add(token);
      response.writeHead(302,{Location:"/login"}).end();
      return;
    }
    if (path === "/picker" && url.searchParams.has("acceptance") && expired.has(token)) {
      response.writeHead(401).end();
      return;
    }
    if (path === "/" || expired.has(token) || (!profile && path === "/documents/7")) {
      response.writeHead(302,{Location:"/login"}).end();
      return;
    }
    if (!profile) { response.writeHead(401).end(); return; }
    if (path === "/action" && request.method === "POST") { actions++; response.writeHead(204).end(); return; }
    if (path === "/picker") {
      const reader = profile === "viewer";
      const user = reader ? "Rae Finch" : "Morgan Vale";
      const acceptance = url.searchParams.has("acceptance");
      const variant = acceptance && reader ? state : "normal";
      const wrongIdentity = reader && (url.searchParams.has("wrong-account") || variant === "wrong-account");
      const accountCase = url.searchParams.get("account");
      const accountName = `<span><span class="signed-in-name">${wrongIdentity ? "Wrong person" : user}</span></span>`;
      const accountContent = `${accountCase === "label" ? "<span>Account</span>" : ""}<div>${accountName}</div><div><span>${reader ? "Reader" : "Editor"}</span></div>`;
      const account = accountCase ?
        `<div role="button" class="${accountCase === "unstable" ? "css-a12345" : "fixture-card"}"${accountCase === "manual" ? ' id="signed-in-card"' : ""}>${accountContent}</div>${accountCase === "duplicate" ? '<div class="fixture-card">Another card</div>' : ""}` :
        `<div class="account-strip"><div class="user-menu" role="button">${accountContent}</div></div>`;
      const activeWorkspace = variant === "wrong-workspace" ? "Other team" :
        variant === "workspace-corrected" && url.searchParams.has("workspace-mismatch") ? "Archive team" : "Field notes";
      const workspace = url.searchParams.has("missing-workspace") ? "" :
        ('<span class="active-workspace">'+activeWorkspace+'</span>').repeat(url.searchParams.has("duplicate-workspace") ? 2 : 1);
      const createTestId = accountCase ? "" : ' data-testid="create-document"';
      const disabledControl = url.searchParams.get("disabled-control");
      const createControl = disabledControl === "native" || disabledControl === "aria" ?
        disabledControl === "native" ?
          `<button class="create"${reader ? " disabled" : ""}><span class="symbol" aria-hidden="true">+</span> Create document</button>` :
          `<div role="button" class="create" aria-label="Create document"${reader ? ' aria-disabled="true"' : ""}><span class="symbol" aria-hidden="true">+</span> Create document</div>` :
        undefined;
      const acceptanceControl = variant === "absent" || variant === "loading" ? "" :
        variant === "stale" ? '<button data-testid="replacement">New entry</button>' :
        `<button data-testid="create-document" class="create"${reader ? " disabled" : ""}${variant === "hidden" ? ' style="display:none"' : ""}>Create document</button>`;
      const archive = '<button class="archive"><span class="symbol" aria-hidden="true">▣</span> Archive</button>';
      const firstArchive = !reader || !url.searchParams.has("absent") ? archive.replace("<button ",reader ? "<button disabled " : "<button ") : "";
      response.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
      response.end(`<!doctype html><title>Document library</title>
        <style>body{font:18px system-ui;margin:20px}.document-card{border:1px solid #444;padding:14px;margin:12px 0}
        .symbol{display:inline-block} .account-strip{margin-bottom:20px} button,a{margin:0 10px 0 0}
        .create:disabled,.create[aria-disabled=true]{pointer-events:none;color:#555}
        .fixture-card,.css-a12345 {display:inline-flex;gap:12px;padding:8px 40px 8px 8px}</style>
        ${account}
        <div class="workspace-strip">${workspace}</div>
        ${url.searchParams.has("missing-ready") ? "" : `<h1 class="page-title" data-testid="page-heading">${variant === "loading" ? "Loading" : "Document library"}</h1>`}
        <div class="document-card"><span>D-7</span> ${firstArchive}</div>
        <div class="document-card"><span>D-8</span> ${archive}</div>
        <p>Written by <span>${user}</span></p>
        <a href="/action" class="details">Open details</a>
        <form action="/action" method="post"><button type="submit"><span>Delete item</span></button></form>
        ${acceptance ? acceptanceControl.repeat(variant === "duplicate" ? 2 : 1) : createControl ?? (reader && url.searchParams.has("hidden") ? '<button hidden'+createTestId+' class="create">Create document</button>' :
          (reader && url.searchParams.has("absent")) || (!reader && url.searchParams.has("reader-only")) ? "" :
            '<button'+createTestId+' class="create">Create document</button>')}
        <div id="show-menu">Open item actions</div><div id="menu" hidden><button class="move">Move document</button></div>
        <script>
        document.querySelector('#show-menu').onclick = () => { document.querySelector('#menu').hidden = false; };
        for(const event of ['pointerdown','pointerup','click','keydown','submit']){
          document.addEventListener(event,e=>{
            if(e.target.closest('button,a,form,[role=button]')) fetch('/action',{method:'POST'});
          },true);
        }
        </script>`);
      return;
    }
    const board = path === "/board/9";
    const overview = ["/workspace/overview","/workspace/busy","/workspace/loading"].includes(path);
    const status = ["/documents/7/status","/documents/8/status"].includes(path);
    if (!board && !overview && !status && path !== "/documents/7") { response.writeHead(404).end(); return; }
    const viewer = profile === "viewer";
    const person = viewer ? "Rae Finch" : "Morgan Vale";
    if (overview || status) {
      if (viewer && overview) { response.writeHead(403).end(); return; }
      response.writeHead(200, {"Content-Type":"text/html; charset=utf-8"});
      response.end(`<!doctype html><header data-testid="account"><span data-testid="subject">${person}</span></header>
        <main aria-label="Summary"><h1>${path.endsWith("/loading") ? "Loading" : "Summary loaded"}</h1><p>Workspace <span data-testid="workspace">Field notes</span></p>
        ${status ? '<p>Document <span data-testid="key">' + (path.includes("/8/") ? "D-8" : "D-7") + '</span></p>' : ''}
        <p>Active jobs <span data-testid="jobs">${path.endsWith("/busy") ? "3" : "0"}</span></p>
        <span data-testid="repeated">1</span><span data-testid="repeated">2</span></main>`);
      return;
    }
    const action = board ? "Close card" : "Archive";
    const title = board ? "Rain study" : "Spring index";
    const showControl = !viewer || url.searchParams.get("reader-control") !== "absent";
    response.writeHead(200, {"Content-Type":"text/html; charset=utf-8"});
    response.end(`<!doctype html><html lang="en"><title>Reading room</title>
      ${board ? '<nav aria-label="Account">' : '<header data-testid="account">'}
      <span data-testid="${board ? "member" : "subject"}">${person}</span>
      <span hidden>${person}</span>
      <span data-testid="workspace">Field notes</span>${board ? "</nav>" : "</header>"}
      <main aria-label="${board ? "Card" : "Document"}"><h1>${title}</h1>
      <p data-testid="key">${board ? "C-9" : "D-7"}</p><p data-testid="stage">Draft</p>
      <p>Owning workspace <span data-testid="owner-workspace">Field notes</span></p>
      <label>Title <input readonly value="${title}"></label>
      <span id="trigger">${showControl ? `<button ${viewer ? "disabled" : ""}>${action}</button>` : ""}</span>
      <span data-testid="advice" hidden>Editing permission required.</span>
      <div hidden data-testid="retired">Retired</div>
      <span data-testid="duplicate">Guest reviewer</span><span data-testid="duplicate">Guest reviewer</span></main>
      <script>
      const trigger=document.querySelector('#trigger'), tip=document.querySelector('[data-testid=advice]');
      trigger.addEventListener('pointerenter',()=>{tip.hidden=false});
      trigger.addEventListener('pointerleave',()=>{tip.hidden=true});
      document.querySelector('button')?.addEventListener('click',()=>fetch('/action',{method:'POST'}));
      </script></html>`);
  };
  const server = tls ? createHttpsServer(tls,handle) : createServer(handle);
  await new Promise((ok,fail) => server.once("error",fail).listen(port,"127.0.0.1",ok));
  try {
    await mkdir(directory,{recursive:true});
    for (const [value,profile] of tokens) {
      const cookies = [{name:"desk",value,domain:"127.0.0.1",path:"/",expires:-1,httpOnly:true,secure:false,sameSite:"Lax"}];
      await writeFile(join(directory,profile+".json"),JSON.stringify({cookies,origins:[]}),{mode:0o600});
    }
  } catch (error) { server.close(); throw error; }
  return {origin:(tls ? "https" : "http")+"://127.0.0.1:"+server.address().port, actions:()=>actions, expire:token=>expired.add(token),
    close:()=>new Promise(ok=>server.close(ok))};
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [option,stateFile] = process.argv.slice(2);
  if (option && !["--acceptance","--acceptance-https"].includes(option))
    throw Error("Use --acceptance STATE_FILE or --acceptance-https STATE_FILE.");
  if (option && !stateFile) throw Error("Provide a path for the acceptance state file.");
  const tls = option === "--acceptance-https" ? {
    key:await readFile(new URL("../tests/fixtures/localhost-test-key.pem",import.meta.url)),
    cert:await readFile(new URL("../tests/fixtures/localhost-test-cert.pem",import.meta.url)),
  } : undefined;
  const app = await startObservationDemo(tls ? 4176 : 4175,undefined,stateFile,tls);
  console.log("Fictional document and board screens ready at",app.origin);
}

