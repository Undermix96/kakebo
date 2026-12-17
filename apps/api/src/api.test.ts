import { afterEach, describe, expect, it, vi } from 'vitest';
import { testClient } from 'hono/testing';
import { CatalogStore, CycleStore, openDatabase } from '@kakebo/db';
import example from '../../../packages/db/fixtures/catalog.example.json' with { type: 'json' };
import { createApp } from './app.ts';
import type { Config } from './config.ts';

const config: Config = {
  port: 0,
  staticDir: null,
  dataDir: './data',
  migrationsDir: null,
};

function setup() {
  const { db, sqlite } = openDatabase({ file: ':memory:' });
  const app = createApp(config, { store: new CatalogStore(db), cycles: new CycleStore(db) });
  // Untyped helper for raw requests (the typed client is tested separately).
  const json = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'cf-access-authenticated-user-email': 'dev@example.com', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }) as Promise<Omit<Response, 'json'> & { json(): Promise<any> }>;
  return { app, sqlite, json, client: testClient(app) };
}

const account = { name: 'Banca Blu', color: 'indaco', shape: 'square' };

describe('catalog API', () => {
  it('starts empty with default settings', async () => {
    const { app } = setup();
    const res = await app.request('/api/catalog');
    expect(res.status).toBe(200);
    expect(await res.json() as unknown).toEqual({
      accounts: [],
      items: [],
      settings: { cycleEndDay: 10, roundingCents: 0, leadDays: 1 },
    });
  });

  it('creates and edits accounts and items, recording the identity', async () => {
    const { json, sqlite } = setup();
    const acc = await (await json('POST', '/api/accounts', account)).json();
    expect(acc).toMatchObject({ name: 'Banca Blu', marginCents: 0, active: true, sort: 1 });

    const created = await json('POST', '/api/items', {
      kind: 'expense',
      name: 'Affitto',
      accountId: acc.id,
      day: 30,
      schedule: { type: 'monthly' },
      amountMode: 'fixed',
      amountCents: 65000,
    });
    expect(created.status).toBe(201);
    const item = await created.json();

    const patched = await json('PATCH', `/api/items/${item.id}`, { amountCents: 66000, note: 'aumentato' });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ amountCents: 66000, note: 'aumentato' });
    expect(sqlite.prepare('select updated_by as by from recurring_items').get()).toEqual({ by: 'dev@example.com' });
  });

  it('rejects invalid input with 422 and a message in Italian', async () => {
    const { json } = setup();
    const res = await json('POST', '/api/accounts', { ...account, name: '' });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/nome/);

    const money = await json('POST', '/api/items', {
      kind: 'expense', name: 'X', accountId: 'a', day: 1, schedule: { type: 'monthly' }, amountMode: 'fixed', amountCents: 10.5,
    });
    expect(money.status).toBe(422);
  });

  it('maps domain errors to 404 and 409', async () => {
    const { json } = setup();
    expect((await json('PATCH', '/api/items/nope', { name: 'Y' })).status).toBe(404);
    await json('POST', '/api/accounts', account);
    expect((await json('POST', '/api/accounts', account)).status).toBe(409);
  });

  it('only accepts JSON bodies for changes', async () => {
    const { app } = setup();
    const res = await app.request('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=x',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('imports the catalog once, then refuses', async () => {
    const { json, app } = setup();
    const res = await json('POST', '/api/import/catalog', example);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ accounts: 4, items: 10 });
    const catalog = (await (await app.request('/api/catalog')).json()) as { items: unknown[] };
    expect(catalog.items).toHaveLength(10);
    expect((await json('POST', '/api/import/catalog', example)).status).toBe(409);
  });

  it('updates settings and validates the rounding', async () => {
    const { json } = setup();
    expect(await (await json('PATCH', '/api/settings', { roundingCents: 500 })).json()).toMatchObject({ roundingCents: 500 });
    expect((await json('PATCH', '/api/settings', { roundingCents: 7 })).status).toBe(422);
  });

  it('works through the typed client', async () => {
    const { client } = setup();
    const res = await client.api.accounts.$post({ json: { name: 'Uno', color: 'viola', shape: 'diamond' } });
    const acc = await res.json();
    if (!('id' in acc)) throw new Error('expected an account');
    const list = await (await client.api.catalog.$get()).json();
    expect(list.accounts.map((a) => a.id)).toEqual([acc.id]);
  });
});

describe('cycles API', () => {
  async function seeded() {
    const ctx = setup();
    await ctx.json('POST', '/api/import/catalog', example);
    const catalog = await (await ctx.app.request('/api/catalog')).json() as { accounts: { id: string }[] };
    const balances = catalog.accounts.map((a, i) => ({ accountId: a.id, amountCents: i === 0 ? 100000 : 0, asOf: '2026-11-10' }));
    return { ...ctx, accounts: catalog.accounts, balances };
  }

  it('saves a draft, confirms it, stamps a transfer, reopens it', async () => {
    const { json, accounts, balances } = await seeded();
    const draft = { plannedOn: '2026-11-10', endsOn: '2026-12-10', balances, entries: [] };
    const saved = await json('PUT', '/api/cycles/2026-11', draft);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ month: '2026-11', status: 'draft' });

    const t = { fromAccountId: accounts[0]!.id, toAccountId: accounts[1]!.id, amountCents: 5000, date: '2026-11-10', dueDate: '2026-11-12' };
    const confirmed = await json('POST', '/api/cycles/2026-11/confirm', { transfers: [t] });
    expect(confirmed.status).toBe(200);
    const { cycle } = await confirmed.json();
    expect(cycle.status).toBe('confirmed');
    expect(cycle.transfers).toHaveLength(1);

    const stamped = await json('PATCH', `/api/transfers/${cycle.transfers[0].id}`, { doneOn: '2026-11-11' });
    expect((await stamped.json()).transfers[0].doneOn).toBe('2026-11-11');

    expect((await json('PUT', '/api/cycles/2026-11', draft)).status).toBe(409);
    expect((await json('POST', '/api/cycles/2026-11/reopen')).status).toBe(200);
    expect((await json('PUT', '/api/cycles/2026-11', draft)).status).toBe(200);

    const list = await (await json('GET', '/api/cycles')).json();
    expect(list.map((c: { month: string }) => c.month)).toEqual(['2026-11']);
  });

  it('validates months, drafts and transfers', async () => {
    const { json, balances } = await seeded();
    expect((await json('GET', '/api/cycles/novembre')).status).toBe(422);
    expect((await json('GET', '/api/cycles/2026-11')).status).toBe(404);
    const future = { plannedOn: '2026-11-10', endsOn: '2026-12-10', balances: [{ ...balances[0], asOf: '2026-11-11' }], entries: [] };
    expect((await json('PUT', '/api/cycles/2026-11', future)).status).toBe(422);
    const same = { fromAccountId: 'a', toAccountId: 'a', amountCents: 1, date: '2026-11-10', dueDate: '2026-11-10' };
    expect((await json('POST', '/api/cycles/2026-11/confirm', { transfers: [same] })).status).toBe(422);
    expect((await json('DELETE', '/api/cycles/2026-11')).status).toBe(404);
  });

  it('rejects an expense linked to an envelope that is not in the cycle', async () => {
    const { json, accounts, balances } = await seeded();
    const spend = {
      id: 'mov-1',
      name: 'Farmacia',
      kind: 'expense',
      accountId: accounts[0]!.id,
      date: '2026-11-09',
      amountCents: 1000,
      state: 'included_in_balance',
      origin: 'past_movement',
      envelopeEntryId: 'nope',
    };
    const res = await json('PUT', '/api/cycles/2026-11', { plannedOn: '2026-11-10', endsOn: '2026-12-10', balances, entries: [spend] });
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain('busta');
  });

  it('imports the history and lists debts', async () => {
    const { json } = await seeded();
    const file = {
      cycles: [],
      debts: [{ date: '2026-04-14', description: 'Gita', amountCents: 18750 }],
      calendarEvents: [{ type: 'birthday', title: 'Compleanno di Z.', month: 3, day: 9 }],
    };
    const res = await json('POST', '/api/import/history', file);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ cycles: 0, debts: 1, calendarEvents: 1 });
    expect(await (await json('GET', '/api/debts')).json()).toMatchObject([{ description: 'Gita', paidOn: null }]);
    expect((await json('POST', '/api/import/history', file)).status).toBe(409);
  });
});

describe('reminders API', () => {
  it('adds, edits, pays and deletes a debt', async () => {
    const { json, sqlite } = setup();
    const res = await json('POST', '/api/debts', { date: '2026-05-26', description: 'Mensa', amountCents: 24352, note: '' });
    expect(res.status).toBe(201);
    const debt = await res.json();
    expect(debt).toMatchObject({ description: 'Mensa', amountCents: 24352, paidOn: null, note: null });

    const paid = await (await json('PATCH', `/api/debts/${debt.id}`, { paidOn: '2026-11-10' })).json();
    expect(paid).toMatchObject({ paidOn: '2026-11-10', description: 'Mensa' });
    const reopened = await (await json('PATCH', `/api/debts/${debt.id}`, { paidOn: null, amountCents: 24000 })).json();
    expect(reopened).toMatchObject({ paidOn: null, amountCents: 24000 });
    expect(sqlite.prepare('select updated_by as by from debts').get()).toEqual({ by: 'dev@example.com' });

    expect((await json('POST', '/api/debts', { date: '2026-05-26', description: 'X', amountCents: 0 })).status).toBe(422);
    expect((await json('POST', '/api/debts', { date: '26/05/2026', description: 'X', amountCents: 1 })).status).toBe(422);
    expect((await json('PATCH', '/api/debts/nope', { paidOn: null })).status).toBe(404);

    expect((await json('DELETE', `/api/debts/${debt.id}`)).status).toBe(200);
    expect(await (await json('GET', '/api/debts')).json()).toEqual([]);
    expect((await json('DELETE', `/api/debts/${debt.id}`)).status).toBe(404);
  });

  it('adds, edits and deletes calendar dates, checking the day', async () => {
    const { json } = setup();
    const res = await json('POST', '/api/calendar-events', { type: 'birthday', title: 'Compleanno Leo', month: 7, day: 9 });
    expect(res.status).toBe(201);
    const ev = await res.json();
    expect(ev).toMatchObject({ type: 'birthday', month: 7, day: 9, note: null });

    expect((await json('POST', '/api/calendar-events', { type: 'birthday', title: 'X', month: 4, day: 31 })).status).toBe(422);
    // Moving July 31 to June: the day no longer exists.
    await json('PATCH', `/api/calendar-events/${ev.id}`, { day: 31 });
    expect((await json('PATCH', `/api/calendar-events/${ev.id}`, { month: 6 })).status).toBe(422);
    const undated = await (await json('PATCH', `/api/calendar-events/${ev.id}`, { month: 6, day: null })).json();
    expect(undated).toMatchObject({ month: 6, day: null });

    await json('POST', '/api/calendar-events', { type: 'other', title: 'Natale', month: 12, day: 25 });
    const list = await (await json('GET', '/api/calendar-events')).json();
    expect(list.map((e: { title: string }) => e.title)).toEqual(['Compleanno Leo', 'Natale']);

    expect((await json('DELETE', `/api/calendar-events/${ev.id}`)).status).toBe(200);
    expect((await json('PATCH', `/api/calendar-events/${ev.id}`, { title: 'Y' })).status).toBe(404);
  });
});

// §13 phase 5c: expenses paid by a transfer, stamped from Oggi.
describe('stamping an expense paid by a transfer', () => {
  afterEach(() => vi.useRealTimers());

  it('stamps an entry of a confirmed cycle, by id with "@", and records the identity', async () => {
    // The cycle below must still be running for the catalog flag to reach it.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T10:00:00Z'));
    const { json, app, sqlite } = setup();
    await json('POST', '/api/import/catalog', example);
    const catalog = (await (await app.request('/api/catalog')).json()) as { accounts: { id: string }[]; items: { id: string; name: string }[] };
    const affitto = catalog.items.find((i) => i.name === 'Affitto')!;
    const blu = catalog.accounts[0]!.id;
    const balances = catalog.accounts.map((a) => ({ accountId: a.id, amountCents: 100000, asOf: '2026-11-10' }));
    const entry = {
      id: `${affitto.id}@2026-11-30`,
      recurringItemId: affitto.id,
      name: 'Affitto',
      kind: 'expense',
      accountId: blu,
      date: '2026-11-30',
      amountCents: 65000,
      state: 'pending',
      origin: 'catalog',
    };
    const draft = { plannedOn: '2026-11-10', endsOn: '2026-12-10', balances, entries: [entry] };
    expect((await json('PUT', '/api/cycles/2026-11', draft)).status).toBe(200);
    expect((await json('POST', '/api/cycles/2026-11/confirm', { transfers: [] })).status).toBe(200);

    const url = `/api/cycles/2026-11/entries/${encodeURIComponent(entry.id)}`;
    // Not flagged yet: refused.
    expect((await json('PATCH', url, { paidOn: '2026-11-15' })).status).toBe(422);
    // Flagging the catalog item reaches the cycle in progress.
    expect((await json('PATCH', `/api/items/${affitto.id}`, { byTransfer: true })).status).toBe(200);

    const res = await json('PATCH', url, { paidOn: '2026-11-15' });
    expect(res.status).toBe(200);
    const cycle = await res.json();
    expect(cycle.status).toBe('confirmed');
    expect(cycle.entries[0]).toMatchObject({ id: entry.id, byTransfer: true, paidOn: '2026-11-15' });
    expect(sqlite.prepare('select updated_by as by, paid_on as paid from cycle_entries').get()).toEqual({ by: 'dev@example.com', paid: '2026-11-15' });

    expect((await json('PATCH', url, { paidOn: '2026-12-11' })).status).toBe(422);
    expect((await json('PATCH', url, { paidOn: 'domani' })).status).toBe(422);
    expect((await json('PATCH', url, {})).status).toBe(422);
    expect((await json('PATCH', '/api/cycles/2026-11/entries/nessuna', { paidOn: '2026-11-15' })).status).toBe(404);
    expect((await json('PATCH', `/api/cycles/novembre/entries/${encodeURIComponent(entry.id)}`, { paidOn: '2026-11-15' })).status).toBe(422);

    const cleared = await (await json('PATCH', url, { paidOn: null })).json();
    expect(cleared.entries[0]).not.toHaveProperty('paidOn');
  });

  it('refuses the flag on an envelope', async () => {
    const { json, app } = setup();
    await json('POST', '/api/import/catalog', example);
    const catalog = (await (await app.request('/api/catalog')).json()) as { items: { id: string; envelope: boolean }[] };
    const spesa = catalog.items.find((i) => i.envelope)!;
    expect((await json('PATCH', `/api/items/${spesa.id}`, { byTransfer: true })).status).toBe(422);
  });
});

describe('postponing, "In sospeso" and the update during the cycle', () => {
  async function confirmedCycle() {
    const s = setup();
    await s.json('POST', '/api/import/catalog', example);
    const catalog = (await (await s.app.request('/api/catalog')).json()) as { accounts: { id: string }[] };
    const blu = catalog.accounts[0]!.id;
    const balances = catalog.accounts.map((a) => ({ accountId: a.id, amountCents: 0, asOf: '2026-11-10' }));
    const entry = { id: 'gomme', name: 'Gomme', kind: 'expense', accountId: blu, date: '2026-11-25', amountCents: 40000, state: 'pending', origin: 'sporadic' };
    const draft = { plannedOn: '2026-11-10', endsOn: '2026-12-10', balances, entries: [entry] };
    expect((await s.json('PUT', '/api/cycles/2026-11', draft)).status).toBe(200);
    const transfer = { fromAccountId: catalog.accounts[1]!.id, toAccountId: blu, amountCents: 40000, date: '2026-11-10', dueDate: '2026-11-24' };
    expect((await s.json('POST', '/api/cycles/2026-11/confirm', { transfers: [transfer] })).status).toBe(200);
    return { ...s, blu };
  }

  it('postpones an expense to the next cycle and lists it in "In sospeso"', async () => {
    const { json, app, blu } = await confirmedCycle();
    expect((await json('POST', '/api/cycles/2026-11/entries/gomme/postpone', { to: 'later' })).status).toBe(422);
    const res = await json('POST', '/api/cycles/2026-11/entries/gomme/postpone', { to: 'next' });
    expect(res.status).toBe(200);
    const { cycle, debt } = await res.json();
    expect(cycle.entries[0]).toMatchObject({ state: 'excluded', postponedDebtId: debt.id });
    expect(debt).toMatchObject({ kind: 'planned', fromMonth: '2026-12', accountId: blu, sourceMonth: '2026-11', sourceEntryId: 'gomme' });
    const debts = await (await app.request('/api/debts')).json();
    expect(debts).toHaveLength(1);
    expect((await json('POST', '/api/cycles/2026-11/entries/gomme/postpone', { to: 'debts' })).status).toBe(422);
    expect((await json('POST', '/api/cycles/2026-11/entries/nessuna/postpone', { to: 'debts' })).status).toBe(404);
  });

  it('ignores an entry and flags a transfer as in the balance', async () => {
    const { json, app } = await confirmedCycle();
    const ignored = await json('POST', '/api/cycles/2026-11/entries/gomme/ignore', { ignored: true });
    expect(ignored.status).toBe(200);
    expect((await ignored.json()).entries[0].ignored).toBe(true);
    const cycles = await (await app.request('/api/cycles')).json();
    const id = (cycles as { transfers: { id: string }[] }[])[0]!.transfers[0]!.id;
    expect((await json('PATCH', `/api/transfers/${id}`, {})).status).toBe(422);
    const res = await json('PATCH', `/api/transfers/${id}`, { doneOn: '2026-11-12', inBalance: true });
    expect(res.status).toBe(200);
    expect((await res.json()).transfers[0]).toMatchObject({ doneOn: '2026-11-12', inBalance: true });
  });

  it('keeps the transfers to do on reopening, for the update to ask about them', async () => {
    const { json } = await confirmedCycle();
    const res = await json('POST', '/api/cycles/2026-11/reopen');
    const cycle = await res.json();
    expect(cycle.status).toBe('draft');
    expect(cycle.transfers).toHaveLength(1);
    // A reopened cycle without stamps can still be thrown away.
    expect((await json('DELETE', '/api/cycles/2026-11')).status).toBe(200);
  });

  it('creates a sporadic expense to plan with its month and account', async () => {
    const { json, blu } = await confirmedCycle();
    const res = await json('POST', '/api/debts', { date: '2026-12-01', description: 'Bollo', amountCents: 20000, kind: 'planned', fromMonth: '2027-02', accountId: blu, byTransfer: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ kind: 'planned', fromMonth: '2027-02', byTransfer: true });
    expect((await json('POST', '/api/debts', { date: '2026-12-01', description: 'Bollo', amountCents: 20000, fromMonth: 'febbraio' })).status).toBe(422);
  });
});
