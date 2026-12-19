import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
const bugMode = process.env.BUG_MODE;
const styles = 'body{font:16px/1.5 system-ui,sans-serif;max-width:880px;margin:2rem auto;padding:0 1rem;color:#172033;background:#f5f7fb}header,nav,article,main{background:#fff;border:1px solid #dce2ed;border-radius:8px;padding:1rem;margin:1rem 0}header,nav{display:flex;gap:1rem;align-items:center}nav{gap:1.25rem}nav a{padding:.25rem 0}header [data-testid=identity]{font-weight:700}article{display:inline-block;vertical-align:top;min-width:250px;border:1px solid #cbd5e1;box-shadow:0 1px 3px #17203312}button{padding:.5rem .8rem;margin:.5rem .5rem .5rem 0}button:disabled{opacity:.55}a{color:#1457a6}';
const users = {
  alice: { password: 'alice-pass', token: 'teamdocs-alice-token', role: 'admin', workspace: 'Marketing', verified: true },
  bob: { password: 'bob-pass', token: 'teamdocs-bob-token', role: 'member', workspace: 'Marketing', verified: true },
  charlie: { password: 'charlie-pass', token: 'teamdocs-charlie-token', role: 'admin', workspace: 'Engineering', verified: false },
};
const initialDocs = [
  { id: 'doc-mkt-1', title: 'Spring campaign', workspace: 'Marketing', owner: 'alice', status: 'Ready' },
  { id: 'doc-mkt-2', title: 'Launch checklist', workspace: 'Marketing', owner: 'bob', status: 'Ready' },
  { id: 'doc-eng-1', title: 'Deployment guide', workspace: 'Engineering', owner: 'charlie', status: 'Ready' },
];
let docs, sessions, mutationAttempts, fixtureWrites, fixtureDeletes;
function reset() {
  docs = structuredClone(initialDocs); sessions = new Map(); mutationAttempts = new Set();
  fixtureWrites = 0; fixtureDeletes = new Set();
}
reset();
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
const userFor = req => {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  const byToken = Object.entries(users).find(([, u]) => u.token === token)?.[0];
  const sid = /(?:^|;\s*)teamdocs_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  return byToken ?? sessions.get(sid);
};
const canRead = (name, doc) => name && users[name].workspace === doc.workspace;
const canReadApi = (name, doc) => (canRead(name, doc) && (users[name].role === 'admin' || doc.owner === name))
  || (bugMode === 'api_leak' && name === 'bob' && doc.id === 'doc-mkt-1');
const canEdit = (name, doc) => name && (users[name].role === 'admin' && users[name].workspace === doc.workspace || doc.owner === name);
async function documentBody(req) {
  let raw = '';
  try {
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4096) return;
    }
    return JSON.parse(raw);
  } catch { return undefined; }
}
const validTitle = value => typeof value === 'string' && /^[a-zA-Z0-9 _-]{1,120}$/.test(value);

// Separate fictional collection for 2B. Seed documents cannot be changed through it.
async function lifecycleFixtures(req, res, url, name) {
  if (req.method === 'GET' && url.pathname === '/api/test-fixtures') {
    if (name !== 'charlie' || (bugMode === 'lifecycle_reader_lost' && fixtureWrites) ||
        (bugMode === 'delete_verify_lost' && fixtureDeletes.size))
      return json(res,403,{error:'Test fixture read denied'});
    const marker = url.searchParams.get('marker'), id = url.searchParams.get('id');
    if (Boolean(marker) === Boolean(id)) return json(res,400,{error:'Select one fixture filter'});
    const items = docs.filter(doc => doc.lifecycle && (marker ? doc.marker === marker : doc.id === id));
    if (fixtureWrites && bugMode === 'lifecycle_lookup_invalid') return json(res,200,{items:[]});
    if (fixtureWrites && bugMode === 'lifecycle_lookup_partial')
      return json(res,200,{items:[],total:items.length,complete:false});
    return json(res,200,{items,total:items.length,complete:true});
  }
  if (req.method === 'POST' && url.pathname === '/api/test-fixtures') {
    const body = await documentBody(req);
    if (!validTitle(body?.title) || typeof body.marker !== 'string' || !/^accesscheck-[a-f0-9-]{36}$/.test(body.marker))
      return json(res,400,{error:'Expected a disposable title and marker'});
    fixtureWrites++;
    console.log('Team Docs lifecycle POST');
    const allowed = name === 'alice';
    if (!allowed && !['create_reject_mutates','create_reject_mutates_cleanup_failure','create_async_mutates'].includes(bugMode))
      return json(res,403,{error:'Creation denied'});
    if (bugMode === 'create_hold_missing') return;
    if (bugMode !== 'create_missing') docs.push({id:'temporary-'+randomUUID(),lifecycle:true,owner:name,
      workspace:users[name].workspace,status:'Ready',marker:body.marker,
      title:bugMode === 'create_wrong_value' ? 'Wrong title' : body.title});
    if (bugMode === 'create_hold') return;
    if (bugMode === 'create_async_mutates') return json(res,202,{accepted:true});
    return allowed ? json(res,201,{accepted:true}) : json(res,403,{error:'Creation denied'});
  }
  const match = /^\/api\/test-fixtures\/([^/]+)$/.exec(url.pathname);
  if (req.method === 'DELETE' && match) {
    const doc = docs.find(doc => doc.lifecycle && doc.id === match[1]);
    if (!doc) return json(res,404,{error:'Fixture not found'});
    fixtureWrites++;
    console.log('Team Docs lifecycle DELETE');
    const first = !fixtureDeletes.has(doc.id);
    fixtureDeletes.add(doc.id);
    if (first && (name === 'bob' && bugMode === 'delete_hold_action' || bugMode === 'delete_hold_allowed')) return;
    const allowed = name === 'alice';
    if (allowed && ['lifecycle_cleanup_failure','create_reject_mutates_cleanup_failure'].includes(bugMode))
      return json(res,503,{error:'Cleanup unavailable'});
    if (allowed && bugMode === 'lifecycle_hold_cleanup') return;
    if (!allowed && !(first && bugMode === 'delete_reject_mutates')) return json(res,403,{error:'Deletion denied'});
    if (!(first && bugMode === 'delete_kept')) docs = docs.filter(item => item !== doc);
    if (!allowed) return json(res,403,{error:'Deletion denied'});
    res.writeHead(204); return res.end();
  }
  return json(res,404,{error:'Fixture route not found'});
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const name = userFor(req);
  if (req.method === 'POST' && url.pathname === '/login') {
    let raw = ''; for await (const part of req) raw += part;
    let body;
    try { body = (req.headers['content-type'] ?? '').includes('application/json') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)); }
    catch { return json(res, 400, { error: 'Invalid login request' }); }
    if (!users[body.username] || users[body.username].password !== body.password) {
      if ((req.headers['content-type'] ?? '').includes('application/json')) return json(res, 401, { error: 'Invalid username or password' });
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Invalid username or password');
    }
    const sid = randomBytes(24).toString('hex'); sessions.set(sid, body.username);
    const cookie = `teamdocs_session=${sid}; HttpOnly; SameSite=Lax; Path=/`;
    if ((req.headers['content-type'] ?? '').includes('application/json')) {
      res.writeHead(200, { 'set-cookie': cookie, 'content-type': 'application/json' });
      return res.end(JSON.stringify({ user: body.username }));
    }
    res.writeHead(303, { 'set-cookie': cookie, location: '/documents' }); return res.end();
  }
  if (req.method === 'POST' && url.pathname === '/logout') {
    const sid = /(?:^|;\s*)teamdocs_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]; sessions.delete(sid);
    res.writeHead(204, { 'set-cookie': 'teamdocs_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }); return res.end();
  }
  if (req.method === 'POST' && url.pathname === '/__test/reset') { reset(); return json(res, 200, { ok: true }); }
  if (url.pathname.startsWith('/api/')) {
    if (!name || !/^Bearer /.test(req.headers.authorization ?? '')) return json(res, 401, { error: 'Bearer token required' });
    const user = users[name];
    if (url.pathname === '/api/test-fixtures' || url.pathname.startsWith('/api/test-fixtures/'))
      return lifecycleFixtures(req,res,url,name);
    if (req.method === 'GET' && url.pathname === '/api/me') return json(res, 200, { id: name, role: user.role, workspace: user.workspace, verified: user.verified });
    if (req.method === 'GET' && url.pathname === '/api/documents') return json(res, 200, { documents: docs.filter(d => canReadApi(name, d)) });
    if (req.method === 'POST' && url.pathname === '/api/documents') {
      if (bugMode === 'mutation_prepare_failure') return json(res, 503, { error: 'Creation unavailable' });
      const body = await documentBody(req);
      if (!validTitle(body?.title) || typeof body.marker !== 'string' || !/^accesscheck-[a-f0-9-]{36}$/.test(body.marker))
        return json(res, 400, { error: 'Expected a title and disposable fixture marker' });
      const doc = { id: 'temporary-' + randomUUID(), title: body.title, workspace:user.workspace, owner:name, status:'Ready', marker:body.marker };
      docs.push(doc);
      if (bugMode === 'mutation_hold_create') return;
      if (bugMode === 'mutation_conflicting_id') return json(res,201,{document:{...doc,id:'doc-mkt-1'}});
      return json(res, 201, { document:doc });
    }
    const match = /^\/api\/documents\/([^/]+)$/.exec(url.pathname);
    if (match) {
      const doc = docs.find(d => d.id === match[1]);
      if (!doc) return json(res, 404, { error: 'Document not found' });
      if (req.method === 'GET') {
        if (doc.marker && (bugMode === 'mutation_initial_failure' ||
            bugMode === 'mutation_verify_failure' && mutationAttempts.has(doc.id)))
          return json(res, 503, { error: 'Fixture read unavailable' });
        return canReadApi(name,doc) ? json(res,200,{document:doc}) : json(res,403,{error:'Document access denied'});
      }
      if (doc.marker && req.method === 'PATCH') {
        const body = await documentBody(req);
        if (!validTitle(body?.title)) return json(res,400,{error:'Expected a title'});
        mutationAttempts.add(doc.id);
        if (bugMode === 'mutation_hold_action') { console.log('Team Docs fixture PATCH pending'); return; }
        const allowed = canEdit(name,doc);
        if (allowed || bugMode === 'mutation_unauthorized' || bugMode === 'mutation_reject_mutates' ||
            bugMode === 'mutation_reject_mutates_cleanup_failure' ||
            bugMode === 'mutation_verify_failure')
          doc.title = bugMode === 'mutation_wrong_state' ? 'Wrong resulting title' : body.title;
        if (allowed || bugMode === 'mutation_unauthorized' || bugMode === 'mutation_verify_failure')
          return json(res,200,{document:doc});
        return json(res,403,{error:'Document update denied'});
      }
      if (doc.marker && req.method === 'DELETE' && doc.owner === name) {
        if (bugMode === 'mutation_cleanup_failure' || bugMode === 'mutation_reject_mutates_cleanup_failure')
          return json(res,503,{error:'Cleanup unavailable'});
        if (bugMode === 'mutation_hold_cleanup') { console.log('Team Docs fixture DELETE pending'); return; }
        docs = docs.filter(d => d !== doc);
        mutationAttempts.delete(doc.id);
        res.writeHead(204); return res.end();
      }
    }
    return json(res, 404, { error: 'Not found' });
  }
  if (req.method === 'GET' && url.pathname === '/style.css') {
    res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }); return res.end(styles);
  }
  if (req.method === 'GET' && url.pathname === '/login') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(await readFile(join(root, 'login.html')));
  }
  if (req.method !== 'GET' || !name) { res.writeHead(302, { location: '/login' }); return res.end(); }
  const me = users[name];
  if (url.pathname === '/profile') {
    const verified = me.verified && !(bugMode === 'precondition_fail' && name === 'bob');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><html><head><title>Profile status</title><style>${styles}</style></head><body><header data-testid="account"><span data-testid="identity">${name}</span> <span data-testid="role">${me.role}</span> <span data-testid="workspace">${me.workspace}</span></header><main aria-label="Profile"><h1 data-testid="profile-heading">Account profile</h1><p>Account verification: <strong data-testid="verification">${verified ? 'Verified' : 'Pending'}</strong></p><p data-testid="project-status">Active project: ${verified ? 'Team Docs' : 'Unavailable until verification'}</p><a href="/documents">Documents</a></main></body></html>`);
  }
  if (url.pathname === '/documents' || url.pathname.startsWith('/documents/')) {
    const doc = url.pathname === '/documents' ? null : docs.find(d => d.id === url.pathname.split('/')[2]);
    if (url.pathname !== '/documents' && (!doc || !canRead(name, doc))) { res.writeHead(404); return res.end('Document not found'); }
    const visible = doc ? [doc] : docs.filter(d => canRead(name, d));
    const cards = visible.map(d => {
      const own = d.owner === name, can = canEdit(name, d);
      return `<article data-testid="document" data-document-id="${d.id}"><h2 data-testid="document-title">${d.title}</h2><p>ID: <span data-testid="document-id">${d.id}</span></p><p>Workspace: <span data-testid="document-workspace">${d.workspace}</span></p><p>Owner: ${d.owner}</p><p>Status: <span data-testid="document-status">${d.status}</span></p><button data-testid="edit-document" ${can ? '' : 'disabled'}>${own ? 'Edit document' : 'Edit document (owner only)'}</button><button data-testid="delete-document" ${me.role === 'admin' && me.workspace === d.workspace ? '' : 'disabled'}>Delete document</button></article>`;
    }).join('');
    const settings = me.role === 'admin' || (bugMode === 'ui_control' && name === 'bob') ? `<a data-testid="workspace-settings" href="/settings">Workspace settings</a>` : '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><html><head><title>Team documents</title><style>${styles}</style></head><body><header data-testid="account"><span data-testid="identity">${name}</span> <span data-testid="role">${me.role}</span> <span data-testid="workspace">${me.workspace}</span><a href="/profile">Profile</a><button id="logout">Sign out</button></header><nav aria-label="Workspace"><a href="/documents">Documents</a>${settings}</nav><main aria-label="Documents"><h1 data-testid="page-ready">Team documents</h1><p>Active workspace: <strong>${me.workspace}</strong></p>${cards || '<p>No documents</p>'}</main><script>document.querySelector('#logout').onclick=async()=>{await fetch('/logout',{method:'POST'});location='/login'};</script></body></html>`);
  }
  if (url.pathname === '/settings') {
    if (me.role !== 'admin' && !(bugMode === 'ui_control' && name === 'bob')) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Forbidden');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><html><head><title>Workspace settings</title><style>${styles}</style></head><body><header data-testid="account"><span data-testid="identity">${name}</span><span data-testid="role">${me.role}</span><span data-testid="workspace">${me.workspace}</span></header><main aria-label="Workspace settings"><h1 data-testid="settings-heading">Workspace settings</h1><p>Settings for <strong data-testid="settings-workspace">${me.workspace}</strong></p><a href="/documents">Documents</a></main></body></html>`);
  }
  res.writeHead(404); res.end('Not found');
});
const port = Number(process.env.PORT || 4176);
server.listen(port, '127.0.0.1', () => console.log(`Team Docs running at http://127.0.0.1:${server.address().port}`));
