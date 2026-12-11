# kakebo

Programmazione mensile delle finanze di casa, ispirata al *kakebo* giapponese (家計簿, il libro dei conti domestico).

Ogni mese, intorno al 10, si inseriscono i saldi dei conti correnti; l'app proietta entrate e uscite fino al 10 del mese successivo e suggerisce **quali bonifici fare tra i conti, e entro quando**, perché nessun conto vada in rosso. Quello che avanza va sul conto di tutti i giorni.

Web app ora, app native iOS/Android più avanti. Self-hosted (Docker) dietro Cloudflare Tunnel + Cloudflare Access: **l'app non ha un login proprio**.

> Il repository è pubblico: non contiene dati reali né segreti. I dati veri vivono solo nel database del container e in `private/` (ignorata da git).

## Struttura

```
packages/core/   motore di calcolo, tipi e schemi Zod condivisi (TypeScript puro, Vitest)
packages/db/     SQLite + Drizzle: schema, migrazioni, catalogo, backup notturno
apps/api/        Hono su Node: API REST, verifica del JWT di Cloudflare Access, serve il web
apps/web/        React + Vite + TanStack Query + Tailwind (design "Il quaderno")
tools/import-xlsx/  import dello storico dal vecchio Excel (legge e scrive solo in private/)
docker/          Dockerfile, compose.yaml, .env.example
.githooks/       hook di pre-commit (file privati e segreti)
.github/         CI, release manuale dell'immagine, Dependabot
```

## Il motore di calcolo

`packages/core` è codice puro, senza I/O, usato da API, web e (poi) app native.

- **Ciclo**: va fino al 10 del mese successivo incluso. Le spese contano per data, le entrate per ciclo: lo stipendio del mese dopo non si conta mai.
- **Saldi con data**: ciò che è datato prima del saldo si considera già compreso (si può smentire); il resto entra nella proiezione.
- **Bonifici suggeriti**: copertura cronologica, con il minor numero di bonifici, senza mai lasciare la fonte scoperta per le sue spese future; ogni bonifico ha "dal" (primo giorno possibile) ed "entro" (il giorno prima della spesa). Margini per conto e arrotondamento configurabili.
- **Avvisi**: se il totale dei conti va sotto zero l'app lo dice, invece di proporre bonifici impossibili. Le voci senza importo vengono segnalate, mai inventate.
- Importi sempre in centesimi interi, date come stringhe `AAAA-MM-GG`.

I test (Vitest + fast-check) controllano un ciclo d'esempio con dati inventati e gli invarianti su cicli casuali; il caso reale gira solo in locale, da `private/fixtures/`.

## Dati e catalogo

Il database è SQLite (WAL) con Drizzle ORM (`better-sqlite3`), in `DATA_DIR/kakebo.db`; le migrazioni (`packages/db/migrations`, generate con `pnpm --filter @kakebo/db generate`) partono all'avvio. Ogni modifica registra chi l'ha fatta (identità di Access).

API (tutte sotto `/api`, JSON, 422 con un messaggio in italiano se i dati non vanno):

| Metodo | Percorso | |
| --- | --- | --- |
| GET | `/catalog` | conti, voci del catalogo, impostazioni |
| POST / PATCH | `/accounts`, `/accounts/:id` | conti (colore, segno, ruolo, margine, chi riceve gli avanzi, chiuso) |
| POST / PATCH | `/items`, `/items/:id` | voci ricorrenti (frequenza, importo fisso o "proponi l'ultimo", sospendi, archivia) |
| PATCH | `/settings` | fine ciclo, arrotondamento dei bonifici, anticipo |
| POST | `/import/catalog` | primo caricamento da un file JSON (solo a quaderno vuoto) |

Il formato del file del catalogo è in `packages/db/fixtures/catalog.example.json` (dati inventati). Si carica dall'app: *Impostazioni* → *Carica il catalogo da un file*, oppure dalla pagina iniziale vuota; prima di scrivere l'app mostra un riepilogo (conti, voci, voci senza importo o senza giorno).

## La programmazione

Il rito del mese è in `/programmazione`, in quattro passi: **saldi** (con la data di ciascuno) → **già successo?** (le voci datate prima del saldo, più i movimenti aggiunti a mano) → **voci del ciclo** (importi proposti, sporadiche, "non questo mese") → **risultato** (bonifici da timbrare 済, proiezione giorno per giorno con e senza bonifici, registro, resto). Ogni passo salva una bozza sul server, così si può riprendere da un altro dispositivo. Alla conferma gli importi usati per le voci "proponi l'ultimo" diventano la proposta del mese dopo.

La proiezione non è salvata: si ricalcola sempre col motore dai saldi, dalle voci e dai bonifici del ciclo. *Oggi* mostra il ciclo in corso (bonifici da timbrare, prossimi 14 giorni, conti, promemoria di *In sospeso*); *Storico* i cicli confermati, in sola lettura.

- **Aggiornamento a metà mese**: *Aggiorna la programmazione* riapre il ciclo e riparte dai saldi di oggi (al passo 2 si segnano bonifici e addebiti già avvenuti); *Ricalcola i bonifici* riapre solo il risultato. Finché il ciclo riaperto non è confermato, *Oggi* mostra solo l'avviso. Un bonifico timbrato che è già in un saldo più recente non viene contato due volte.
- **Rimandare**: una spesa si può spostare al mese dopo o in *In sospeso*, anche a ciclo confermato (le buste no).
- **Dal mese scorso** (passo 3): le spese con bonifico non timbrate vanno decise (fatta, nel nuovo mese, in sospeso, ignora); un addebito saltato si può riportare.
- **In sospeso** (ex *Debiti*): debiti, spese sporadiche da programmare e voci rimandate, richiamabili al passo 3 anche in parte. Lo stato (aperta, programmata, saldata) si ricava dai cicli: con bonifico fa fede il timbro; un addebito diretto è saldato se segnato durante un aggiornamento, altrimenti a fine ciclo. Al passo 3 sono divise tra *da programmare* e *debiti*; una spesa da programmare può riempire la voce del calendario ancora senza importo (es. una tassa annuale) invece di aggiungere una seconda riga.

Limiti noti: ricaricando la pagina al passo 1 di un aggiornamento si riparte dal passo 3 con i saldi vecchi (*Indietro* per tornare ai saldi).

| Metodo | Percorso | |
| --- | --- | --- |
| GET | `/cycles`, `/cycles/:mese` | cicli (il più recente prima) con saldi, voci e bonifici |
| PUT | `/cycles/:mese` | salva la bozza dei passi (saldi e voci) |
| POST | `/cycles/:mese/confirm` | conferma con i bonifici; i timbri già dati restano |
| POST | `/cycles/:mese/reopen` | riapre un ciclo confermato (i bonifici da fare restano fino alla nuova conferma, che li sostituisce) |
| DELETE | `/cycles/:mese` | scarta una bozza |
| PATCH | `/cycles/:mese/entries/:id` | timbra un'uscita pagata con bonifico (`paidOn`) o toglie il timbro |
| POST | `/cycles/:mese/entries/:id/postpone` | rimanda una spesa (`to`: `next` mese dopo, `debts` in sospeso) |
| POST | `/cycles/:mese/entries/:id/ignore` | ignora, o non più, una spesa non timbrata (`ignored`) |
| PATCH | `/transfers/:id` | timbra un bonifico (`doneOn`), toglie il timbro o lo segna già nel saldo (`inBalance`) |
| GET / POST / PATCH / DELETE | `/debts`, `/debts/:id` | righe di *In sospeso* (`kind`, `accountId`, `fromMonth`, `byTransfer`) |
| GET / POST / PATCH / DELETE | `/calendar-events`, `/calendar-events/:id` | date del calendario |
| POST | `/import/history` | storico dal vecchio Excel (tutto o niente, mesi non ancora presenti) |

Lo storico si prepara con `pnpm --filter @kakebo/import-xlsx start` (vedi `tools/import-xlsx/README.md`) e si carica da *Impostazioni* → *Storico*, dopo aver letto il report di riconciliazione.

## Sviluppo

Requisiti: Node 26 e pnpm 12.

```bash
pnpm install
```

```bash
DEV_FAKE_IDENTITY=dev@example.com pnpm dev
```

`pnpm install` attiva anche l'hook di pre-commit (`.githooks/pre-commit`): blocca il commit se in stage ci sono file privati (`private/`, `HANDOFF.md`, Excel, `.env`) o se [gitleaks](https://github.com/gitleaks/gitleaks) trova segreti. Serve gitleaks installato (`winget install Gitleaks.Gitleaks` o `brew install gitleaks`).

Il web gira su http://localhost:5173 e fa da proxy per `/api` verso l'API su `:8080`. `DEV_FAKE_IDENTITY` sostituisce Cloudflare Access **solo in sviluppo**: con `NODE_ENV=production` il server si rifiuta di partire.

```bash
pnpm typecheck && pnpm test && pnpm build
```

## Sicurezza

- Ogni richiesta (tranne `/healthz`) deve portare un JWT di Cloudflare Access valido (`Cf-Access-Jwt-Assertion` o cookie `CF_Authorization`): firma con le chiavi del team, `iss`, `aud` (web o app native), scadenza. Altrimenti **403**.
- Browser (`kakebo.undermix.it`): applicazione Access con policy sulle email. App native (`kakebo-api.undermix.it`, più avanti): applicazione Access con *Service Auth* (un service token per dispositivo).
- Container: utente non root, filesystem in sola lettura, unico volume scrivibile `/data`, una sola porta esposta in LAN verso `cloudflared`.
- Header di sicurezza e CSP restrittiva. Scansione dei segreti (gitleaks) prima di ogni commit e in CI; dipendenze aggiornate con Dependabot.

## Deploy

L'immagine viene pubblicata su GHCR dal workflow **Build image and release** (avvio manuale da *Actions*). Ogni build ha un tag `AAAA.MM.GG-b<N>` (es. `2026.11.10-b1`) più `latest`, e crea una release GitHub con i commit dalla build precedente.

```bash
cd docker
cp .env.example .env
docker compose up -d
```

Con **Portainer** non serve il file `.env`: le stesse variabili (vedi `docker/.env.example`) vanno nella sezione *Environment variables* dello stack.

L'app è pubblicata su `kakebo.undermix.it`. `cloudflared` gira altrove nella LAN: nel tunnel l'hostname punta a `http://<IP-LAN-dell-host-Docker>:8080` (porta e interfaccia configurabili con `KAKEBO_PORT` e `KAKEBO_BIND`). Anche dalla LAN ogni richiesta, tranne `/healthz`, richiede il JWT di Access.

### Backup

I dati stanno in un database SQLite nel volume `kakebo-data` (`/data` nel container). Ogni notte l'app ne scrive una copia coerente (`VACUUM INTO`) in `/data/backup/kakebo-AAAA-MM-GG.db` e tiene le ultime 7; fa la stessa copia anche prima di ogni migrazione. È quella cartella che va salvata con il proprio strumento di backup dei volumi (es. Backrest/restic): il file vivo, in modalità WAL, non va copiato a caldo. Per ripristinare: fermare il container, rimettere la copia come `/data/kakebo.db` (eliminando eventuali `-wal`/`-shm`) e riavviare.

## Documentazione

- `DECISIONS.md`: decisioni tecniche durevoli (D1…).
- `tools/import-xlsx/README.md`: import dello storico dal vecchio Excel.
- Lo stato del lavoro (fasi, prossimo passo, diario) è tracciato fuori dal repo, in Heph; la specifica completa è privata.

## Licenza

[MIT](LICENSE)
