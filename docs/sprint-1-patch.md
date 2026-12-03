# Applying the Sprint 1 live-fault patch

This overlay was prepared against the uploaded `AccessCheck.zip`. It contains seven changed/new project files plus this note; it is not a complete repository.

Extract the archive into your existing repository root (the directory containing `package.json`), allowing replacement of the included files. If you have edited those files since uploading the source, compare/merge the changes first. Existing dependencies, Git history and unrelated files are not included or removed.

Files included:
- `package.json`
- `scripts/demo.mjs` (new)
- `src/demo.ts`
- `src/runner.ts`
- `tests/lifecycle.spec.mjs`
- `README.md`
- `docs/sprint-1.md`
- `docs/sprint-1-patch.md` (this note)

No dependency or lockfile changes are required. On Windows, run from the repository root:

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run demo
$LASTEXITCODE
npm.cmd run demo:unauthorized-update
$LASTEXITCODE
npm.cmd run demo:denied-but-mutated
$LASTEXITCODE
```

Expected demo exit codes in order: **0, 1, 1**. The fault demos return 1 because the tool detected the intended defects. Run them separately, not in an `&&` chain. The default browser installation from your existing setup should continue to work; no executable override is needed on your machine.

Verified here: Node.js 22.21.0 on Linux, Playwright 1.65.2 with a separately installed Chromium 158.0.8127.0. Build, typecheck, all 28 tests (no skips), all three full demo commands and the editor-only command passed their expected assertions. New live tests verify actual server writes, readonly UI/identity behavior, unaffected editor behavior, cleanup and exit codes. The bundled browser download was unavailable in this environment, so this is not verification against Playwright's bundled Chromium or Windows.

On Windows, the two existing POSIX-only signal tests are expected to remain skipped; a fully passing updated run would therefore normally show 26 passed and 2 skipped. Do not treat other failures as expected. Manual Windows console Ctrl+C remains unverified.

Fault selection exists only in the demo launcher and server. The evaluator, rules, adapter and CLI were not modified. The runner change only permits an explicit alternate Chromium executable for constrained environments. Both faulty modes use the same permission rules as the correct mode.
