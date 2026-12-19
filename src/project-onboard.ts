import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { apiName, apiTemplate, parseApiYaml } from "./api/yaml.js";
import { credentialFileStatus, credentialValue, writeCredentialTemplate, withProjectCredentials } from "./credentials.js";
import { intentName, intentTemplate, readIntent } from "./intent.js";
import { privateDirectory } from "./onboard.js";
import { Back, Cancelled, Prompts } from "./onboard-input.js";
import { saveText } from "./reporting.js";
import { componentFiles, createManifest, fileExists, folderComponents, manifestName, type Component } from "./unified-project.js";

type Actions = {
  setupUI: (folder: string) => Promise<number>;
  command: (args: string[]) => Promise<number>;
  trial: (folder: string, ids: string[]) => Promise<number>;
};

async function createTemplate(folder: string, component: Component) {
  const path = join(folder, componentFiles[component]);
  if (!(await fileExists(path))) await saveText(path, component === "ui" ? intentTemplate : apiTemplate, true);
}

export async function prepareProjectCredentials(folder: string, components: readonly Component[],
  show: (message: string) => void) {
  const names = new Set<string>();
  let blocked = false;
  for (const component of components) {
    try {
      if (component === "ui") {
        const intent = await readIntent(join(folder, intentName));
        for (const account of Object.values(intent.accounts))
          if ((account.sign_in ?? intent.application.sign_in) === "form" && account.credentials)
            for (const name of Object.values(account.credentials)) names.add(name);
      } else {
        const project = parseApiYaml(await readFile(join(folder, apiName), "utf8"));
        for (const account of Object.values(project.accounts)) names.add(account.tokenEnv);
      }
    } catch (error) {
      show(`${component.toUpperCase()} credentials: ${error instanceof Error ? error.message : "configuration unavailable"}`);
      blocked = true;
    }
  }
  if (names.size) {
    const required = [...names];
    const state = await credentialFileStatus(folder, required);
    if (state.missingNames.length) await writeCredentialTemplate(folder, state.missingNames, state.exists);
    show(`Edit ${join(folder, "credentials.env")} and reload. Process environment values take precedence.`);
    await withProjectCredentials(folder, async () => {
      for (const name of required) show(`${name} ${credentialValue(name)?.trim() ? "available" : "missing"}`);
    });
  } else if (!blocked) show("No credential variables are configured for this project.");
  return blocked ? 2 : 0;
}

export async function onboardProject(prompts: Prompts, selectedFolder: string | undefined, actions: Actions) {
  try {
    const folder = await privateDirectory(selectedFolder ?? await prompts.ask("directory", "Private project folder outside this checkout"));
    const manifest = join(folder, manifestName);
    const hasManifest = await fileExists(manifest);
    const existingUI = await fileExists(join(folder, intentName));
    let components: Component[];
    if (hasManifest || existingUI) components = await folderComponents(folder);
    else {
      const choice = await prompts.choose("project.create", "Which checks should this project use?", ["ui","api","both","finish"], "finish", false, {
        ui: "UI checks", api: "API checks", both: "UI and API checks", finish: "Save and exit",
      });
      if (choice === "finish") return 0;
      components = choice === "both" ? ["ui","api"] : [choice];
      for (const component of components) await createTemplate(folder, component);
      await createManifest(folder, components);
    }
    for (;;) {
      prompts.show("Project " + folder + "\nEnabled files " + components.map(c => componentFiles[c]).join(", "));
      const action = await prompts.choose("project.action", "Edit the YAML files in your editor and save before reloading.", [
        "validate", ...(components.includes("ui") ? ["map-ui"] : []),
        ...(components.includes("api") ? ["trial","mutation-template","create-delete-template"] : ["add-api"]),
        "credentials", "doctor", "run", "finish",
      ], "finish", false, {
        validate: "Reload and validate configurations offline",
        "map-ui": "Open UI mapping setup",
        "add-api": "Add API checks",
        trial: "Trial run selected API scenario IDs",
        "mutation-template": "Save a commented API mutation template",
        "create-delete-template": "Save commented API CREATE and DELETE templates",
        credentials: "Prepare or reload credentials.env",
        doctor: "Verify live readiness",
        run: "Run enabled checks",
        finish: "Save and exit",
      });
      if (action === "finish") return 0;
      try {
        if (action === "add-api") {
          await createTemplate(folder, "api");
          await createManifest(folder, ["ui","api"], await fileExists(manifest));
          components = ["ui","api"];
          prompts.show("Edit api-checks.yaml, then reload and validate it.");
        } else if (action === "credentials") await prepareProjectCredentials(folder, components, message => prompts.show(message));
        else if (action === "map-ui") await actions.setupUI(folder);
        else if (action === "mutation-template" || action === "create-delete-template") {
          const mutation = action === "mutation-template";
          const path = join(folder,mutation ? "api-mutation-template.yaml" : "api-create-delete-template.yaml");
          if (!(await fileExists(path))) {
            const name = mutation ? "team-docs-mutation" : "team-docs-create-delete";
            const template = await readFile(new URL(`../examples/${name}/api-checks.yaml`,import.meta.url),"utf8");
            await saveText(path,template,true);
          }
          prompts.show("Review "+path+" and copy the settings and scenarios you need into api-checks.yaml. Mutation scenarios change test data.");
        }
        else if (action === "trial") {
          const api = parseApiYaml(await readFile(join(folder, apiName), "utf8"));
          prompts.show("API scenarios " + api.scenarios.map(s => s.id).join(", "));
          const selection = await prompts.ask("project.scenarios", "Enter API scenario IDs separated by spaces or commas",
            undefined, value => /[^\s,]/u.test(value));
          await actions.trial(folder, selection.split(/[\s,]+/u).filter(Boolean));
        } else {
          const status = await actions.command([action, folder]);
          if (action === "run") return status;
        }
      } catch (error) {
        if (error instanceof Back || error instanceof Cancelled || prompts.signal.aborted) throw error;
        prompts.show(error instanceof Error ? error.message : "The project operation failed.");
      }
    }
  } catch (error) {
    if (!(error instanceof Cancelled || error instanceof Back || prompts.signal.aborted)) throw error;
    prompts.show("Onboarding stopped. Saved project files are preserved.");
    return 2;
  }
}
