import { bindDemo } from "./demo-client.js";
import { startDemo } from "./demo.js";

export const demoAdapter = bindDemo(async () => {
  const demo = await startDemo();
  return {
    origin: demo.origin,
    browserOptions: subject => ({extraHTTPHeaders:{
      Authorization:"Bearer " + (demo.credential(subject,"browser") ?? "invalid"),
    }}),
    token: (subject, kind) => demo.credential(subject,kind) ?? "invalid",
    create: async key => { demo.fixture(key); },
    remove: async key => demo.remove(key),
    close: demo.close,
  };
}, subject => subject === "editor" || subject === "readonly");
