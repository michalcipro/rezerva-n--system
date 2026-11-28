import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MailStatus } from '../src/api/protocol';
import { createApi } from '../server/api';
import { devAuth } from '../server/auth';
import { BREVO_CHECK_ENDPOINT, checkBrevoKey } from '../server/providers/brevo';
import type { Messenger } from '../server/providers/types';
import { MIGRATIONS } from '../server/store/migrations';
import { SUPABASE_ROLES_SQL, createSqlStore } from '../server/store/sql';

/** Hlídání klíče pro e-maily z aplikace: kontrola u Breva, denní běh v automatice, varování ve správě platformy. */

const KEY = 'xkeysib-tajny-klic-0000000000000000000000000000000000000000000000000000000000000000-abcdefgh12345678';
const respond = (status: number, body: unknown): typeof fetch => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('kontrola API klíče Brevo (bez odeslání e-mailu)', () => {
  it('platný klíč: dotaz na statistiku s hlavičkou api-key', async () => {
    const calls: { url: string; headers: Record<string, string>; method?: string }[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string>, method: init?.method });
      return new Response('{"requests":0}', { status: 200 });
    };
    expect(await checkBrevoKey({ apiKey: KEY, fetchImpl })).toEqual({ ok: true, detail: '', httpStatus: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(BREVO_CHECK_ENDPOINT);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers['api-key']).toBe(KEY);
  });

  it('odmítnutý klíč (vypršel, smazán, blokované IP adresy): srozumitelná hláška bez klíče', async () => {
    const r = await checkBrevoKey({ apiKey: KEY, fetchImpl: respond(401, { code: 'unauthorized', message: `Key not found ${KEY}` }) });
    expect(r).toMatchObject({ ok: false, httpStatus: 401 });
    expect(r.transient).toBeUndefined();
    expect(r.detail).toContain('Brevo odmítlo API klíč');
    expect(r.detail).toContain('Authorized IPs');
    expect(r.detail).toContain('BREVO_API_KEY');
    expect(r.detail).not.toContain(KEY);
  });

  it('neaktivní účet, chybějící oprávnění, výpadek a nedostupná síť', async () => {
    expect((await checkBrevoKey({ apiKey: KEY, fetchImpl: respond(402, { code: 'not_enough_credits', message: 'x' }) })).detail).toContain('není aktivní');
    expect((await checkBrevoKey({ apiKey: KEY, fetchImpl: respond(403, { code: 'permission_denied', message: 'x' }) })).detail).toContain('Transactional email');
    expect(await checkBrevoKey({ apiKey: KEY, fetchImpl: respond(503, {}) })).toMatchObject({ ok: false, transient: true });
    const down = await checkBrevoKey({
      apiKey: KEY,
      fetchImpl: async () => {
        throw new TypeError(`fetch failed ${KEY}`);
      },
    });
    expect(down).toMatchObject({ ok: false, transient: true });
    expect(down.detail).not.toContain(KEY);
    expect(await checkBrevoKey({ apiKey: '  ' })).toMatchObject({ ok: false, detail: expect.stringContaining('chybí API klíč') });
  });
});

describe('stav e-mailů ve správě platformy a denní kontrola v automatice', () => {
  const CRON = 'cron-tajemstvi-pro-testy';
  const messenger: Messenger = { sendEmail: async () => ({ ok: true }), sendSms: async () => ({ ok: false, error: 'SMS se neposílají.' }) };
  let auth: ReturnType<typeof devAuth>;
  let checks = 0;
  let next: { ok: boolean; detail: string; transient?: boolean } = { ok: true, detail: '' };
  let handle: (req: Request) => Promise<Response>;
  let bare: (req: Request) => Promise<Response>;
  const tokens: Record<string, string> = {};

  async function call<T>(h: (req: Request) => Promise<Response>, method: string, path: string, as?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
    const res = await h(new Request(`http://localhost/api${path}`, { method, headers: { ...headers, ...(as ? { authorization: `Bearer ${tokens[as]}` } : {}) } }));
    return { status: res.status, body: (await res.json()) as T };
  }

  beforeAll(async () => {
    const db = new PGlite();
    await db.exec(SUPABASE_ROLES_SQL);
    for (const m of MIGRATIONS) await db.exec(m);
    const store = createSqlStore((sql, params) => db.query(sql, params));
    auth = devAuth('vyvojovy-klic-pro-testy-0002');
    const common = { store, auth, devAuth: auth, clock: () => new Date('2026-11-28T09:00:00Z'), cronSecret: CRON, platformAdmins: ['platforma@example.cz'] };
    handle = createApi({
      ...common,
      messenger,
      mailCheck: async () => {
        checks++;
        return next;
      },
    });
    bare = createApi(common);
    tokens.platforma = (await auth.issue('platforma@example.cz')).token;
    tokens.cizi = (await auth.issue('nekdo@example.cz')).token;
  }, 60_000);

  it('stav vidí jen vlastník platformy', async () => {
    expect((await call(handle, 'GET', '/platform/mail')).status).toBe(401);
    expect((await call(handle, 'GET', '/platform/mail', 'cizi')).status).toBe(403);
    expect((await call(handle, 'POST', '/platform/mail', 'platforma')).status).toBe(405);
  });

  it('bez nastaveného odesílání: varování, že e-maily neodcházejí', async () => {
    const r = await call<MailStatus>(bare, 'GET', '/platform/mail', 'platforma');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ configured: false, ok: false, transient: false });
    expect(r.body.detail).toContain('není na serveru nastavené');
  });

  it('platný klíč: v pořádku; kontrola se neopakuje při každém načtení správy', async () => {
    checks = 0;
    const a = await call<MailStatus>(handle, 'GET', '/platform/mail', 'platforma');
    expect(a.body).toEqual({ configured: true, ok: true, transient: false, detail: '' });
    await call<MailStatus>(handle, 'GET', '/platform/mail', 'platforma');
    expect(checks).toBe(1);
  });

  it('automatika ověří klíč jednou denně a chybu uvede ve zprávě', async () => {
    checks = 0;
    next = { ok: false, detail: 'Brevo odmítlo API klíč.' };
    const first = await call<{ mail: string }>(handle, 'POST', '/cron', undefined, { 'x-cron-secret': CRON });
    expect(first.body.mail).toBe('chyba: Brevo odmítlo API klíč.');
    const second = await call<{ mail: string }>(handle, 'POST', '/cron', undefined, { 'x-cron-secret': CRON });
    expect(second.body.mail).toBe('dnes už ověřeno');
    expect(checks).toBe(1);
    // bez kontroly klíče (vývojový server) se nic neověřuje
    expect((await call<{ mail: string }>(bare, 'POST', '/cron', undefined, { 'x-cron-secret': CRON })).body.mail).toBe('vypnuto');
  });
});
