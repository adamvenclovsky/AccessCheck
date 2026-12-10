import { link, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
export async function save(path: string, report: unknown, createOnly = false) {
  await saveText(path, JSON.stringify(report, null, 2) + "\n", createOnly);
}
export async function saveText(path: string, content: string, createOnly = false) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + "." + randomUUID() + ".tmp";
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(content);
    } finally {
      await file.close();
    }
    if (createOnly) await link(tmp, path);
    else await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}
