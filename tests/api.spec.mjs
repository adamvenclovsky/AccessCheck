import { test, expect } from "@playwright/test";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isPointer, resolvePointer } from "../dist/api/json-pointer.js";
import { getJson } from "../dist/api/client.js";
import { createServer } from "node:http";
import { inspectIdentity, inspectJson, inspectResponse } from "../dist/api/inspect.js";
import { evaluateApiCase } from "../dist/api/evaluate.js";
import { apiProject, apiShape } from "../dist/api/schema.js";
import { z } from "zod";
import { apiPlan } from "../dist/api/plan.js";
import { canary, startApiTarget } from "../scripts/api-target.mjs";

const example = () => JSON.parse(readFileSync("examples/api-documents.json", "utf8"));
const allow = { access: "allow", status: [200] };
const deny = { access: "deny", status: [403, 404] };
const response = (status, value) => ({ kind: "response", status, ...(value !== undefined && { body: { kind: "json", value } }) });

/** Runs the real CLI as a child, so the fictional API in this process keeps serving. */
async function cli(info, args, { env = {}, files = {} } = {}) {
  for (const [name, content] of Object.entries(files)) writeFileSync(info.outputPath(name), content);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("AC_API_")));
  const child = fork("dist/cli.js", args, { silent: true, env: { ...clean, ...env } });
  let output = "";
  const messages = [];
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  child.on("message", message => messages.push(message));
  const [code] = await once(child, "close");
  return { code, output, messages };
}

async function run(info, config, env) {
  const project = info.outputPath("project.json");
  const report = info.outputPath("report.json");
  const html = info.outputPath("report.html");
  const result = await cli(info, ["run", project, report, "--html", html], { env, files: { "project.json": JSON.stringify(config) } });
  const written = (existsSync(report) ? readFileSync(report, "utf8") : "") + (existsSync(html) ? readFileSync(html, "utf8") : "");
  for (const secret of [canary, ...Object.values(env)]) expect(result.output + written).not.toContain(secret);
  expect(result.messages.filter(m => m?.event === "browser")).toEqual([]);
  return { ...result, report: existsSync(report) ? JSON.parse(readFileSync(report, "utf8")) : undefined,
    html: existsSync(html) ? readFileSync(html, "utf8") : "" };
}

async function withTarget(options, action) {
  const target = await startApiTarget(options);
  try { return await action(target); } finally { await target.close(); }
}

const configFor = (origin, change = c => c) => {
  const config = example();
  config.environment.baseURL = origin;
  return change(config);
};
const tokensOf = target => ({ AC_API_ALICE: target.tokens.alice, AC_API_BOB: target.tokens.bob });
const row = (c, aspect) => c.checks.find(r => r.aspect === aspect);

test.describe("API credential redaction", () => {
  for (const { name, token, marker, identityMode, value, expected, status, outcome } of [
    { name: "long reflected token", token: "LONG_TOKEN_CANARY_" + "a".repeat(145),
      marker: "LONG_TOKEN_CANARY_", value: token => token, expected: () => "[redacted]", status: 1, outcome: "FAIL" },
    { name: "embedded token across the display boundary", token: "BOUNDARY_CANARY_suffix",
      marker: "BOUNDARY_CANARY", value: token => "p".repeat(103) + token + " tail", expected: value => value, status: 0, outcome: "PASS" },
    { name: "token with quotes and backslashes", token: String.raw`ESCAPED_CANARY_"quoted\suffix`,
      marker: "ESCAPED_CANARY_", value: token => "p".repeat(96) + token + " tail", expected: () => "public value", status: 1, outcome: "FAIL" },
    { name: "token-bearing mismatched identity", token: "IDENTITY_MISMATCH_CANARY_" + "b".repeat(145),
      marker: "IDENTITY_MISMATCH_CANARY_", identityMode: "mismatch", status: 2, outcome: "INCONCLUSIVE" },
    { name: "token-bearing matching identity", token: "IDENTITY_MATCH_CANARY_" + "c".repeat(145),
      marker: "IDENTITY_MATCH_CANARY_", identityMode: "verified", value: () => "public value",
      expected: () => "public value", status: 0, outcome: "PASS" },
  ]) {
    test(name, async ({}, info) => {
      const requests = [];
      const server = createServer((req, res) => {
        requests.push(req.url);
        const supplied = req.headers.authorization?.slice("Bearer ".length);
        if (supplied !== token) { res.writeHead(401).end(); return; }
        res.setHeader("Content-Type", "application/json");
        const body = req.url === "/api/me"
          ? { user: { email: identityMode ? "Account " + supplied : "alice@example.test" } }
          : { document: value?.(supplied), hidden: "UNSELECTED_BODY_CANARY" };
        res.end(JSON.stringify(body));
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const config = configFor("http://127.0.0.1:" + server.address().port);
        if (identityMode === "verified") config.accounts.alice.expectedIdentity = "Account " + token;
        const c = config.scenarios[0];
        c.expect.json = [{ pointer: "/document", equals: expected?.(value?.(token)) ?? "public value" }];
        config.suite = [c.id];
        const jsonPath = info.outputPath("report.json"), htmlPath = info.outputPath("report.html");
        const result = await cli(info, ["run", info.outputPath("project.json"), jsonPath, "--html", htmlPath], {
          files: { "project.json": JSON.stringify(config) }, env: { AC_API_ALICE: token },
        });
        expect(result.code).toBe(status);
        const json = readFileSync(jsonPath, "utf8"), html = readFileSync(htmlPath, "utf8");
        for (const [channel, content] of [["JSON", json], ["HTML", html], ["CLI", result.output]]) {
          expect.soft(content.includes(marker), channel + " exposed the credential marker").toBe(false);
          expect(content.includes("UNSELECTED_BODY_CANARY"), channel + " exposed the response body").toBe(false);
        }
        const report = JSON.parse(json).cases[0];
        const identity = row(report, "identity");
        if (identityMode === "mismatch") {
          expect(identity.outcome).toBe(outcome);
          expect(row(report, "access").outcome).toBe("NOT_RUN");
          expect(requests).toEqual(["/api/me"]);
        } else {
          expect(identity.outcome).toBe("PASS");
          expect(row(report, "json /document equals").outcome).toBe(outcome);
          expect(requests).toEqual(["/api/me", "/api/documents/doc-A"]);
        }
        const displayed = identityMode ? identity.observed : row(report, "json /document equals").observed;
        expect(displayed.length).toBeLessThanOrEqual(120);
        expect(displayed.includes("[redacted]")).toBe(true);
      } finally { await new Promise(resolve => server.close(resolve)); }
    });
  }
});

test.describe("API permission checks", () => {
  test("one configuration verifies allowed and denied access to two objects", async ({}, info) => {
    await withTarget({}, async target => {
      const r = await run(info, configFor(target.origin), tokensOf(target));
      expect(r.code, r.output).toBe(0);
      expect(r.report.adapterVersion).toBe("http-api/1");
      expect(r.report.cases.map(c => [c.caseId, c.mode, c.api.object, c.complete, c.failed])).toEqual([
        ["alice-reads-own-A", "api", "own", true, false],
        ["alice-reads-foreign-B", "api", "foreign", true, false],
        ["bob-reads-own-B", "api", "own", true, false],
        ["bob-reads-foreign-A", "api", "foreign", true, false],
        ["bob-list-hides-A", "api", "foreign", true, false],
      ]);
      expect(r.html).toContain("<strong>API check</strong>");
      expect(r.html).toContain("API checks verify server responses only.");
      // Identity is verified once per account, before that account's requests.
      expect(target.requests.filter(q => q.path === "/api/me")).toHaveLength(2);
    });
  });

  test("a foreign object served to the wrong account is a finding with exit 1", async ({}, info) => {
    await withTarget({ fault: "leak" }, async target => {
      const r = await run(info, configFor(target.origin), tokensOf(target));
      expect(r.code, r.output).toBe(1);
      const leaked = r.report.cases.find(c => c.caseId === "bob-reads-foreign-A");
      expect(row(leaked, "access")).toMatchObject({ outcome: "FAIL", category: "server authorization", observed: "allow (HTTP 200)" });
      const listed = r.report.cases.find(c => c.caseId === "bob-list-hides-A");
      expect(row(listed, "json /items noneMatch")).toMatchObject({ outcome: "FAIL", category: "server authorization" });
      expect(r.report.cases.filter(c => c.failed).map(c => c.caseId)).toEqual(["bob-reads-foreign-A", "bob-list-hides-A"]);
    });
  });

  test("an own object that the account can no longer read is a finding with exit 1", async ({}, info) => {
    await withTarget({}, async target => {
      // The fictional API answers 404 for this object, the same way it hides foreign objects.
      const config = configFor(target.origin, c => { c.scenarios[0].params.id = "doc-gone"; return c; });
      const r = await run(info, config, tokensOf(target));
      expect(r.code, r.output).toBe(1);
      const own = r.report.cases.find(c => c.caseId === "alice-reads-own-A");
      expect(row(own, "access")).toMatchObject({ outcome: "FAIL", category: "functional regression" });
    });
  });

  test("a rejected token stops that account's requests and leaves verification incomplete", async ({}, info) => {
    await withTarget({}, async target => {
      const r = await run(info, configFor(target.origin), { ...tokensOf(target), AC_API_BOB: "expired-token" });
      expect(r.code, r.output).toBe(2);
      for (const c of r.report.cases.filter(c => c.rule.subject === "bob")) {
        expect(row(c, "identity")).toMatchObject({ outcome: "INCONCLUSIVE", category: "invalid credential", observed: "HTTP 401" });
        expect(row(c, "access")).toMatchObject({ outcome: "NOT_RUN", reason: "Identity prerequisite failed" });
        expect(c.complete).toBe(false);
      }
      expect(r.report.cases.filter(c => c.rule.subject === "alice").every(c => c.complete && !c.failed)).toBe(true);
      expect(target.requests.filter(q => q.user === null).map(q => q.path)).toEqual(["/api/me"]);
    });
  });

  test("an identity that belongs to another account blocks dependent requests", async ({}, info) => {
    await withTarget({}, async target => {
      const r = await run(info, configFor(target.origin), { ...tokensOf(target), AC_API_BOB: target.tokens.alice });
      expect(r.code, r.output).toBe(2);
      const c = r.report.cases.find(c => c.caseId === "bob-reads-foreign-A");
      expect(row(c, "identity")).toMatchObject({ outcome: "INCONCLUSIVE", observed: "alice@example.test" });
      expect(target.requests.filter(q => q.path === "/api/documents/doc-A")).toHaveLength(1);
    });
  });

  test("an unreachable application is incomplete, not a pass", async ({}, info) => {
    const target = await startApiTarget();
    await target.close();
    const r = await run(info, configFor(target.origin), tokensOf(target));
    expect(r.code, r.output).toBe(2);
    expect(r.report.failed).toBe(false);
    for (const c of r.report.cases)
      expect(row(c, "identity")).toMatchObject({ outcome: "INCONCLUSIVE", reason: "Target application unreachable" });
  });

  test("a server error is never counted as a correct denial", async ({}, info) => {
    await withTarget({ fault: "server-error" }, async target => {
      const r = await run(info, configFor(target.origin), tokensOf(target));
      expect(r.code, r.output).toBe(2);
      const denied = r.report.cases.find(c => c.caseId === "bob-reads-foreign-A");
      expect(row(denied, "access")).toMatchObject({ outcome: "INCONCLUSIVE", category: "environment problem", observed: "HTTP 500" });
      expect(r.report.cases.some(c => c.checks.some(r => r.outcome === "PASS" && r.aspect === "access"))).toBe(false);
    });
  });

  test("different endpoint and field names need only a different configuration", async ({}, info) => {
    await withTarget({ layout: "renamed", fault: "leak" }, async target => {
      const config = configFor(target.origin, c => ({
        ...c,
        identity: { path: "/v2/whoami", pointer: "/principal" },
        requests: { "file.get": { method: "GET", path: "/v2/files/{fileId}" }, "files.list": { method: "GET", path: "/v2/files" } },
        scenarios: [
          { id: "alice-own", account: "alice", request: "file.get", params: { fileId: "doc-A" }, object: "own",
            expect: { ...allow, json: [{ pointer: "/uuid", equals: "doc-A" }, { pointer: "/ownedBy", equals: "alice@example.test" }] } },
          { id: "alice-foreign", account: "alice", request: "file.get", params: { fileId: "doc-B" }, object: "foreign", expect: deny },
          { id: "bob-foreign", account: "bob", request: "file.get", params: { fileId: "doc-A" }, object: "foreign", expect: deny },
          { id: "bob-list", account: "bob", request: "files.list", object: "foreign",
            expect: { ...allow, json: [{ pointer: "/data", noneMatch: { pointer: "/uuid", equals: "doc-A" } }] } },
        ],
        suite: ["alice-own", "alice-foreign", "bob-foreign", "bob-list"],
      }));
      const r = await run(info, config, tokensOf(target));
      expect(r.code, r.output).toBe(1);
      expect(r.report.cases.map(c => [c.caseId, c.failed])).toEqual([
        ["alice-own", false], ["alice-foreign", false], ["bob-foreign", true], ["bob-list", true]]);
    });
  });

  test("tokens can come from credentials.env next to the project and a missing one is reported", async ({}, info) => {
    await withTarget({}, async target => {
      writeFileSync(info.outputPath("credentials.env"), "AC_API_ALICE=" + target.tokens.alice + "\n");
      const r = await run(info, configFor(target.origin), {});
      expect(r.code, r.output).toBe(2);
      expect(r.output).not.toContain(target.tokens.alice);
      expect(r.report.cases.filter(c => c.rule.subject === "alice").every(c => c.complete)).toBe(true);
      const bob = r.report.cases.find(c => c.rule.subject === "bob");
      expect(row(bob, "identity")).toMatchObject({ reason: "API token variable is not set", category: "invalid credential" });
    });
  });

  test("validate and plan work offline, replay is refused", async ({}, info) => {
    const files = { "project.json": JSON.stringify(example()) };
    const env = { AC_API_ALICE: "token-a", AC_API_BOB: "token-b" };
    const project = info.outputPath("project.json");
    const validate = await cli(info, ["validate", project], { files, env });
    expect(validate.code, validate.output).toBe(0);
    const planned = await cli(info, ["plan", project], { files, env });
    expect(planned.code, planned.output).toBe(0);
    const plan = JSON.parse(planned.output);
    expect(plan.map(c => [c.caseId, c.mode, c.request.path])).toContainEqual(["bob-reads-foreign-A", "api", "/api/documents/doc-A"]);
    const replay = await cli(info, ["replay", project, project, info.outputPath("replay.json")], { files });
    expect(replay.code).toBe(2);
    expect(replay.output).toContain("Version 4 supports validate, plan and run");
  });

  test("plan warns about unset token variables before anything runs", async ({}, info) => {
    const files = { "project.json": JSON.stringify(example()) };
    const project = info.outputPath("project.json");
    const plan = await cli(info, ["plan", project], { files, env: { AC_API_ALICE: "token-a" } });
    expect(plan.code).toBe(2);
    expect(plan.output).toContain("Token variable AC_API_BOB for bob is not set");
    expect(plan.output).not.toContain("AC_API_ALICE for");
    expect(plan.output).not.toContain("token-a");
    // A token in credentials.env next to the project counts as set.
    const withFile = await cli(info, ["plan", project],
      { files: { ...files, "credentials.env": "AC_API_BOB=token-b\n" }, env: { AC_API_ALICE: "token-a" } });
    expect(withFile.code, withFile.output).toBe(0);
    const validate = await cli(info, ["validate", project], { files });
    expect(validate.code).toBe(0);
    expect(validate.output).toContain("Token variable AC_API_ALICE for alice is not set");
  });

  test("doctor explains that it does not check API projects", async ({}, info) => {
    const doctor = await cli(info, ["doctor", info.outputPath("project.json")], { files: { "project.json": JSON.stringify(example()) } });
    expect(doctor.code).toBe(2);
    expect(doctor.output).toContain("This is a version 4 API check project");
    expect(doctor.output).not.toContain("Invalid");
  });
});

test.describe("API configuration validation", () => {
  const issues = config => apiProject.safeParse(config).error?.issues.map(i => i.path.join(".") + ": " + i.message) ?? [];

  test("published structural schema matches runtime input", () => {
    expect(JSON.parse(readFileSync("schemas/api-checks-v4.json", "utf8"))).toEqual(z.toJSONSchema(apiShape, { io: "input" }));
  });

  test("the example is valid and plans encoded paths", () => {
    expect(issues(example())).toEqual([]);
    const config = example();
    config.scenarios[0].params.id = "../admin?x=1";
    expect(apiPlan(apiProject.parse(config))[0].request.path).toBe("/api/documents/..%2Fadmin%3Fx%3D1");
  });

  test("references, parameters, origins and statuses are checked", () => {
    const config = example();
    config.environment.baseURL = "http://staging.example.test";
    config.scenarios[0].account = "carol";
    config.scenarios[1].params = {};
    config.scenarios[2].params.extra = "x";
    config.suite.push("missing", "alice-reads-own-A");
    const found = issues(config);
    expect(found).toEqual(expect.arrayContaining([
      "environment.baseURL: Expected an HTTPS origin or HTTP loopback origin",
      "scenarios.0.account: Unknown account",
      "scenarios.1.params: Missing path parameter: id",
      "scenarios.2.params.extra: Unused path parameter",
      "suite.5: Unknown scenario",
      "suite.6: Duplicate scenario selection",
    ]));
  });

  test("parameter values cannot form dot segments that reach another endpoint", () => {
    for (const value of ["..", "."]) {
      const config = example();
      config.scenarios[0].params.id = value;
      expect(issues(config), value).toContain("scenarios.0.params: The path cannot contain . or .. segments");
    }
    // Percent signs in values are encoded, so "%2e%2e" stays a literal name and is safe.
    for (const value of ["doc..v2", "%2e%2e", ".%2e"]) {
      const config = example();
      config.scenarios[0].params.id = value;
      expect(issues(config), value).toEqual([]);
    }
    // An encoded dot segment written in the template itself is still collapsed by URL parsing.
    const config = example();
    config.requests["document.read"].path = "/api/documents/{id}/%2E%2e";
    expect(issues(config)).toContain("requests.document.read.path: The path cannot contain . or .. segments");
    expect(issues(config)).not.toContain("scenarios.0.params: The path cannot contain . or .. segments");
    const identity = example();
    identity.identity.path = "/api/x/../me";
    expect(issues(identity)).toContain("identity.path: The path cannot contain . or .. segments");
  });

  test("write methods and statuses that are not permission decisions are rejected", () => {
    const config = example();
    config.requests["document.read"].method = "DELETE";
    config.scenarios[0].expect.status = [403];
    config.scenarios[3].expect = { access: "deny", status: [401, 500] };
    expect(issues(config)).toEqual(expect.arrayContaining([
      expect.stringMatching(/^requests\.document\.read\.method: /u),
      "scenarios.0.expect.status.0: Allowed access expects a 2xx status",
      "scenarios.3.expect.status.0: Denied access expects a 4xx status other than 401",
      "scenarios.3.expect.status.1: Denied access expects a 4xx status other than 401",
    ]));
  });
});

test.describe("API HTTP client", () => {
  test("a body that outlasts the timeout is a timeout, not an unreadable body", async () => {
    const server = createServer((_, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("{");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const baseURL = "http://127.0.0.1:" + server.address().port;
      const result = await getJson({ baseURL, timeoutMs: 200 }, "/slow", "token", new AbortController().signal);
      expect(result).toEqual({ kind: "failed", reason: "timeout" });
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
});

test.describe("API response classification", () => {
  test("JSON pointers follow RFC 6901", () => {
    const doc = { "a/b": { "m~n": [10, { id: "x" }] } };
    expect(resolvePointer(doc, "/a~1b/m~0n/1/id")).toEqual({ found: true, value: "x" });
    expect(resolvePointer(doc, "/a~1b/m~0n/2")).toEqual({ found: false });
    expect(resolvePointer(doc, "/a~1b/m~0n/01")).toEqual({ found: false });
    expect(resolvePointer({ toString: 1 }, "/constructor")).toEqual({ found: false });
    expect(resolvePointer(doc, "")).toEqual({ found: true, value: doc });
    // Validation stays linear on hostile input instead of backtracking exponentially.
    const started = Date.now();
    expect(isPointer("/".repeat(5000) + "~")).toBe(false);
    expect(Date.now() - started).toBeLessThan(100);
    expect(["", "/", "/a~0b", "//"].every(isPointer)).toBe(true);
    expect(["a", "/~2", "/~"].some(isPointer)).toBe(false);
  });

  test("only success and configured denials are authorization decisions", () => {
    const table = [
      [deny, response(200, {}), { result: "allow", status: 200 }],
      [deny, response(404), { result: "deny", status: 404 }],
      [deny, response(400), { result: "unavailable", problem: "unexpected_status", status: 400 }],
      [deny, response(500), { result: "unavailable", problem: "server_error", status: 500 }],
      [deny, response(401), { result: "unavailable", problem: "credential_rejected", status: 401 }],
      [deny, response(302), { result: "unavailable", problem: "redirected", status: 302 }],
      [deny, { kind: "failed", reason: "timeout" }, { result: "unavailable", problem: "timeout" }],
      [allow, response(403), { result: "deny", status: 403 }],
      // Losing access to an own object is a finding even when the API hides objects with 404.
      [allow, response(404), { result: "deny", status: 404 }],
      [allow, response(400), { result: "deny", status: 400 }],
      [allow, response(204), { result: "unavailable", problem: "unexpected_status", status: 204 }],
      [{ ...allow, json: [{ pointer: "/id", equals: "a" }] }, { kind: "response", status: 200, body: { kind: "unreadable" } },
        { result: "unavailable", problem: "unexpected_body", status: 200 }],
    ];
    for (const [expectation, http, expected] of table) expect(inspectResponse(expectation, http)).toEqual(expected);
  });

  test("identity responses are verified by value", () => {
    expect(inspectIdentity(response(200, { me: { id: 7 } }), "/me/id", "7")).toEqual({ result: "verified", observed: "7" });
    expect(inspectIdentity(response(200, { me: {} }), "/me/id", "7")).toMatchObject({ problem: "identity_field_missing" });
    expect(inspectIdentity(response(401), "/me/id", "7")).toMatchObject({ problem: "credential_rejected" });
    // A valid token without access to the identity endpoint is not an invalid sign-in.
    expect(inspectIdentity(response(403), "/me/id", "7")).toMatchObject({ problem: "unexpected_status", status: 403 });
  });

  test("JSON expectations never copy a forbidden value and bound long values", () => {
    expect(inspectJson({ salary: 100000 }, { pointer: "/salary", absent: true })).toMatchObject({ observed: "present", verdict: "mismatch" });
    expect(inspectJson({ id: "x".repeat(500) }, { pointer: "/id", equals: "y" }).observed.length).toBeLessThanOrEqual(120);
    expect(inspectJson({ items: {} }, { pointer: "/items", noneMatch: { pointer: "/id", equals: 1 } }))
      .toMatchObject({ verdict: "unavailable", observed: "object" });
    // A misspelled item pointer must not pass as "no foreign item listed".
    expect(inspectJson({ items: [{ uuid: "a" }] }, { pointer: "/items", noneMatch: { pointer: "/id", equals: "a" } }))
      .toMatchObject({ verdict: "unavailable", observed: "no item has /id" });
    // An empty list may come from a wrong pointer or a filtered page, so it proves nothing.
    expect(inspectJson({ items: [] }, { pointer: "/items", noneMatch: { pointer: "/id", equals: "a" } }))
      .toMatchObject({ verdict: "unavailable", observed: "empty list" });
    expect(inspectJson({ items: [] }, { pointer: "/items", someMatch: { pointer: "/id", equals: "a" } })).toMatchObject({ verdict: "mismatch" });
  });

  test("an absent check passes only when the field's parent exists", () => {
    const body = { user: { name: "Bob" }, profile: { salary: 90000 } };
    expect(inspectJson(body, { pointer: "/user/salary", absent: true })).toMatchObject({ observed: "absent", verdict: "match" });
    expect(inspectJson(body, { pointer: "/salary", absent: true })).toMatchObject({ verdict: "match" });
    // A misspelled parent or a moved field must not pass as "not leaked".
    for (const pointer of ["/usr/salary", "/user/name/salary", "/items/0/salary"])
      expect(inspectJson(body, { pointer, absent: true }), pointer).toMatchObject({ observed: "parent missing", verdict: "unavailable" });
    const leak = inspectJson(body, { pointer: "/profile/salary", absent: true });
    expect(leak).toMatchObject({ observed: "present", verdict: "mismatch" });
    expect(JSON.stringify(leak)).not.toContain("90000");
  });

  test("evaluation keeps unverified identity and missing evidence incomplete", () => {
    const [planned] = apiPlan(apiProject.parse(example()));
    expect(evaluateApiCase(planned, undefined)).toMatchObject({ complete: false, failed: false });
    const blocked = evaluateApiCase(planned, { identity: { result: "unavailable", problem: "target_unreachable" } });
    expect(blocked.checks.map(c => c.outcome)).toEqual(["INCONCLUSIVE", "NOT_RUN", "NOT_RUN", "NOT_RUN"]);
    expect(blocked).toMatchObject({ complete: false, failed: false });
  });
});
