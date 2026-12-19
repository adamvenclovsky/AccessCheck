import { caseOutcome, summarizeCases } from "./evaluation.js";
import type { ApiCheckRow } from "./api/evaluate.js";
import { kinds, normalizeCase, type Case, type CheckRow, type NormalizedCase, type Report, type Status } from "./report-model.js";

const kindLabel = { ui: "UI", api: "API", state: "State" } as const;

export function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function display(value: unknown) {
  if (value == null) return "Unavailable";
  return escape(typeof value === "string" ? value : JSON.stringify(value));
}

function badges(n: NormalizedCase) {
  const items = kinds.filter(k => n.required.includes(k) || n.evidenced.includes(k)).map(k => n.evidenced.includes(k) ?
    `<span class="badge">${kindLabel[k]} checked</span>` : `<span class="badge pending">${kindLabel[k]} not checked</span>`);
  if (n.uiOnly) items.push('<span class="badge warn">UI only &mdash; server enforcement not verified</span>');
  return `<p class="badges">${items.join("")}</p>`;
}

function overview(cases: Case[]) {
  const items = cases.map((c, index) => ({ n: normalizeCase(c), index }));
  const card = (status: Status, heading: string, note: string, detail: (n: NormalizedCase) => string) => {
    const list = items.filter(i => i.n.status === status);
    return `<div class="card ${status.toLowerCase()}"><h2>${heading} <span class="count">${list.length}</span></h2>
<p>${note}</p>${list.length ? "<ul>" + list.map(({ n, index }) =>
      `<li><a href="#case-${index}">${display(n.account)} &middot; ${display(n.title)}</a>${detail(n)}</li>`).join("") + "</ul>" : "<p>None.</p>"}</div>`;
  };
  const uiOnlyPassed = items.filter(i => i.n.status === "PASS" && i.n.uiOnly).length;
  return `<section class="overview">
${card("PASS", "Passed", "Every selected check matched the expectation.", n => n.uiOnly ? " (UI only)" : "")}
${card("FAIL", "Demonstrated mismatches", "Observed behavior differs from the expectation.", n => n.complete ? "" : " (coverage incomplete)")}
${card("INCOMPLETE", "Incomplete", "Not verified. This is neither a pass nor a mismatch.", n => n.blocked.length ? ` &mdash; ${n.blocked.length} check${n.blocked.length === 1 ? "" : "s"} not run` : "")}
</section>
${uiOnlyPassed ? `<p class="warn"><strong>${uiOnlyPassed} of the passed scenarios verify only the UI.</strong> A UI-only pass does not confirm that the server enforces the permission.</p>` : ""}`;
}

function matrixCell(n: NormalizedCase, index: number) {
  const done = n.evidenced.map(k => kindLabel[k]).join(" + ");
  const notRun = n.required.filter(k => !n.evidenced.includes(k)).map(k => kindLabel[k]).join(" + ");
  const what = n.uiOnly ? "UI only" : [done || "no evidence", notRun && "not run: " + notRun].filter(Boolean).join("; ");
  return `<a class="cell ${n.status.toLowerCase()}" href="#case-${index}"><strong>${n.status}</strong><br><small>${what}</small></a>`;
}

function matrix(cases: Case[]) {
  if (!cases.length) return "";
  const items = cases.map((c, index) => ({ n: normalizeCase(c), index }));
  const accounts = [...new Set(items.map(i => i.n.account))];
  const columns = [...new Map(items.map(i => [i.n.scenarioKey, i.n])).values()];
  const head = columns.map(n => `<th scope="col">${display(n.title)}${n.fixture ? `<br><small>Fixture ${display(n.fixture)}</small>` : ""}</th>`).join("");
  const rows = accounts.map(account => `<tr><th scope="row">${display(account)}</th>${columns.map(column => {
    const found = items.filter(i => i.n.account === account && i.n.scenarioKey === column.scenarioKey);
    return `<td>${found.length ? found.map(({ n, index }) => matrixCell(n, index)).join("") : '<span class="none">not planned</span>'}</td>`;
  }).join("")}</tr>`).join("");
  return `<section><h2>Account &times; scenario matrix</h2>
<table class="matrix"><thead><tr><th scope="col">Account</th>${head}</tr></thead><tbody>${rows}</tbody></table></section>`;
}

function expectedObserved(c: Case, check: CheckRow): [unknown, unknown] {
  const obs = c.observation;
  const {subject, expect} = c.rule;
  const structured = typeof expect.state === "object";
  const detail = c.mode === "observe" && "expected" in check ? check as import("./ui-observation.js").UIResult : undefined;
  if (detail) return [detail.expected, detail.observed];
  if (c.mode === "api") { const row = check as ApiCheckRow; return [row.expected, row.observed]; }
  const evidence: Record<string, [unknown, unknown]> = {
    identity: [c.expectedSubject ?? subject, {browser:obs?.browserSubject ?? null, api:obs?.apiSubject ?? null}],
    ui: [expect.ui, obs?.ui], api: [expect.api, obs?.api],
    uiState: [expect.state, structured ? obs?.uiState : obs?.uiTitle],
    apiState: [expect.state, structured ? obs?.apiState : obs?.apiTitle],
    state: [expect.state, undefined],
  };
  return evidence[check.layer] ?? [undefined, undefined];
}

/** Check label; API rows add the examined aspect, e.g. a JSON pointer. */
function checkLabel(c: Case, check: CheckRow) {
  const aspect = c.mode === "api" ? (check as ApiCheckRow).aspect : undefined;
  return escape(check.layer) + (aspect && aspect !== check.layer ? " · " + escape(aspect) : "");
}

function problemCard(c: Case, index: number) {
  const n = normalizeCase(c);
  const obs = c.observation;
  const types = [n.mismatches.length && "Permission mismatch", n.setupIssues.length && "Setup problem"].filter(Boolean) as string[];
  if (!types.length) types.push("Incomplete evidence");
  const row = (type: string, check: CheckRow) => {
    const [expected, observed] = expectedObserved(c, check);
    const detail = "diagnostic" in check ? (check as import("./ui-observation.js").UIResult).diagnostic?.detail : undefined;
    return `<tr><th scope="row">${type}</th><td>${checkLabel(c, check)}</td><td>${display(expected)}</td><td>${display(observed)}</td>
<td>${escape(check.reason)}${check.category ? " (" + escape(check.category) + ")" : ""}${detail ? "<br>" + display(detail) : ""}</td></tr>`;
  };
  const rows = [...n.mismatches.map(check => row("Mismatch", check)), ...n.setupIssues.map(check => row("Setup problem", check))].join("");
  const extra = [...(obs?.diagnostics ?? []), ...(obs?.cleanup === "failed" ? ["Cleanup failed"] : []),
    ...(c.missing.length ? ["Missing capabilities: " + c.missing.join(", ")] : [])];
  return `<article class="problem ${n.status.toLowerCase()}">
<h3><a href="#case-${index}">${display(n.account)} &middot; ${display(n.title)}</a> &mdash; ${n.status}</h3>
<p>${types.map(t => `<span class="badge">${t}</span>`).join("")}</p>
<p><strong>${display(n.account)}</strong> tested <strong>${display(n.title)}</strong>${n.fixture ? " on fixture " + display(n.fixture) : ""}${
    c.expectedSubject && c.expectedSubject !== n.account ? ". Expected signed-in identity: " + display(c.expectedSubject) : ""}.${
    c.presentation?.description ? " " + display(c.presentation.description) : ""}</p>
${rows ? `<table><thead><tr><th>Kind</th><th>Check</th><th>Expected</th><th>Observed</th><th>Explanation</th></tr></thead><tbody>${rows}</tbody></table>` : ""}
${extra.length ? "<ul>" + extra.map(e => "<li>" + escape(e) + "</li>").join("") + "</ul>" : ""}
${n.blocked.length ? `<p>Dependent checks that did not run: ${n.blocked.map(b => "<code>" + escape(b.layer) + "</code>").join(", ")}. They neither passed nor failed.</p>` : ""}
</article>`;
}

function problems(cases: Case[]) {
  const cards = cases.map((c, index) => ({ c, index, n: normalizeCase(c) })).filter(i => i.n.status !== "PASS" || !i.n.complete);
  return cards.length ? `<section><h2>Problems</h2>\n${cards.map(i => problemCard(i.c, i.index)).join("\n")}</section>` : "";
}

function caseSection(c: Case, index: number) {
  const obs = c.observation;
  const normalized = normalizeCase(c);
  const {subject, operation} = c.rule;
  const rows = c.checks.map(check => {
    const detail = c.mode === "observe" && "expected" in check ? check as import("./ui-observation.js").UIResult : undefined;
    const [expected, observed] = expectedObserved(c, check);
    const step = detail?.step;
    const binding = step ? `<br>${display(step.purpose)} · Profile ${display(step.profile)} · Screen ${display(step.screen)} · Context ${display(step.expectedContext)}${step.expectedObject ? " · Object " + display(step.expectedObject) : ""}` : "";
    return `<tr><th scope="row">${detail ? escape(detail.group) + " · " : ""}${checkLabel(c, check)}</th><td><strong>${escape(check.outcome)}</strong></td>
<td>${display(expected)}</td><td>${display(observed)}</td><td>${escape(check.reason)}${binding}${detail?.diagnostic?.detail ? "<br>" + display(detail.diagnostic.detail) : ""}${detail?.observedAt ? "<br>" + display(detail.observedAt) : ""}
${check.category ? "(" + escape(check.category) + ")" : ""}</td></tr>`;
  }).join("");
  const heading = [subject,c.presentation?.target,c.presentation?.control ?? operation].filter(Boolean).map(display).join(" &middot; ");
  return `<section id="case-${index}"><h2>${heading} &mdash; ${caseOutcome(c)}</h2>
${badges(normalized)}
${c.presentation ? "<p>"+display(c.presentation.description)+"</p>" : ""}
<p>${c.api ? "<strong>API check</strong> · " + display(c.api.method + " " + c.api.path) + " · " + display(c.api.object) + " object · " : ""}Rule <code>${escape(c.rule.id)}</code>${c.mode === "observe" ? " · Observe UI · Fixture " + display(c.fixture) : ""} · Coverage <b>${c.complete ? "complete" : "incomplete"}</b>
 · Cleanup <b>${display(obs?.cleanup)}</b></p>
${obs?.uiInitial || obs?.apiInitial ? "<p>Observed initial state &middot; UI " + display(obs.uiInitial) + " &middot; API " + display(obs.apiInitial) + "</p>" : ""}
<table><thead><tr><th>Check</th><th>Result</th><th>Expected</th><th>Observed</th><th>Explanation</th></tr></thead>
<tbody>${rows}</tbody></table>
${c.missing.length ? "<p>Missing capabilities: " + escape(c.missing.join(", ")) + "</p>" : ""}
${obs?.interruptions?.map(i => "<p>"+display(i.at)+" &middot; "+display(i.profile)+" &middot; "+display(i.code)+(i.restarted ? " &mdash; restarted from prerequisites" : " &mdash; stopped")+"</p>").join("") ?? ""}
${obs?.diagnostics?.map(d => "<p>" + escape(d) + "</p>").join("") ?? ""}</section>`;
}

const pageStyle = `body{max-width:76rem;margin:auto;padding:2rem;color:#1c2933;font:1rem/1.5 system-ui,sans-serif}
h1,h2{line-height:1.2} section{margin:2rem 0;overflow:auto}table{border-collapse:collapse;width:100%}
th,td{text-align:left;vertical-align:top;padding:.5rem;border-bottom:1px solid #bac8d0;overflow-wrap:anywhere}
thead{background:#e8eff3}code{overflow-wrap:anywhere}
.overview{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:1rem;overflow:visible}
.card{border:1px solid #bac8d0;border-left-width:.5rem;border-radius:.25rem;padding:.25rem 1rem .75rem}
.card.pass{border-left-color:#1a7f37}.card.fail{border-left-color:#b42318}.card.incomplete{border-left-color:#9a6700}
.card ul{margin:0;padding-left:1.25rem}.count{font-weight:400}
.badges{margin:.25rem 0}.badge{display:inline-block;border:1px solid #52616b;border-radius:1rem;padding:0 .6rem;margin:0 .4rem .25rem 0;font-size:.85rem}
.badge.pending{border-style:dashed;color:#52616b}.badge.warn,p.warn{background:#fff4d6;border-color:#9a6700}
p.warn{border-left:.5rem solid #9a6700;padding:.5rem 1rem}
.problem{border:1px solid #bac8d0;border-left-width:.5rem;border-radius:.25rem;padding:0 1rem .5rem;margin:1rem 0}
.problem.fail{border-left-color:#b42318}.problem.incomplete,.problem.pass{border-left-color:#9a6700}
.matrix td,.matrix th{border:1px solid #bac8d0}.matrix .none{color:#52616b}
.cell{display:block;border-left:.4rem solid;padding:.1rem .5rem;margin:.2rem 0;color:inherit;text-decoration:none}
.cell.pass{border-color:#1a7f37}.cell.fail{border-color:#b42318;background:#fdecea}.cell.incomplete{border-color:#9a6700;background:#fff4d6}`;

/** Shared page shell: no script, no network, no external resource. */
export function page(title: string, body: string, extraStyle = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(title)}</title><style>
${pageStyle}${extraStyle}</style></head>
<body><main>${body}</main></body></html>\n`;
}

export function renderHTML(report: Report) {
  const outcome = report.failed ? "Mismatch detected" : report.complete ? "Passed" : "Undetermined";
  const counts = summarizeCases(report.cases);
  return page("AccessCheck permission report", `<h1>AccessCheck permission report</h1><p>Outcome <strong>${outcome}</strong>
 · Coverage <strong>${report.complete ? "complete" : "incomplete"}</strong></p>
<p>${counts.planned} planned cases across ${counts.accounts} accounts${report.durationMs === undefined ? "" : ` in ${(report.durationMs/1000).toFixed(1)} seconds`}.
${counts.passed} passed, ${counts.failed} failed, ${counts.incomplete} incomplete. Cases with incomplete coverage: ${counts.incompleteCoverage}.</p>
${report.cases.some(c => c.mode === "observe") ? "<p>UI observations do not test API enforcement or resulting data changes.</p>" : ""}
${report.cases.some(c => c.mode === "api" && !c.api?.mutation) ? "<p>GET-only API checks verify server responses only. They do not test the UI or resulting data changes.</p>" : ""}
${report.cases.some(c => c.api?.mutation) ? "<p>API mutation checks report the action response, independently read state, and cleanup separately.</p>" : ""}
<p>Run <code>${escape(report.runId)}</code> · Mode ${escape(report.mode)}</p>
${report.error ? "<p>" + escape(report.error) + "</p>" : ""}
${overview(report.cases)}
${matrix(report.cases)}
${problems(report.cases)}
${report.cases.map((c, i) => caseSection(c, i)).join("")}`);
}
