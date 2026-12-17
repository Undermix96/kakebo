import { describe, expect, it } from 'vitest';
import { CatalogStore, CycleStore, openDatabase } from '@kakebo/db';
import { createApp } from './app.ts';
import { loadConfig, type Config } from './config.ts';

const config: Config = { port: 0, staticDir: null, dataDir: './data', migrationsDir: null };

function setup() {
  const { db, sqlite } = openDatabase({ file: ':memory:' });
  const app = createApp(config, { store: new CatalogStore(db), cycles: new CycleStore(db) });
  return { app, sqlite };
}

const get = (path: string, headers: Record<string, string> = {}) => setup().app.request(path, { headers });

describe('no authentication in the app (D40)', () => {
  it('healthz answers', async () => {
    expect((await get('/healthz')).status).toBe(200);
  });

  it('serves the API without any Cloudflare Access token (direct access from the LAN)', async () => {
    const res = await get('/api/catalog');
    expect(res.status).toBe(200);
    expect(await (await get('/api/me')).json()).toEqual({ id: 'anonimo', kind: 'anonymous' });
  });

  it('ignores an invalid Access token instead of refusing the request', async () => {
    const res = await get('/api/catalog', { 'cf-access-jwt-assertion': 'not-a-jwt', cookie: 'CF_Authorization=garbage' });
    expect(res.status).toBe(200);
  });

  it('labels changes with the email Cloudflare Access adds through the tunnel', async () => {
    const res = await get('/api/me', { 'cf-access-authenticated-user-email': '  a@example.com ' });
    expect(await res.json()).toEqual({ id: 'a@example.com', kind: 'access' });
  });

  it('records "anonimo" as the author of a change made without the header', async () => {
    const { app, sqlite } = setup();
    const res = await app.request('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Banca Blu', color: 'indaco', shape: 'square' }),
    });
    expect(res.status).toBe(201);
    expect(sqlite.prepare('select created_by as c, updated_by as u from accounts').get()).toEqual({ c: 'anonimo', u: 'anonimo' });
  });

  it.each(['', 'not an email', 'a@b@c', `${'x'.repeat(65)}@example.com`, `a@${'x'.repeat(191)}`, 'a@example.com, b@example.com', '<script>@x', 'a"b@example.com'])(
    'falls back to "anonimo" for an unusable email header: %j',
    async (value) => {
      const res = await get('/api/me', { 'cf-access-authenticated-user-email': value });
      expect(await res.json()).toEqual({ id: 'anonimo', kind: 'anonymous' });
    },
  );
});

describe('config', () => {
  it('starts in production with no Cloudflare Access settings', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).not.toThrow();
  });

  it('ignores leftover Access variables', () => {
    const c = loadConfig({ NODE_ENV: 'production', CF_ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com', CF_ACCESS_AUD_WEB: 'aud' });
    expect(c).toEqual({ port: 8080, staticDir: null, dataDir: './data', migrationsDir: null });
  });
});
