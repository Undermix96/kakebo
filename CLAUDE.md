# kakebo — note per chi sviluppa (anche agenti)

## Sources of truth

| Source | Contents | When to read | When to update |
| --- | --- | --- | --- |
| Heph project `kakebo` | Roadmap (phases, tasks), next step, diary, open questions, status | At session start (injected by the heph plugin) | After meaningful work; tasks when done |
| `private/HANDOFF.md` (not versioned) | Spec: requirements, decisions with real data (§2), engine (§7), data model (§8), phase definitions and criteria (§13), implementation rules (§17). Wins over other docs | Before changing a component | When the spec changes |
| `DECISIONS.md` | Durable technical decisions (D1…), without real data | Before reopening a choice | One entry per new decision |
| `private/design/project/*.dc.html` | UI design (chosen direction: "Il quaderno") | Before UI work | Never by hand |
| `private/PIANO-APP.md` | Readable plan (Italian) | For an overview | When the plan changes |

- Design tokens already copied to `apps/web/src/theme.css`: keep them there, no hex values scattered in components. Tailwind 4 emits only the theme variables used by utilities: for colours chosen at runtime (account palette) use the `--k-*` variables of `:root`.
- `private/archive/` holds superseded copies (e.g. the handoff before the move to Heph): read only.

## Regole non negoziabili

- Il repo è **pubblico**: mai committare dati reali (nomi, importi, l'Excel), `.env`, token. Le fixture nel repo usano dati inventati; quelle reali stanno in `private/`.
- Soldi **sempre in centesimi interi** (`Cents`), mai float. Date come stringhe ISO `YYYY-MM-DD` (fuso Europe/Rome), mai `Date` locale per i giorni.
- Nessun login nell'app e nessuna verifica nell'API (D40): da internet protegge Cloudflare Access sul dominio, dalla LAN si entra direttamente sulla porta pubblicata. L'header email di Access è solo un'etichetta per `updated_by`, mai un controllo.
- UI in italiano; codice, identificatori e commit in inglese.
- Non inventare importi mancanti: una voce senza importo va segnalata.
- GitHub **solo via SSH** (`git@github.com:Undermix96/kakebo.git`), mai remote HTTPS; `gh` solo per le API (workflow, release).
- Non aggirare l'hook `.githooks/pre-commit` (niente `--no-verify`): blocca file privati e segreti (gitleaks).

## Comandi

- `pnpm install` · `pnpm typecheck` · `pnpm test` · `pnpm build`
- Sviluppo: `pnpm dev` (DB in `apps/api/data/`, ignorato da git)
- Nuova migrazione dopo aver cambiato `packages/db/src/schema.ts`: `pnpm --filter @kakebo/db generate` (committare la cartella `migrations/`).
- Catalogo reale (privato): `private/fixtures/catalog-2026-11.json`, da caricare dall'app (Impostazioni → Carica il catalogo da un file). Esempio inventato: `packages/db/fixtures/catalog.example.json`.
- Storico dal vecchio Excel (privato): `pnpm --filter @kakebo/import-xlsx start` legge `private/kakebo.xlsx` e scrive `private/history.json` + `private/history-report.md`; il file si carica dall'app (Impostazioni → Storico). Vedi `tools/import-xlsx/README.md`.
- Release: workflow manuale `.github/workflows/release.yml` (tag `AAAA.MM.GG-b<N>`): `gh workflow run release.yml --ref main`.
- Deploy: stack Portainer con `docker/compose.yaml`, variabili nello stack (vedi `docker/.env.example`). Web su `kakebo.undermix.it`, API nativa (fase 6) su `kakebo-api.undermix.it`.
