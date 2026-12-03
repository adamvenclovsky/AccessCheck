import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

export async function startDemo(port = 0) {
  // Fault injection belongs only to this synthetic loopback server. The runner
  // and evaluator receive normal HTTP/state observations, never this setting.
  const mode = process.env.ACCESSCHECK_DEMO_MODE ?? "correct";
  if (!["correct", "unauthorized-update", "denied-but-mutated"].includes(mode))
    throw Error("Invalid ACCESSCHECK_DEMO_MODE");
  const tokens = new Map(
    ["readonly", "editor", "observer", "manager"].map((user) => [user, randomUUID()]),
  );
  const sessions = new Map(["editor","readonly"].map(user => [randomUUID() as string,user]));
  const owners = new Map<string,string>();
  const fixtures = new Map<string, string>();
  const archived = new Set<string>();
  let mutations = 0;
  const server = createServer((req, res) => {
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.method === "PUT") mutations++;
    const cookie = /(?:^|; )accesscheck_session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const user = [...tokens].find(
      ([, token]) => req.headers.authorization === "Bearer " + token,
    )?.[0] ?? sessions.get(cookie ?? "");
    if (!user) return send(401, { error: "Authentication required" });
    if (req.url === "/me") return send(200, { user });
    const fixtureKey = /^\/fixtures\/([a-f0-9-]{73})$/.exec(req.url ?? "")?.[1];
    if (fixtureKey) {
      const owner = req.headers["x-fixture-owner"];
      if (user !== "manager" || typeof owner !== "string" || !/^[a-f0-9-]{36}$/.test(owner))
        return send(403, {error:"Fixture credential required"});
      if (req.method === "POST") {
        if (fixtures.has(fixtureKey)) return send(409, {error:"Already exists"});
        fixtures.set(fixtureKey, "Original");
        owners.set(fixtureKey, owner);
        process.send?.({event:"fixture",key:fixtureKey});
        return send(201, {id:fixtureKey});
      }
      if (req.method === "DELETE") {
        if (!fixtures.has(fixtureKey)) return send(404, {});
        if (owners.get(fixtureKey) !== owner) return send(403, {});
        owners.delete(fixtureKey);
        fixtures.delete(fixtureKey);
        archived.delete(fixtureKey);
        return send(200, {});
      }
      return send(405, {});
    }
    const match = /^\/(records|ui|archive)\/([a-f0-9-]+)$/.exec(req.url ?? "");
    const key = match?.[2];
    if (!key || !fixtures.has(key))
      return send(404, { error: "Unknown record" });
    if (match?.[1] === "ui" && process.send && process.env.ACCESSCHECK_TEST_PAUSE === "1") {
      process.send({event:"ready", origin:"http://127.0.0.1:" + (server.address() as AddressInfo).port});
      return; // Hold the response until the interrupted run closes the server.
    }
    if (match?.[1] === "ui" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><title>Record</title><main data-id="${key}">
        <label>Title <input value="${fixtures.get(key)}" ${user === "editor" ? "" : "disabled"}></label>
        <button ${user === "editor" ? "" : "disabled"}>Save</button>
        <button id="archive" ${user === "editor" ? "" : "disabled"}>Archive</button><output></output></main>
        <script>document.querySelector("button").onclick = async () => {
          const r = await fetch("/records/${key}", {method:"PUT",body:document.querySelector("input").value});
          document.querySelector("output").textContent = r.ok ? "Saved" : "Failed";
        }; document.querySelector("#archive").onclick = async () => {
          const r = await fetch("/archive/${key}", {method:"PUT"});
          document.querySelector("output").textContent = r.ok ? "Archived" : "Failed";
        }</script>`);
    } else if (req.method === "PUT" && match?.[1] === "archive") {
      if (user !== "editor") return send(403, {error:"Permission denied"});
      archived.add(key);
      send(200, {id:key, archived:true});
    } else if (req.method === "GET") {
      send(200, { id: key, title: fixtures.get(key), archived:archived.has(key) });
    } else if (req.method === "PUT" && match?.[1] === "records") {
      const injectReadonlyFault = user === "readonly" && mode !== "correct";
      if (user !== "editor" && !injectReadonlyFault)
        return send(403, { error: "Permission denied" });
      let title = "";
      req
        .setEncoding("utf8")
        .on("data", (chunk) => {
          if (title.length < 65) title += String(chunk).slice(0, 65);
        })
        .on("end", () => {
          if (!/^[a-zA-Z0-9 -]{1,64}$/.test(title))
            return send(400, { error: "Invalid title" });
          fixtures.set(key, title);
          if (injectReadonlyFault && mode === "denied-but-mutated")
            return send(403, { error: "Permission denied" });
          send(200, { id: key, title });
        });
    } else send(405, { error: "Unsupported method" });
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    credential(subject: string, client: "browser" | "api" | "observer") {
      if (client === "observer") return tokens.get("observer");
      if (subject === "observer") return undefined;
      const swapped = subject === "editor" && process.env.ACCESSCHECK_TEST_SWAP === client;
      return tokens.get(swapped ? "readonly" : subject);
    },
    browserCookie(subject: string) { return [...sessions].find(([,user]) => user === subject)![0]; },
    managerToken: tokens.get("manager")!,
    fixture(key: string) {
      fixtures.set(key, "Original");
      process.send?.({ event: "fixture", key });
      return key;
    },
    remove(key: string) {
      if (process.env.ACCESSCHECK_TEST_CLEANUP === "fail") return false;
      archived.delete(key);
      return fixtures.delete(key);
    },
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
      process.send?.({event:"closed", mutations, remaining:fixtures.size});
      fixtures.clear();
      archived.clear();
    },
  };
}
