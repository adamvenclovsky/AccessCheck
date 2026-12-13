import { caseOutcome, summarizeCases } from "./evaluation.js";
import type { Rule } from "./core.js";
import type { Observation, evaluate } from "./evaluation.js";
import type { ApiCheckRow } from "./api/evaluate.js";

type Case = ReturnType<typeof evaluate> & {
  caseId?: string;
  mode?: string;
  fixture?: string;
  rule: Rule;
  expectedSubject?: string;
  presentation?:{description:string;target:string;control:string};
  observation?: Observation;
  missing: string[];
  api?: {account:string;method:string;path:string;object:string};
};
interface Report {
  cases: Case[];
  runId: string;
  mode: string;
  complete: boolean;
  failed: boolean;
  error?: string;
  durationMs?:number;
}

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function display(value: unknown) {
  if (value == null) return "Unavailable";
  return escape(typeof value === "string" ? value : JSON.stringify(value));
}

function caseSection(c: Case) {
  const obs = c.observation;
  const {subject, operation, expect} = c.rule;
  const structured = typeof expect.state === "object";
  const evidence: Record<string, [unknown, unknown]> = {
    identity: [c.expectedSubject ?? subject, {browser:obs?.browserSubject ?? null, api:obs?.apiSubject ?? null}],
    ui: [expect.ui, obs?.ui], api: [expect.api, obs?.api],
    uiState: [expect.state, structured ? obs?.uiState : obs?.uiTitle],
    apiState: [expect.state, structured ? obs?.apiState : obs?.apiTitle],
    state: [expect.state, undefined],
  };
  const rows = c.checks.map(check => {
    const detail = c.mode === "observe" && "expected" in check ? check as import("./ui-observation.js").UIResult : undefined;
    const api = c.mode === "api" ? check as ApiCheckRow : undefined;
    const [expected, observed] = detail ? [detail.expected,detail.observed] : api ? [api.expected,api.observed] : evidence[check.layer] ?? [];
    const step = detail?.step;
    const binding = step ? `<br>${display(step.purpose)} · Profile ${display(step.profile)} · Screen ${display(step.screen)} · Context ${display(step.expectedContext)}${step.expectedObject ? " · Object " + display(step.expectedObject) : ""}` : "";
    return `<tr><th scope="row">${detail ? escape(detail.group) + " · " : ""}${escape(check.layer)}${api && api.aspect !== check.layer ? " · " + escape(api.aspect) : ""}</th><td><strong>${escape(check.outcome)}</strong></td>
<td>${display(expected)}</td><td>${display(observed)}</td><td>${escape(check.reason)}${binding}${detail?.diagnostic?.detail ? "<br>" + display(detail.diagnostic.detail) : ""}${detail?.observedAt ? "<br>" + display(detail.observedAt) : ""}
${check.category ? "(" + escape(check.category) + ")" : ""}</td></tr>`;
  }).join("");
  const heading = [subject,c.presentation?.target,c.presentation?.control ?? operation].filter(Boolean).map(display).join(" &middot; ");
  return `<section><h2>${heading} &mdash; ${caseOutcome(c)}</h2>
${c.presentation ? "<p>"+display(c.presentation.description)+"</p>" : ""}
<p>${c.api ? "<strong>API check</strong> · " + display(c.api.method + " " + c.api.path) + " · " + display(c.api.object) + " object · " : ""}Rule <code>${escape(c.rule.id)}</code>${c.mode === "observe" ? " · Observe UI · Fixture " + display(c.fixture) : ""} · Coverage <b>${c.complete ? "complete" : "incomplete"}</b>
 · Cleanup <b>${display(obs?.cleanup)}</b></p>
${obs?.uiInitial || obs?.apiInitial ? "<p>Observed initial state &middot; UI " + display(obs.uiInitial) + " &middot; API " + display(obs.apiInitial) + "</p>" : ""}
<table><thead><tr><th>Check</th><th>Result</th><th>Expected</th><th>Observed</th><th>Explanation</th></tr></thead>
<tbody>${rows}</tbody></table>
${c.missing.length ? "<p>Missing capabilities: " + escape(c.missing.join(", ")) + "</p>" : ""}
${obs?.interruptions?.map(i => "<p>"+display(i.at)+" ? "+display(i.profile)+" ? "+display(i.code)+(i.restarted ? " ? restarted from prerequisites" : " ? stopped")+"</p>").join("") ?? ""}
${obs?.diagnostics?.map(d => "<p>" + escape(d) + "</p>").join("") ?? ""}</section>`;
}

export function renderHTML(report: Report) {
  const outcome = report.failed ? "Mismatch detected" : report.complete ? "Passed" : "Undetermined";
  const counts = summarizeCases(report.cases);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>AccessCheck permission report</title><style>
body{max-width:76rem;margin:auto;padding:2rem;color:#1c2933;font:1rem/1.5 system-ui,sans-serif}
h1,h2{line-height:1.2} section{margin:2rem 0;overflow:auto}table{border-collapse:collapse;width:100%}
th,td{text-align:left;vertical-align:top;padding:.5rem;border-bottom:1px solid #bac8d0;overflow-wrap:anywhere}
thead{background:#e8eff3}code{overflow-wrap:anywhere}</style></head>
<body><main><h1>AccessCheck permission report</h1><p>Outcome <strong>${outcome}</strong>
 · Coverage <strong>${report.complete ? "complete" : "incomplete"}</strong></p>
<p>${counts.planned} planned cases across ${counts.accounts} accounts${report.durationMs === undefined ? "" : ` in ${(report.durationMs/1000).toFixed(1)} seconds`}.
${counts.passed} passed, ${counts.failed} failed, ${counts.incomplete} incomplete. Cases with incomplete coverage: ${counts.incompleteCoverage}.</p>
${report.cases.some(c => c.mode === "observe") ? "<p>UI observations do not test API enforcement or resulting data changes.</p>" : ""}
${report.cases.some(c => c.mode === "api") ? "<p>API checks verify server responses only. They do not test the UI or resulting data changes.</p>" : ""}
<p>Run <code>${escape(report.runId)}</code> · Mode ${escape(report.mode)}</p>
${report.error ? "<p>" + escape(report.error) + "</p>" : ""}
${report.cases.map(caseSection).join("")}</main></body></html>\n`;
}
