import { afterEach, describe, expect, it, vi } from 'vitest';

/** Přihlášení e-mailem a heslem (Supabase Auth): přihlášení, nastavení hesla, nabídka hesla po přihlášení kódem. */

type AuthModule = typeof import('../src/api/auth');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../src/api/config');
});

const SUPABASE = 'https://projekt.supabase.co';
const b64url = (o: object): string => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (email: string, extra: object = {}): string => `${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url({ sub: 'u-' + email, email, ...extra })}.podpis`;
const stored = (email: string, extra: object = {}): string =>
  JSON.stringify({ accessToken: jwt(email, extra), refreshToken: 'R0', expiresAt: Date.now() + 3600_000, email, provider: 'supabase' });

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** Prohlížeč s úložištěm a podstrčeným Supabase Auth (`respond` určí odpověď podle adresy). */
function browser(data: Record<string, string>, respond: (c: Call) => { status: number; body: unknown }): { data: Map<string, string>; calls: Call[] } {
  const store = new Map(Object.entries(data));
  const calls: Call[] = [];
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal('location', { hash: '', pathname: '/prihlaseni', search: '', origin: 'https://bookacek.cz', protocol: 'https:', host: 'bookacek.cz' });
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const call: Call = { url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> };
    calls.push(call);
    const r = respond(call);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  });
  return { data: store, calls };
}

async function openPage(): Promise<AuthModule> {
  vi.resetModules();
  vi.doMock('../src/api/config', async (importOriginal) => {
    const real = await importOriginal<typeof import('../src/api/config')>();
    return { ...real, SERVER_MODE: true, SUPABASE_URL: SUPABASE, SUPABASE_ANON_KEY: 'sb_publishable_test', storageKey: (name: string) => real.storagePrefix(true) + name };
  });
  return import('../src/api/auth');
}

describe('přihlášení e-mailem a heslem', () => {
  it('správné heslo přihlásí a uloží přihlášení; heslo jde jen do požadavku na Supabase Auth', async () => {
    const b = browser({}, () => ({ status: 200, body: { access_token: jwt('jana@example.cz', { amr: [{ method: 'password' }] }), refresh_token: 'R1', expires_in: 3600, user: { email: 'Jana@Example.cz' } } }));
    const auth = await openPage();
    await auth.signInWithPassword(' Jana@Example.cz ', 'TajneHeslo123');
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0]).toMatchObject({ url: `${SUPABASE}/auth/v1/token?grant_type=password`, method: 'POST', body: { email: 'jana@example.cz', password: 'TajneHeslo123' } });
    expect(b.calls[0].headers.apikey).toBe('sb_publishable_test');
    expect(auth.getAuth()).toMatchObject({ email: 'jana@example.cz', refreshToken: 'R1', provider: 'supabase' });
    // v úložišti je jen přihlášení (tokeny), heslo nikde
    expect([...b.data.values()].join('|')).not.toContain('TajneHeslo123');
    // kdo se přihlásil heslem, heslo má – nic se nenabízí
    expect(auth.shouldOfferPassword()).toBe(false);
  });

  it('chyby česky: špatné údaje, neověřený e-mail, příliš mnoho pokusů; nic se neuloží', async () => {
    let next: { status: number; body: unknown } = { status: 400, body: { error_code: 'invalid_credentials', msg: 'Invalid login credentials' } };
    const b = browser({}, () => next);
    const auth = await openPage();
    await expect(auth.signInWithPassword('jana@example.cz', 'spatne')).rejects.toThrow('Nesprávný e-mail nebo heslo.');
    next = { status: 400, body: { error_code: 'email_not_confirmed' } };
    await expect(auth.signInWithPassword('jana@example.cz', 'x')).rejects.toThrow('E-mail ještě není ověřený');
    next = { status: 429, body: {} };
    await expect(auth.signInWithPassword('jana@example.cz', 'x')).rejects.toThrow('Příliš mnoho pokusů');
    expect(auth.getAuth()).toBeNull();
    expect(b.data.has('pohyb.auth.v1')).toBe(false);
  });
});

describe('nastavení hesla po přihlášení', () => {
  it('heslo se pošle s přihlašovacím tokenem; slabé heslo a nutnost nového přihlášení mají srozumitelnou hlášku', async () => {
    let next: { status: number; body: unknown } = { status: 200, body: { id: 'u1' } };
    const b = browser({ 'pohyb.auth.v1': stored('jana@example.cz') }, () => next);
    const auth = await openPage();
    expect(auth.canUsePassword()).toBe(true);
    expect(auth.shouldOfferPassword()).toBe(true);
    await auth.setPassword('NoveHeslo2026');
    expect(b.calls[0]).toMatchObject({ url: `${SUPABASE}/auth/v1/user`, method: 'PUT', body: { password: 'NoveHeslo2026', data: { has_password: true } } });
    expect(b.calls[0].headers.Authorization).toMatch(/^Bearer /);
    // po nastavení se už nenabízí (na tomto zařízení podle úložiště, jinde podle údaje v tokenu)
    expect(auth.shouldOfferPassword()).toBe(false);
    expect([...b.data.values()].join('|')).not.toContain('NoveHeslo2026');

    next = { status: 422, body: { error_code: 'weak_password' } };
    await expect(auth.setPassword('heslo12345')).rejects.toThrow('příliš slabé nebo se objevilo v úniku dat');
    next = { status: 400, body: { error_code: 'reauthentication_needed' } };
    await expect(auth.setPassword('NoveHeslo2027')).rejects.toThrow('přihlaste se znovu kódem');
    next = { status: 422, body: { error_code: 'same_password' } };
    await expect(auth.setPassword('NoveHeslo2026')).rejects.toThrow('jiné než to současné');
  });

  it('nabídka hesla: ne po přihlášení heslem, ne s heslem podle tokenu, ne po odložení; bez přihlášení nikdy', async () => {
    browser({}, () => ({ status: 200, body: {} }));
    let auth = await openPage();
    expect(auth.shouldOfferPassword()).toBe(false);
    expect(auth.canUsePassword()).toBe(false);
    await expect(auth.setPassword('NoveHeslo2026')).rejects.toThrow('Nejdřív se prosím přihlaste');

    browser({ 'pohyb.auth.v1': stored('jana@example.cz', { user_metadata: { has_password: true } }) }, () => ({ status: 200, body: {} }));
    auth = await openPage();
    expect(auth.shouldOfferPassword()).toBe(false);

    browser({ 'pohyb.auth.v1': stored('jana@example.cz', { amr: [{ method: 'otp' }] }) }, () => ({ status: 200, body: {} }));
    auth = await openPage();
    expect(auth.shouldOfferPassword()).toBe(true);
    auth.postponePasswordOffer();
    expect(auth.shouldOfferPassword()).toBe(false);
  });

  it('pravidla hesla: aspoň 10 znaků, písmena i číslice', async () => {
    browser({}, () => ({ status: 200, body: {} }));
    const auth = await openPage();
    expect(auth.passwordProblem('Kratke1')).toContain('aspoň 10 znaků');
    expect(auth.passwordProblem('jenpismenabezcisel')).toContain('písmena i číslice');
    expect(auth.passwordProblem('12345678901')).toContain('písmena i číslice');
    expect(auth.passwordProblem('ŽluťoučkýKůň2026')).toBeNull();
  });
});
