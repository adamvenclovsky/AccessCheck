// Fictional document API for API permission demos and tests. Never point AccessCheck
// examples at a real service. Alice owns doc-A, Bob owns doc-B.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

/** A value present in every document body. Reports must never contain it. */
export const canary = "canary-" + randomUUID();

const layouts = {
  // The default shape used by examples/api-documents.json.
  documents: { me: "/api/me", list: "/api/documents", item: /^\/api\/documents\/([^/]+)$/u,
    identity: user => ({ user: { email: user } }), document: d => ({ id: d.id, owner: d.owner, title: d.title, secret: canary }),
    collection: items => ({ items }) },
  // Different endpoint and field names, to show that only configuration changes.
  renamed: { me: "/v2/whoami", list: "/v2/files", item: /^\/v2\/files\/([^/]+)$/u,
    identity: user => ({ principal: user }), document: d => ({ uuid: d.id, ownedBy: d.owner, secret: canary }),
    collection: items => ({ data: items }) },
};

/**
 * Starts the target. `fault` injects a defect: "leak" lets Bob read and list Alice's document,
 * "server-error" answers document requests with 500.
 */
export async function startApiTarget({ port = 0, fault = "none", layout = "documents" } = {}) {
  const shape = layouts[layout];
  if (!shape) throw Error("Unknown layout: " + layout);
  const tokens = { alice: "alice-" + randomUUID(), bob: "bob-" + randomUUID() };
  const users = new Map([[tokens.alice, "alice@example.test"], [tokens.bob, "bob@example.test"]]);
  const documents = [
    { id: "doc-A", owner: "alice@example.test", title: "Alice's plan" },
    { id: "doc-B", owner: "bob@example.test", title: "Bob's notes" },
  ];
  /** Every request received, as path and resolved user, for assertions about what was sent. */
  const requests = [];
  const canRead = (user, doc) => doc.owner === user || (fault === "leak" && user === "bob@example.test");
  const server = createServer((request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const user = users.get((request.headers.authorization ?? "").replace(/^Bearer /u, ""));
    const path = new URL(request.url, "http://localhost").pathname;
    requests.push({ path, user: user ?? null });
    if (request.method !== "GET") return send(405, { error: "Method not allowed" });
    if (!user) return send(401, { error: "Unauthenticated" });
    if (path === shape.me) return send(200, shape.identity(user));
    if (fault === "server-error") return send(500, { error: "Internal error" });
    if (path === shape.list) return send(200, shape.collection(documents.filter(d => canRead(user, d)).map(shape.document)));
    const match = shape.item.exec(path);
    let id;
    try { id = match && decodeURIComponent(match[1]); } catch { return send(400, { error: "Malformed path" }); }
    const doc = id && documents.find(d => d.id === id);
    if (!doc) return send(404, { error: "Not found" });
    if (!canRead(user, doc)) return send(403, { error: "Forbidden" });
    return send(200, shape.document(doc));
  });
  await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
  return {
    origin: "http://127.0.0.1:" + server.address().port,
    tokens,
    requests,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
