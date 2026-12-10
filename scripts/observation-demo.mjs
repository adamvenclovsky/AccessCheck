import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Two fictional detail pages. The action counter makes accidental execution observable in tests.
export async function startObservationDemo(port = 4175, directory = "results/observation-sessions") {
  const tokens = new Map(["editor","viewer"].map(profile => [randomUUID(), profile]));
  let actions = 0;
  const expired = new Set();
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const path = url.pathname;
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
    if (path === "/" || expired.has(token) || (!profile && path === "/documents/7")) {
      response.writeHead(302,{Location:"/login"}).end();
      return;
    }
    if (!profile) { response.writeHead(401).end(); return; }
    if (path === "/action" && request.method === "POST") { actions++; response.writeHead(204).end(); return; }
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
  });
  await new Promise((ok,fail) => server.once("error",fail).listen(port,"127.0.0.1",ok));
  try {
    await mkdir(directory,{recursive:true});
    for (const [value,profile] of tokens) {
      const cookies = [{name:"desk",value,domain:"127.0.0.1",path:"/",expires:-1,httpOnly:true,secure:false,sameSite:"Lax"}];
      await writeFile(join(directory,profile+".json"),JSON.stringify({cookies,origins:[]}),{mode:0o600});
    }
  } catch (error) { server.close(); throw error; }
  return {origin:"http://127.0.0.1:"+server.address().port, actions:()=>actions, expire:token=>expired.add(token),
    close:()=>new Promise(ok=>server.close(ok))};
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const app = await startObservationDemo();
  console.log("Fictional document and board screens ready at",app.origin);
}

