# Team Docs: onboarding a spuštění kontrol

Postup začíná čistým checkoutem. Příkazy spouštějte z kořene repozitáře. Aplikace i účty používají pouze fiktivní data.

## 1. Připravte prostředí

Nainstalujte Node.js `22.21.x` a Git. Pak naklonujte repozitář a přejděte do něj:

```sh
git clone <URL-repozitare>
cd AccessCheck
```

Následující příkazy jsou pro Bash na Linuxu/macOS:

```sh
npm ci
npx playwright install chromium
```

V PowerShellu na Windows použijte:

```powershell
npm.cmd ci
npx.cmd playwright install chromium
```

## 2. Sestavte AccessCheck a spusťte kontroly přípravy

Sestavte TypeScript CLI a ověřte typy:

```sh
npm run build
npm run typecheck
```

Ve Windows PowerShellu použijte `npm.cmd run build` a `npm.cmd run typecheck`.

Ověřte konfiguraci Team Docs a zobrazte plán kontrol:

```sh
node dist/cli.js validate examples/team-docs-ui.json
node dist/cli.js plan examples/team-docs-ui.json
```

Tyto dva příkazy nevyžadují spuštěnou aplikaci ani přihlašovací údaje.

## 3. Spusťte Team Docs ručně

V samostatném terminálu spusťte server:

```sh
node test-apps/team-docs/server.mjs
```

Otevřete <http://127.0.0.1:4176>. Přihlašovací účty jsou:

| Uživatelské jméno | Heslo | Role | Workspace |
|---|---|---|---|
| `alice` | `alice-pass` | admin | Marketing |
| `bob` | `bob-pass` | member | Marketing |
| `charlie` | `charlie-pass` | admin | Engineering |

Server běží pouze na loopback rozhraní. Zastavíte ho pomocí `Ctrl+C`.

## 4. Spusťte AccessCheck nad Team Docs

V dalším terminálu nastavte fiktivní přihlašovací údaje pro konfiguraci. V Bash:

```sh
export TEAM_DOCS_ALICE_USER=alice TEAM_DOCS_ALICE_PASSWORD=alice-pass
export TEAM_DOCS_BOB_USER=bob TEAM_DOCS_BOB_PASSWORD=bob-pass
export TEAM_DOCS_CHARLIE_USER=charlie TEAM_DOCS_CHARLIE_PASSWORD=charlie-pass
```

V PowerShellu:

```powershell
$env:TEAM_DOCS_ALICE_USER = 'alice'
$env:TEAM_DOCS_ALICE_PASSWORD = 'alice-pass'
$env:TEAM_DOCS_BOB_USER = 'bob'
$env:TEAM_DOCS_BOB_PASSWORD = 'bob-pass'
$env:TEAM_DOCS_CHARLIE_USER = 'charlie'
$env:TEAM_DOCS_CHARLIE_PASSWORD = 'charlie-pass'
```

Spusťte kontrolní běh. Zvolte nové názvy výstupů, aby se nepřepsaly předchozí reporty:

```sh
node dist/cli.js run examples/team-docs-ui.json results/team-docs.json --html results/team-docs.html
```

Soubory `results/team-docs.json` a `results/team-docs.html` AccessCheck vytvoří při běhu. Výsledky jsou lokální reporty nad fiktivním demo prostředím. UI kontroly samy o sobě nepotvrzují autorizaci API.

## 5. Spusťte automatické testy

Pro všechny automatické testy nainstalujte Chromium (na Linuxu případně také systémové závislosti) a spusťte:

```sh
npx playwright install chromium
npm test
```

Ve Windows PowerShellu použijte `npx.cmd playwright install chromium` a `npm.cmd test`. Testovací sada sestaví projekt a spustí Playwright testy včetně integračního testu Team Docs. Samotný integrační test lze spustit příkazem:

```sh
npx playwright test tests/team-docs.integration.test.mjs
```

Test automaticky spouští a zastavuje samostatné instance Team Docs, používá volné porty a před každým scénářem obnovuje fiktivní data. Pro známou regresi spouští režim `ui_control`; ověřuje také neúplný běh při nesplněné předběžné podmínce.

## Poznámky z praktického ověření onboardingu

