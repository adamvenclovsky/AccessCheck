import { AsyncLocalStorage } from "node:async_hooks";
import { constants } from "node:fs";
import { open, readFile, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const credentials = new AsyncLocalStorage<{folder:string;values:NodeJS.Dict<string>}>();

async function readCredentialFile(folder:string) {
  const path = join(folder,"credentials.env");
  try { return await readFile(path,"utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw Error("Could not load "+path+". Check that it is readable and uses NAME=value entries.");
  }
}

export async function withProjectCredentials<T>(folder:string, action:()=>Promise<T>):Promise<T> {
  const contents = await readCredentialFile(folder);
  return credentials.run({folder:resolve(folder),values:parseEnv(contents ?? "")},action);
}

export function credentialValue(name:string) {
  const local = credentials.getStore()?.values;
  return process.env[name] ?? (local && Object.hasOwn(local,name) ? local[name] : undefined);
}

export function missingCredentials(refs:Record<"username_env"|"password_env",string>) {
  return [...new Set(Object.values(refs))].filter(name => !credentialValue(name)?.trim());
}

export async function reloadProjectCredentials(folder:string,names:readonly string[]) {
  const scope = credentials.getStore();
  if (!scope || scope.folder !== resolve(folder)) throw Error("Open this project before reloading its credentials.");
  const before = names.map(credentialValue);
  scope.values = parseEnv(await readCredentialFile(folder) ?? "");
  return new Set(names.filter((name,index) => credentialValue(name) !== before[index]));
}

export async function credentialFileStatus(folder:string,names:readonly string[]) {
  const contents = await readCredentialFile(folder);
  const defined = parseEnv(contents ?? "");
  return {exists:contents !== undefined,missingNames:names.filter(name => !Object.hasOwn(defined,name))};
}

export async function writeCredentialTemplate(folder:string,names:readonly string[],append:boolean) {
  const path = join(folder,"credentials.env");
  const lockPath = path+".lock";
  const lock = await open(lockPath,"wx",0o600);
  try {
    const file = await open(path,append ? constants.O_RDWR|constants.O_APPEND : "wx",0o600);
    try {
      const contents = append ? await file.readFile("utf8") : "";
      const existing = parseEnv(contents);
      const missing = [...new Set(names)].filter(name => !Object.hasOwn(existing,name));
      if (!missing.length) return;
      const nl = contents.includes("\r\n") ? "\r\n" : "\n";
      const comment = append ? ["# Additional credential variables."] :
        ["# Fill in the credentials for your test accounts, then save this file.",
          "# Empty values cannot be used to sign in.",
          "# Keep this file private. Do not commit it.",
          "# Quote values containing # or spaces with single or double quotes.",
          "# Use double quotes if a value contains a single quote, or vice versa."];
      await file.writeFile((contents && !contents.endsWith("\n") ? nl : "")+
        [...comment,...missing.map(name => name+"="),""].join(nl),"utf8");
    } finally { await file.close(); }
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}
