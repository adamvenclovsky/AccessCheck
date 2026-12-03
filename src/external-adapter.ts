import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { bindDemo } from "./demo-client.js";
import type { ExternalConfig } from "./core.js";
import { ExecutionProblem } from "./evaluation.js";

export function externalAdapter(config: ExternalConfig, projectPath: string) {
  return bindDemo(async () => {
    const owner = randomUUID();
    const readToken = (name: string, missing: ConstructorParameters<typeof ExecutionProblem>[0]) => {
      const token = process.env[name];
      if (!token?.trim()) throw new ExecutionProblem(missing);
      return token;
    };
    const observer = () => readToken(config.observerTokenEnv,"Observer credential missing");
    const manager = () => readToken(config.fixtureTokenEnv,"Fixture credential missing");
    async function call(path: string, method: string, token: string, problem: "Observer credential rejected" | "Fixture management failed") {
      try {
        return await fetch(config.baseURL + path, {method, redirect:"error", signal:AbortSignal.timeout(5000),
          headers:{Authorization:"Bearer " + token, "X-Fixture-Owner":owner}});
      } catch {
        throw new ExecutionProblem(problem);
      }
    }
    let prepared = false;
    return {
      origin:config.baseURL,
      browserOptions: subject => ({storageState:resolve(dirname(projectPath),config.profiles[subject]!.storageState)}),
      token: (subject,kind) => kind === "observer" ? observer() :
        readToken(config.profiles[subject]!.apiTokenEnv,"API credential missing"),
      async prepare() {
        if (prepared) return;
        const me = await call("/me","GET",observer(),"Observer credential rejected");
        if (!me.ok || (await me.json().catch(() => null))?.user !== "observer")
          throw new ExecutionProblem("Observer credential rejected");
        const admin = await call("/me","GET",manager(),"Fixture management failed");
        if (!admin.ok || (await admin.json().catch(() => null))?.user !== "manager")
          throw new ExecutionProblem("Fixture management failed");
        prepared = true;
      },
      async create(key) {
        const response = await call("/fixtures/" + key,"POST",manager(),"Fixture management failed");
        if (response.status !== 201 || (await response.json()).id !== key)
          throw new ExecutionProblem("Fixture management failed");
      },
      async remove(key) {
        const response = await call("/fixtures/" + key,"DELETE",manager(),"Fixture management failed");
        return response.status === 200 || response.status === 404;
      },
      async close() {},
    };
  }, subject => Object.hasOwn(config.profiles,subject));
}
