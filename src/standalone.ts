import { startDemo } from "./demo.js";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const port = Number(process.argv[2] ?? "4173");
const directory = resolve(process.argv[3] ?? "secrets");
const demo = await startDemo(port);
try {
  await mkdir(directory,{recursive:true,mode:0o700});
  const env = [];
  for (const subject of ["readonly","editor"]) {
    const cookie = {name:"accesscheck_session",value:demo.browserCookie(subject),domain:"127.0.0.1",
      path:"/",expires:-1,httpOnly:true,secure:false,sameSite:"Strict"};
    await writeFile(resolve(directory,subject + ".json"),JSON.stringify({cookies:[cookie],origins:[]}),{mode:0o600});
    env.push("AC_" + subject.toUpperCase() + "=" + demo.credential(subject,"api"));
  }
  env.push("AC_OBSERVER=" + demo.credential("observer","observer"),"AC_MANAGER=" + demo.managerToken);
  await writeFile(resolve(directory,"demo.env"),env.join("\n") + "\n",{mode:0o600});
  console.log("Standalone synthetic demo ready at " + demo.origin);
  process.send?.({event:"ready",origin:demo.origin});
  const stop = async () => { await demo.close(); process.disconnect?.(); };
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
  process.once("message",message => { if (message === "stop") void stop(); });
} catch {
  await demo.close();
  throw Error("Could not provision standalone demo authentication files");
}
