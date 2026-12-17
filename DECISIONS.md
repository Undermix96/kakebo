# Decisions

Durable architectural and technical decisions for kakebo, newest at the bottom. Each entry gives the "why".

Where the rest lives:
- Work state (phases, next step, diary, open questions): the Heph project `kakebo`.
- Full specification: the private handoff document (not in this public repo). Some decisions there contain real personal data and are summarized here without it. "Source" lines cite its sections (H §n).
- Setup and commands: `README.md`.

Entries D1–D32 were imported on 2026-12-11 from the private handoff (§2, §13, §16) at commit `61bfcac`. Dates are the dates recorded there. Entries without a recorded date come from the requirements document of 2026-11-09. "Alternatives rejected" says "not recorded" when the source did not name any.

## D1 — Self-hosted with Docker behind Cloudflare Tunnel (2026-11-09)
Decision: The app runs self-hosted in Docker in the owner's homelab. It is exposed through the existing Cloudflare Tunnel, which only needs the new hostnames.
Why: The owner already runs a homelab and a configured Cloudflare Tunnel.
Alternatives rejected: Supabase: excluded (no reason recorded).
Source: H §2.

## D2 — Web authentication by Cloudflare Access, no login in the app (2026-11-09)
Decision: The web app has no login of its own. Cloudflare Access protects it with a policy on the two users' email addresses (one-time code by email).
Why: not recorded beyond the requirement "no login in the app".
Alternatives rejected: not recorded.
Source: H §1, §2.

## D3 — Native apps authenticate with Access Service Auth (2026-11-09)
Decision: Native apps use Cloudflare Access Service Auth, with one revocable service token per device.
Why: The owner's choice; a token per device can be revoked.
Alternatives rejected: An API key managed in-house: rejected by the owner.
Source: H §2, §9.
Superseded by D44 (no native apps).

## D4 — The API always verifies the Access JWT (2026-11-09)
Decision: The API verifies the Access JWT (`Cf-Access-Jwt-Assertion`) on every request except `/healthz`, and answers 403 without a valid one.
Why: Defense in depth against tunnel or Access misconfiguration.
Alternatives rejected: not recorded.
Source: H §2, §9.
Superseded by D40.

## D5 — Stack: TypeScript monorepo (2026-11-09)
Decision: TypeScript everywhere ("option A") in a pnpm workspaces monorepo. API on Hono and Node (current active LTS). SQLite in WAL mode with Drizzle ORM (better-sqlite3). Web on React + Vite + TanStack Query + Tailwind, with the UI from a Claude Design project. Mobile later with Expo / React Native, reusing `packages/core` and the typed Hono client.
Why: Two users: SQLite is enough. Mobile reuses `packages/core` and the typed Hono client.
Alternatives rejected: not recorded.
The mobile part is superseded by D44 (no native apps); the rest stands.
Source: H §2.

## D6 — Public repository with no real data, MIT licence (2026-11-10)
Decision: The GitHub repository is public. It contains no real data and no secrets; real data lives only in the container database and the gitignored `private/` folder. Licence MIT under the handle `Undermix96`, with no real names.
Why: not recorded.
Alternatives rejected: not recorded.
Source: H §2, §14.

## D7 — Money as integer cents (2026-11-09)
Decision: Every amount is an integer number of cents, never a float.
Why: The old spreadsheet showed floating-point rounding errors.
Alternatives rejected: Floats: rounding errors.
Source: H §2.

## D8 — UI in Italian, code in English (2026-11-09)
Decision: The UI is in Italian. Code, identifiers and commit messages are in English.
Why: not recorded.
Alternatives rejected: not recorded.
Source: H §2.

## D9 — Runtime and tool versions, single-file API bundle (2026-11-10)
Decision: Node 26 (active LTS in November 2026), pnpm 12, TypeScript 7, Vitest 5, Vite 8, React 19, Hono 4. The API is bundled with esbuild into one file, so the image carries no `node_modules` for it.
Why: Current LTS versions and a small image.
Alternatives rejected: not recorded.
Source: H §2.

## D10 — Hostnames (2026-11-10)
Decision: Web on `kakebo.undermix.it`. Native-app API (phase 6) on `kakebo-api.undermix.it`. Both point to the same container.
Why: Cloudflare's Universal SSL certificate covers only `*.undermix.it`, so a second-level subdomain would not get a certificate.
Alternatives rejected: `api.kakebo.undermix.it`: not covered by Universal SSL.
Source: H §2, §9.
The `kakebo-api.undermix.it` part is superseded by D44 (no native apps); the web hostname stands.

## D11 — cloudflared reaches the container over the LAN (2026-11-10)
Decision: `cloudflared` runs on another machine in the LAN and shares no Docker network with the app. The container publishes one port in the LAN (`KAKEBO_BIND`/`KAKEBO_PORT`, default `0.0.0.0:8080`). Recommended: bind to the LAN IP and firewall the port to the `cloudflared` machine.
Why: That is how the existing tunnel is organized. Since D40 the LAN port gives full access without authentication: firewalling it is now the only protection on the LAN.
Alternatives rejected: No published port on a shared Docker network: not possible with this setup.
Source: H §2, §9.

## D12 — Portainer deploy with explicit environment variables (2026-11-10)
Decision: On Portainer the variables go in the stack's Environment variables and are passed explicitly under `environment:` in the compose file. With the CLI the `.env` next to the compose file is used.
Why: Portainer did not load `env_file`.
Alternatives rejected: `env_file`: not loaded by Portainer.
Source: H §2.

## D13 — Image and release (2026-11-10)
Decision: The image is published to GHCR `ghcr.io/undermix96/kakebo` with the tag `YYYY.MM.DD-b<N>` (Europe/Rome date, N a global counter) plus `latest`. Builds run only manually (workflow *Build image and release*), and each build creates a GitHub release listing the commits since the previous one.
Why: not recorded.
Alternatives rejected: not recorded.
Source: H §2.

## D14 — GitHub over SSH only (2026-11-10)
Decision: The repository `Undermix96/kakebo` is accessed only over SSH, never with an HTTPS remote. `gh` is used only for API work (starting workflows, releases).
Why: not recorded.
Alternatives rejected: HTTPS remotes.
Source: H §2, §14.

## D15 — Pre-commit guard for private files and secrets (2026-11-10)
Decision: The local hook `.githooks/pre-commit` (enabled by `pnpm install`) blocks private files (`private/`, `HANDOFF.md`, spreadsheets, `.env`) even when added with `git add -f`, and secrets found by gitleaks. Without gitleaks installed it still blocks. CI runs gitleaks and Dependabot.
Why: The repo is public (D6).
Alternatives rejected: not recorded.
Source: H §2.

## D16 — Safety margin 0 and no rounding of transfers (2026-11-10)
Decision: The safety margin is 0 for every account and transfers are not rounded. Rounding to 1/5/10 € stays available as a setting.
Why: Approved by the owner.
Alternatives rejected: not recorded.
Source: H §2, §14.

## D17 — Transfers are due the day before (2026-11-10)
Decision: A transfer must be made by the day before the expense it covers (`leadDays = 1`). If the source account gets the money only on the same day, the engine proposes the same day.
Why: Approved by the owner.
Alternatives rejected: not recorded.
Source: H §2, §14.

## D18 — Catalog items without a day fall on the 1st (2026-11-10)
Decision: When planning, a catalog item without a day (e.g. car taxes) falls on the 1st of its month, the prudent choice, and is flagged with `missing_day`.
Why: Approved by the owner; the 1st is the prudent choice.
Alternatives rejected: not recorded. For the calendar view see D32.
Source: H §2, §14.

## D19 — better-sqlite3 outside the bundle (2026-11-10)
Decision: `better-sqlite3` (a native addon) stays out of the esbuild bundle. The image carries only its JS and the Linux glibc prebuilds (x64/arm64) in `/app/node_modules`, plus the migrations in `/app/migrations` (`MIGRATIONS_DIR`).
Why: Native addons cannot be bundled.
Alternatives rejected: not recorded.
Source: H §2.

## D20 — Catalog import from a JSON file in the app (2026-11-10)
Decision: The initial catalog is imported from a JSON file (`catalogImportSchema`) uploaded from the app (Settings or the empty start page). The app shows a summary before writing, and only into an empty database. The spreadsheet import remains only for history.
Why: not recorded.
Alternatives rejected: not recorded.
Source: H §2.

## D21 — Account colours as palette keys (2026-11-10)
Decision: Each account has `color` (a palette key, three variants per account as in the design) and `shape` (square/diamond/circle/bar). The real colours live only in `theme.css`. Light/dark theme is a per-device preference (localStorage).
Why: not recorded.
Alternatives rejected: not recorded.
Source: H §2.

## D22 — A single envelope (2026-11-11)
Decision: There is only one envelope: the groceries-and-pharmacy expense on its own account. Spends that belong to it are entered one by one (day, account, amount, name) and reduce the transfer towards that account. The account a spend was paid from does not change the calculation. No other envelope and no budget per category.
Why: It came from the first real planning: spends already made inside the envelope had to be removed from the transfer by hand.
Alternatives rejected: Budgets per category or more envelopes: not requested; leftover money goes to the leftover account.
Source: H §2, §7, §15.

## D23 — Any expense can be paid by a transfer and stamped (2026-11-24)
Decision: Any expense (from the catalog or sporadic; not incomes, the envelope, spends of the envelope or past movements) can be marked "paid by transfer". The flag lives in the catalog (`by_transfer`), is copied into the cycle entry, and can be changed at step 3. Changing it in the catalog also applies to unstamped entries of cycles not yet finished. The stamp (`paid_on`) defaults to today and can be set from the balance date to the end of the cycle (a future day = a scheduled transfer). The expense counts from the stamp day, early or late. Transfers between accounts keep the phase 4 rule (D25).
Why: A transfer due on the 20th but made on the 15th left wrong balances between the 15th and the 20th.
Alternatives rejected: Aligning transfers between accounts to the new rule: kept as they are for now (owner's answer, 2026-11-24).
Source: H §2, §7, §14.

## D24 — Nightly database snapshot (2026-11-10)
Decision: Every night the app writes a consistent copy of the database with `VACUUM INTO` to `/data/backup/kakebo-YYYY-MM-DD.db` (Europe/Rome date) and keeps the last 7. It snapshots at startup and then checks every hour, writing one if today's is missing. Before migrations at startup it writes the same copy with the prefix `pre-migration-`, but only if the database already exists and there are migrations to apply. The volume backup tool (Backrest/restic, set up by the owner) saves the named volume `kakebo-data`. Restore: stop the container, put the snapshot back as `/data/kakebo.db` (deleting `-wal`/`-shm`), restart.
Why: In WAL mode the live file must never be copied hot, because recent data sits in `-wal`.
Alternatives rejected: A bind mount: the volume stays a named volume.
Source: H §2, §9, §14.

## D25 — Replaying confirmed cycles and stamping transfers between accounts (2026-11-10)
Decision: The projection is never stored: `planStoredCycle` recomputes it for a saved cycle. A confirmed cycle replays only its own transfers (`planCycle` with `suggest: false`). A transfer between accounts stamped late counts from the stamp day; one stamped early stays on its planned day.
Why: not recorded.
Alternatives rejected: Counting early-stamped transfers from the stamp day: left as is when the question came up again for phase 5c (2026-11-24).
Source: H §16 (2026-11-10), §14.

## D26 — Schema changes in production: ADD COLUMN only (2026-11-24)
Decision: Since the app is in production, schema changes add only new columns with a default (`ADD COLUMN`), applied automatically at startup after the `pre-migration-*` copy. No manual data migration. Existing cycles, entries and import files stay valid and give exactly the same numbers as before until a new feature is used.
Why: Real data must not change or need manual fixes.
Alternatives rejected: not recorded. See also D31.
Source: H §13 (phase 5c).

## D27 — Phase 5b released one build per point (2026-11-11)
Decision: Phase 5b shipped one build after each of its three points. The owner then asked for the whole phase to be developed autonomously: the three builds came out in a row and the owner verified at the end.
Why: not recorded.
Alternatives rejected: not recorded.
Source: H §13 (phase 5b).

## D28 — No history import from the spreadsheet (2026-11-10)
Decision: The app starts from the current cycle. The September–November history is not imported from the old spreadsheet. Calendar dates (birthdays, anniversaries) and debts are entered by hand from the app. `tools/import-xlsx` stays in the repo but was never run on the real file.
Why: The owner's choice: start from the current cycle.
Alternatives rejected: Importing three months of history: skipped.
Source: H §13 (phase 4), §16.

## D29 — Transfer algorithm: greedy cover plus bridge fallback (2026-11-10)
Decision: Suggested transfers come from the greedy chronological "cover" (sources that can give for the whole cycle) with a "bridge" fallback (a loan from an account that has the money today and takes it back later). With the fallback the strong invariant holds: if the day's total is at least the sum of the margins, no account is below its margin.
Why: Fewest transfers, never leaving a source short for its own future expenses, with a solution even when no single source can cover.
Alternatives rejected: not recorded.
Source: H §7, §16 (2026-11-10).

## D30 — Planned day stored from phase 5b point 1 (2026-11-11)
Decision: `plannedDate` (column `cycle_entries.planned_date`, migration `0002_entry_planned_date`) shipped with point 1 (day editable at step 3), not with point 3 as the spec said.
Why: not recorded (point 1 shows "era il 20 nov" and restores the planned day).
Alternatives rejected: not recorded.
Source: H §13 (phase 5b).

## D31 — "Envelope only for expenses" enforced in code, not with a CHECK (2026-11-11)
Decision: The rule that only expenses can be envelopes is enforced in the Zod schemas and in `CatalogStore`, not with a database CHECK constraint.
Why: Drizzle would have rebuilt the `recurring_items` table to add a CHECK, which conflicts with D26.
Alternatives rejected: A CHECK constraint: it would rebuild the table.
Source: H §13 (phase 5b).

## D32 — Calendar shows items without a day "in the month" (2026-11-10)
Decision: In the calendar, catalog items without a day are shown "nel mese" (in the month), not on the 1st. Planning still uses the 1st (D18).
Why: not recorded.
Alternatives rejected: not recorded.
Source: H §16 (2026-11-10).

## D33 — Work state moved to Heph (2026-12-11)
Decision: Phases, tasks, next step, diary and open questions are tracked in the Heph project `kakebo`. The private handoff keeps the specification (with a new §17 of implementation rules). Durable decisions live in this file. Imported from the private handoff and plan at commit `61bfcac`; a full copy of the handoff as it was is kept privately.
Why: One place for work state, as in the owner's other projects. Spec and decisions stay versioned or private as before.
Alternatives rejected: Keeping file-based tracking (legacy mode): the owner chose to migrate.

## D34 — Stamped transfers already in a newer balance are not applied again (2026-12-11)
Decision: When a cycle's balances are read after a stamped transfer, its leg on each account whose balance date is after the stamp is already in that balance and is not applied again (`Transfer.inBalanceOf`, computed by `fixedTransfersOf` from the balances). A transfer stamped on the very day of a balance counts as in it only when flagged (`cycle_transfers.in_balance`, asked at step 2 of an update).
Why: Updating the planning during the cycle with today's balances applied a transfer made earlier a second time.
Alternatives rejected: Asking about every stamped transfer: those made before the balance date are always in it.

## D35 — Updating the planning during the cycle reuses the reopen (2026-12-11)
Decision: "Aggiorna la programmazione" reopens the confirmed cycle and starts the wizard at step 1 with today's date and empty balances (the projected balance of today as a reference); "Ricalcola i bonifici" reopens it at step 4. Reopening no longer deletes the transfers still to do: the next confirmation replaces them, so step 2 can ask whether they were made. While a reopened cycle is a draft, Oggi shows only its banner.
Why: Fast to build on the existing wizard; the update takes a few minutes.
Alternatives rejected: An atomic update that never leaves the confirmed state: more work for little gain.

## D36 — "In sospeso": debts and sporadic expenses in one list, state from the cycles (2026-12-11)
Decision: The debts table also holds sporadic expenses to plan (`kind = 'planned'`, with `from_month`, optional account and "con bonifico") and postponed expenses (`source_month`, `source_entry_id`). A cycle brings a row in as an entry with `debt_id`, also for part of the amount (an installment); an entry postponed to a row is excluded from its cycle and points to it with `postponed_debt_id`. The state of a row is never stored: it is paid when marked by hand, when its entry paid by transfer is stamped, or for a direct debit when flagged as already happened during an update or once its cycle is over.
Why: Five of the requested features need the same "waiting for a cycle" place; deriving the state avoids keeping two copies in step. A direct debit can slip a weekend, so it is not settled on its day.
Alternatives rejected: A new table for postponed entries: same shape as a debt. Settling a direct debit on its day: owner's answer, it can be late.

## D37 — Decisions about the previous cycle at step 3 (2026-12-11)
Decision: Step 3 of a new cycle asks about the previous cycle's expenses paid by transfer and never stamped (made on a day / into the new cycle / among the debts / ignore, `cycle_entries.ignored`), and does not go on until each is decided. Its other pending expenses can be carried over (a missed debit). Both are done by postponing the old entry, so the old cycle shows what happened.
Why: The owner's request; step 3 is where the cycle's entries are chosen.
Alternatives rejected: A separate step 0: one more step for something often empty.

## D38 — An ignored expense reopens its "In sospeso" row (2026-12-11)
Decision: An entry brought in from "In sospeso" and then ignored at the next planning, never paid, no longer counts for its row: the row is open again, proposed in later cycles, and can be deleted. A stamp on the entry still counts as paid.
Why: Owner's answer. Otherwise the row stayed "programmata" for good and was never proposed again.
Alternatives rejected: Treating it as paid: nothing was paid. Leaving it scheduled: no way out but "Segna come saldato".

## D39 — A row of "In sospeso" can fill a calendar entry with no amount (2026-12-11)
Decision: At step 3, a row of kind `planned` can fill an expense of the cycle that comes from the catalog and has no amount yet (e.g. a yearly tax whose amount is announced a month before), instead of adding a second line: the entry takes the amount and `debt_id`. A row due this month fills, by itself, the entry with the same name (case and spaces ignored) when the cycle is created; otherwise the owner chooses "riga nuova" or one of those entries. Unticking gives the entry back with no amount; excluding a filled entry opens the row again. Debts never fill entries. Only entries still pending can be filled (one already in the balance would pay the row at once); a filled entry is paid like the row ("con bonifico" carried over) and keeps its planned state. An amount taken from "In sospeso" does not become the next proposal of a "last amount" item.
Why: Owner's choice (option B). No schema change: `cycle_entries.debt_id` already allows a catalog entry, and the state of the row keeps coming from the cycles (D36).
Known limits: postponing an unstamped expense of the previous month adds a line of its own even when a matching empty entry exists (untick it and pick the entry); an item that once got an amount typed in the calendar is no longer offered.
Alternatives rejected: Linking the row to a catalog item once, in the "In sospeso" page: a new column and a migration for the same result. Leaving it to the owner (delete the row, type the amount): the reminder is lost.

## D40 — No authentication in the app; access from the LAN (2026-12-17)
Decision: The API no longer verifies the Cloudflare Access JWT (supersedes D4). Every request is served, from the tunnel or straight from the LAN on the published port (`http://<docker-host>:8080`). Cloudflare Access at the edge still protects `kakebo.undermix.it` from the internet. Who made a change is only a label in `created_by`/`updated_by`: the email in `Cf-Access-Authenticated-User-Email` when the tunnel adds it, otherwise `anonimo`. That header is not verified and never decides access. `CF_ACCESS_*` and `DEV_FAKE_IDENTITY` are gone.
Why: The owner must use the production app from the LAN without going through the tunnel, and chose to drop the check entirely (2026-12-17).
Risks accepted: anyone who reaches the port (any device on the LAN, or the internet if the Access application is removed or misconfigured) can read and change all data. Also not covered: a web page opened in a browser on the LAN can send requests to the port (CSRF on routes without a JSON body, DNS rebinding with no Host check); left open by the owner's choice (2026-12-17), no Origin/Host check. Mitigation left to the network: bind the port to the LAN (`KAKEBO_BIND`), keep the Access application on the hostname; cloudflared can also validate the Access token itself before proxying (tunnel origin setting).
Alternatives rejected: Trusting only the LAN (requests from LAN addresses without the tunnel's headers, JWT still checked for the tunnel): proposed and recommended, the owner chose the simpler option. A login in the app: against D2.

## D41 — The leftover account holds only the leftover (2026-12-17)
Decision: When covering an account, the engine takes the other accounts' free money first and the leftover account (ING) last. When the leftover account gives, it keeps only what it will still have at the end of the cycle and sends the rest in installments, each on the first day it holds that part (what is extra today goes today, the rest on the day it arrives). With rounding every installment but the last is rounded down and the cents stay on the leftover account. 'Bridge' loans and the leftover suggestions are unchanged. Confirmed cycles replay their own transfers (D25), so their numbers do not change.
Why: The owner's rule: ING must hold only the leftover at any time. At the mid-month update of 2026-12-17 the engine proposed moving another account's free money to ING today and sending a larger sum from ING to a third account a week later, so ING held money that was not leftover for days.
Alternatives rejected: Only splitting ING's transfers, with ING still chosen as the richest source: the other accounts' free money would still go to ING as leftover and come back. Making ING the first source: same round trip.

## D42 — The account of an entry can change at step 3, for that cycle only (2026-12-17)
Decision: At step 3 each entry has an account picker. The change applies to this cycle only (like moving the day); the catalog keeps its account and the row shows "di solito <account>". Not for an entry stamped as paid by transfer (the money already left that account) nor for a spend out of the envelope (its account does not count, D22). No schema change: `cycle_entries.account_id` already holds it.
Why: The owner's request.
Alternatives rejected: Changing the catalog item from step 3: the owner asked for the cycle; the catalog page already changes the item.

## D43 — The leftover account gives at once only what cannot wait (2026-12-17)
Decision: Refines D41. When the leftover account covers an account, it gives at that point only what the account needs before the leftover account's next income can reach it (`leadDays` before the need); the later needs are covered from that income when the daily loop gets to them, still in installments that leave on the first day they are extra.
Why: On the owner's data (2026-12-17, build `2026.12.17-b21`) an expense moved to the main expenses account on the 20th made the engine cover that account's whole need for the cycle on that day: another account gave all it had and ING gave all it held before its bonus, so ING stayed nearly empty until the bonus although the account needed nothing more until after it.
Known limits: when the cycle is short of cash overall, a deferred later need no longer reserves the leftover account's money, so the shortfall can land on another account or be split in two (same total, still warned). 'Bridge' loans from the leftover account are unchanged and can still hold money that leaves later, as before.
Alternatives rejected: Rescheduling every transfer out of the leftover account after the greedy pass: more code for the same result on the cases seen. Covering the whole need at once from the leftover account (D41 alone): empties it.

## D44 — No native apps (2026-12-17)
Decision: The native iOS/Android apps (phase 6: Expo, QR pairing, Access Service Auth on `kakebo-api.undermix.it`) are dropped. kakebo stays a web app only; on the phone it is used in the browser.
Why: The owner's choice (2026-12-17). The web app already works on the phone, and dropping the apps also drops the Service Auth application, the second hostname and the Apple developer account.
Alternatives rejected: Keeping phase 6 for later: the owner does not want it any more.
Supersedes D3, the mobile part of D5 and the `kakebo-api` hostname of D10.
