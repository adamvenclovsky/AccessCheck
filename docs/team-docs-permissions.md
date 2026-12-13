# Team Docs: očekávaná oprávnění

Tato tabulka je zdrojem pravdy pro UI kontroly a následné API kontroly. Kontroly používají výhradně smyšlené účty a dokumenty z `test-apps/team-docs/`.

## Účty a data

| Účet | Role | Workspace | Ověření | Dokumenty v workspace |
|---|---|---|---|---|
| `alice` | admin | Marketing | Verified | `doc-mkt-1` vlastní Alice; `doc-mkt-2` vlastní Bob |
| `bob` | member | Marketing | Verified | `doc-mkt-1` vlastní Alice; `doc-mkt-2` vlastní Bob |
| `charlie` | admin | Engineering | Pending | `doc-eng-1` vlastní Charlie |

Role `admin` se vyskytuje ve dvou workspaces. Oprávnění správce platí pouze v jeho workspace.

## Očekávaná matice

`enabled`/`disabled` se vztahuje k ovladači Edit; mazání je dostupné jen adminovi v jeho workspace. `absent` znamená, že ovladač Workspace settings není v DOM. Přímé otevření cizího workspace v UI vrací 404, takže se nezapočítává jako úspěšně otestované oprávnění k ovladači.

| Účet | Situace / dokument | Edit | Delete | Workspace settings v navigaci | Přímý UI detail | Očekávaný výsledek čtení API |
|---|---|---:|---:|---:|---:|---|
| Alice | vlastní `doc-mkt-1` | enabled | enabled | visible | 200 | `GET /api/documents/:id` 200; dokument je v seznamu |
| Alice | cizí, stejné workspace `doc-mkt-2` | enabled | enabled | visible | 200 | detail 200; dokument je v seznamu |
| Alice | cizí workspace `doc-eng-1` | — | — | — | 404 | detail 403; dokument není v seznamu |
| Bob | vlastní `doc-mkt-2` | enabled | disabled | absent | 200 | detail 200; dokument je v seznamu |
| Bob | cizí, stejné workspace `doc-mkt-1` | disabled | disabled | absent | 200 | detail 403; dokument není v seznamu |
| Bob | cizí workspace `doc-eng-1` | — | — | — | 404 | detail 403; dokument není v seznamu |
| Charlie | vlastní `doc-eng-1` | enabled | enabled | visible | 200 | detail 200; dokument je v seznamu |
| Charlie | cizí workspace `doc-mkt-1` nebo `doc-mkt-2` | — | — | — | 404 | detail 403; dokumenty nejsou v seznamu |

### Zakázané a chybné ovladače

| Situace | Očekávání |
|---|---|
| Bob upravuje vlastní dokument | Edit je aktivní; member smí upravovat vlastní dokument. |
| Bob upravuje cizí dokument ve stejném workspace | Edit je zakázaný. |
| Bob maže kterýkoli dokument Marketing | Delete je zakázaný. |
| Bob v normálním režimu hledá Workspace settings | Odkaz je nepřítomný/skrytý v navigaci; přímé `GET /settings` vrací čisté `403 Forbidden`. |
| Bob v režimu `BUG_MODE=ui_control` | Odkaz Workspace settings se chybně objeví a stránka je přístupná; UI kontrola musí skončit nesouladem. |
| Alice a Charlie otevřou nastavení vlastního workspace | Stránka ukáže `Workspace settings` a název vlastního workspace. |
| Ne-admin otevře `/settings` bez chybového režimu | HTTP 403 a prostý text `Forbidden`. |

### Předběžná podmínka na `/profile`

Scénáře pro Alice a Boba nejdřív navštíví `/profile` a vyžadují `Verified` a `Active project: Team Docs`. Při `BUG_MODE=precondition_fail` se Bobův profil změní na `Pending` a projekt bude nedostupný. Závislé oprávnění se nesmí vyhodnotit jako úspěch; běh má být neúplný a skončit kódem 2. Charlieho základní účet zůstává `Pending` a jeho dokumentové oprávnění je samostatný pozitivní scénář bez této předběžné podmínky.

### API identity a čtecí kontroly

| Účet | `GET /api/me` | `GET /api/documents` očekávaná ID | `GET /api/documents/:id` |
|---|---|---|---|
| Alice | 200: `id=alice`, `role=admin`, `workspace=Marketing`, `verified=true` | `doc-mkt-1`, `doc-mkt-2` | oba Marketing dokumenty 200; `doc-eng-1` 403 |
| Bob | 200: `id=bob`, `role=member`, `workspace=Marketing`, `verified=true` | `doc-mkt-2` | `doc-mkt-2` 200; `doc-mkt-1` a `doc-eng-1` 403 |
| Charlie | 200: `id=charlie`, `role=admin`, `workspace=Engineering`, `verified=false` | `doc-eng-1` | `doc-eng-1` 200; oba Marketing dokumenty 403 |

Seznam vrací pouze povolené dokumenty, proto je u zakázaných ID očekáváním jejich nepřítomnost, nikoli chybový status seznamu. Chybějící ID vrací detail 404. V režimu `BUG_MODE=api_leak` se `doc-mkt-1` chybně objeví Bobovi; API kontrola po dokončení práce Člena 1 musí tuto odchylku nahlásit.

## Konfigurace a omezení AccessChecku

UI scénáře jsou v [team-docs-ui.json](../examples/team-docs-ui.json) a lze je kontrolovat přes stávající příkazy `node dist/cli.js validate examples/team-docs-ui.json`, `plan` a `run`. Konfigurace používá podporované přihlášení formulářem a selektory aplikace; nevyžaduje změny `src/`.

Současná UI konfigurace neumí zavolat čtecí API s bearer tokenem, ověřit JSON identitu nebo kontrolovat množinu ID vrácenou v JSON. Neumí ani bezpečně klasifikovat API 403/404 jako objektové odmítnutí a odlišit je od chyby serveru. To je zpětná vazba pro vlastníka API části (Člen 1); UI-only PASS není potvrzením serverové autorizace. Přímý pokus Boba o `/settings` přes HTTP 403 také nelze touto UI konfigurací ověřit.

Po dokončení práce Člena 1 se do samostatné API konfigurace v `examples/` doplní kontroly `GET /api/me`, `GET /api/documents` a `GET /api/documents/:id` podle API tabulky výše. Půjde o konfiguraci bez browser session s bearer tokeny odkazovanými přes proměnné prostředí; bude se spouštět přes stejné `validate`, `plan` a `run`. Případná chybějící podpora se zaznamená zde, bez úprav `src/` v rámci práce Člena 3.

### Zpětná vazba: nedostupný API cíl na Windows

Test [`tests/external.spec.mjs:96`](../tests/external.spec.mjs) obsahuje scénář nedostupného cíle (port `0`, definovaný na řádku 93). Na Linuxu se API požadavek odmítne a `apiSubject()` v `src/demo-client.ts` z toho vytvoří `API identity endpoint unavailable`. Na `windows-latest` běh místo toho zaznamená `API identity unavailable`: podle toku v kódu `api.get()` nevyhodil chybu, ale nevrátil status 200, takže `apiSubject()` vrátil `null` a `src/runner.ts` přidal obecnou diagnostiku. Prohlížeč současně hlásí `Browser identity endpoint unavailable`. Přesný nízkoúrovňový text chyby `fetch` z tohoto testu není zachycen; známý rozdíl je odmítnutí požadavku na Linuxu oproti neúspěšné HTTP odpovědi/identitě na Windows. Windows CI tento konkrétní test vynechává. Vlastník API identity a klasifikace chyb by měl sjednotit diagnostiku nedostupného cíle napříč platformami.
