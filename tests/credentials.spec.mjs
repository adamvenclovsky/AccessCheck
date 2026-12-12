import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { credentialFileStatus, credentialValue, missingCredentials, reloadProjectCredentials,
  withProjectCredentials, writeCredentialTemplate } from "../dist/credentials.js";

test("adds only missing names and reloads file values without altering the environment",async () => {
  const project = await mkdtemp(join(tmpdir(),"accesscheck-credentials-"));
  const other = await mkdtemp(join(tmpdir(),"accesscheck-credentials-"));
  const path = join(project,"credentials.env");
  const names = ["AC_GUIDED_USERNAME","AC_GUIDED_PASSWORD"];
  const original = "# Keep this comment\r\nexport AC_GUIDED_USERNAME=fixture-user\r\nAC_UNRELATED=untouched";
  const previous = process.env.AC_GUIDED_USERNAME;
  try {
    await writeFile(path,original);
    await expect(writeCredentialTemplate(project,names,false)).rejects.toMatchObject({code:"EEXIST"});
    expect(await credentialFileStatus(project,names)).toEqual({exists:true,missingNames:["AC_GUIDED_PASSWORD"]});
    await writeCredentialTemplate(project,names,true);
    await writeCredentialTemplate(project,names,true);
    const extended = await readFile(path,"utf8");
    expect(extended.startsWith(original+"\r\n")).toBe(true);
    expect(extended.match(/^AC_GUIDED_PASSWORD=$/gm)).toHaveLength(1);
    expect(extended.match(/AC_GUIDED_USERNAME=/g)).toHaveLength(1);
    process.env.AC_GUIDED_USERNAME = "environment-override";
    await withProjectCredentials(project,async () => {
      expect(missingCredentials({username_env:names[0],password_env:names[1]})).toEqual([names[1]]);
      await writeFile(path,extended.replace("AC_GUIDED_PASSWORD=","AC_GUIDED_PASSWORD='local # value'"));
      expect(await reloadProjectCredentials(project,names)).toEqual(new Set([names[1]]));
      expect(credentialValue(names[0])).toBe("environment-override");
      expect(credentialValue(names[1])).toBe("local # value");
      await withProjectCredentials(other,async () => {
        expect(credentialValue(names[1])).toBeUndefined();
      });
      expect(credentialValue(names[1])).toBe("local # value");
    });
    expect(credentialValue(names[1])).toBeUndefined();
  } finally {
    if (previous === undefined) delete process.env.AC_GUIDED_USERNAME;
    else process.env.AC_GUIDED_USERNAME = previous;
    for (const folder of [project,other]) {
      if (/^accesscheck-credentials-[a-zA-Z0-9]+$/u.test(relative(resolve(tmpdir()),resolve(folder))))
        await rm(folder,{recursive:true,force:true});
    }
  }
});
