import { API_URL, DEV_LOGIN, SERVER_MODE, SUPABASE_ANON_KEY, SUPABASE_URL, storageKey } from './config';

/**
 * Přihlášení v prohlížeči. Ostrý provoz: Supabase Auth – e-mail a heslo, nebo jednorázový kód (odkaz) z e-mailu
 * (první přihlášení, zapomenuté heslo). Heslo si uživatel nastaví až přihlášený. Lokální vývoj: přihlášení
 * e-mailem bez kódu přes vývojový server.
 * Volá jen pár koncových bodů Auth API přímo přes fetch (bez knihovny supabase-js).
 */

export interface StoredAuth {
  accessToken: string;
  refreshToken: string;
  /** Konec platnosti přístupového tokenu (ms od 1970). */
  expiresAt: number;
  email: string;
  provider: 'supabase' | 'dev';
}

/** Ostrý provoz: „pohyb.auth.v1“ (klíč i tvar StoredAuth beze změny – přihlášení tam zapisuje i úvodní stránka). */
const KEY = storageKey('auth.v1');
/** Tento prohlížeč si nechal poslat přihlašovací e-mail (e-mail a čas) – odkaz z něj se převezme bez potvrzení. */
const PENDING_KEY = storageKey('auth.pending.v1');
/** O něco déle, než platí odkaz z e-mailu (1 hodina, docs/PROVOZ.md). */
const PENDING_MAX_MS = 2 * 3600_000;
const listeners = new Set<() => void>();
let current: StoredAuth | null = read();
let refreshing: Promise<StoredAuth | null> | null = null;

function read(): StoredAuth | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    return raw ? (JSON.parse(raw) as StoredAuth) : null;
  } catch {
    return null;
  }
}

function write(a: StoredAuth | null): void {
  current = a;
  // nové přihlášení (kód, odkaz, obnova) ruší přihlášení z odkazu, které čekalo na potvrzení
  if (a) awaiting = null;
  try {
    if (a) localStorage.setItem(KEY, JSON.stringify(a));
    else localStorage.removeItem(KEY);
  } catch {
    /* prohlížeč bez úložiště – přihlášení vydrží do zavření stránky */
  }
  listeners.forEach((l) => l());
}

interface PendingLogin {
  email: string;
  at: number;
}

function rememberPendingLogin(email: string): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ email, at: Date.now() } satisfies PendingLogin));
  } catch {
    /* bez úložiště se odkaz z e-mailu jen potvrdí na přihlašovací obrazovce */
  }
}

function clearPendingLogin(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* ignore */
  }
}

/** Žádal tento prohlížeč nedávno (PENDING_MAX_MS) o přihlašovací e-mail právě pro tento e-mail? */
function requestedHere(email: string): boolean {
  if (!email) return false;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PENDING_KEY) : null;
    const p = raw ? (JSON.parse(raw) as Partial<PendingLogin>) : null;
    if (!p || typeof p.email !== 'string' || typeof p.at !== 'number') return false;
    const age = Date.now() - p.at;
    if (age < 0 || age >= PENDING_MAX_MS) {
      clearPendingLogin();
      return false;
    }
    return p.email === email;
  } catch {
    return false;
  }
}

/**
 * Návrat z odkazu v e-mailu (Supabase Auth, implicitní tok): tokeny jsou v adrese za #.
 * Bez vlastního SMTP posílá Supabase výchozí e-mail s odkazem místo kódu – přihlášení pak proběhne
 * kliknutím. Adresa se hned vyčistí; chybu (propadlý odkaz) ukáže přihlašovací obrazovka.
 *
 * Tokeny z adresy může podstrčit kdokoli (odkaz s vlastním účtem – „login CSRF“: oběť by pak zadávala
 * své údaje do cizího účtu). Proto se bez ptaní převezmou jen tehdy, když si tento prohlížeč přihlašovací
 * e-mail pro stejnou adresu sám vyžádal (requestCode) a nepřepnou jiný přihlášený účet. Jinak (cizí odkaz,
 * odkaz z konzole platformy, odkaz otevřený na jiném zařízení) zůstanou jen v paměti a přihlašovací
 * obrazovka se zeptá „Přihlásit se jako …?“.
 */
let redirectError: string | null = null;
/** Přihlášení z odkazu, které čeká na potvrzení (jen v paměti, do úložiště až po potvrzení). */
let awaiting: StoredAuth | null = null;

interface JwtClaims {
  email?: unknown;
  user_metadata?: { has_password?: unknown } | null;
  amr?: { method?: unknown }[] | null;
}

/** Obsah tokenu jen pro zobrazení (e-mail, nápověda k heslu) – ověřuje ho vždy server. */
function jwtClaims(token: string): JwtClaims {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return claims && typeof claims === 'object' ? (claims as JwtClaims) : {};
  } catch {
    return {};
  }
}

function emailFromJwt(token: string): string {
  const { email } = jwtClaims(token);
  return typeof email === 'string' ? email.toLowerCase() : '';
}

function consumeAuthRedirect(): void {
  // testovací verze (data v prohlížeči) přihlášení nemá – tokeny v adrese nechá být
  if (!SERVER_MODE || typeof location === 'undefined' || !location.hash.includes('=')) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const access = params.get('access_token');
  const failed = params.get('error_code') || params.get('error');
  if (!access && !failed) return;
  if (access) {
    const expiresAt = Number(params.get('expires_at')) * 1000 || Date.now() + Number(params.get('expires_in') || 3600) * 1000;
    const incoming: StoredAuth = { accessToken: access, refreshToken: params.get('refresh_token') ?? '', expiresAt, email: emailFromJwt(access), provider: 'supabase' };
    if (requestedHere(incoming.email) && (!current || current.email === incoming.email)) {
      clearPendingLogin();
      write(incoming);
    } else {
      awaiting = incoming;
    }
  } else {
    redirectError =
      failed === 'otp_expired'
        ? 'Odkaz z e-mailu už vypršel nebo byl použitý. Nechte si poslat nový.'
        : 'Přihlášení přes odkaz z e-mailu se nepodařilo. Zkuste to prosím znovu.';
  }
  try {
    history.replaceState(history.state, '', location.pathname + location.search);
  } catch {
    location.hash = '';
  }
}
consumeAuthRedirect();

/** Chyba z návratu přes odkaz v e-mailu (jen jednou). */
export function takeRedirectError(): string | null {
  const e = redirectError;
  redirectError = null;
  return e;
}

/** Přihlášení z odkazu čekající na potvrzení: e-mail z odkazu a kdo je přihlášený teď (null = nikdo). */
export function pendingRedirectLogin(): { email: string; current: string | null } | null {
  return awaiting ? { email: awaiting.email, current: current?.email ?? null } : null;
}

/** Uživatel přihlášení z odkazu potvrdil. */
export function confirmRedirectLogin(): void {
  const a = awaiting;
  if (!a) return;
  clearPendingLogin();
  write(a);
}

/** Uživatel přihlášení z odkazu odmítl: tokeny se zahodí, dosavadní přihlášení (je-li) zůstává. */
export function cancelRedirectLogin(): void {
  if (!awaiting) return;
  awaiting = null;
  listeners.forEach((l) => l());
}

// přihlášení / odhlášení v jiné záložce
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      current = read();
      listeners.forEach((l) => l());
    }
  });
}

export function getAuth(): StoredAuth | null {
  return current;
}

export function subscribeAuth(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export class AuthError extends Error {
  /** Kód chyby ze Supabase Auth (např. invalid_credentials, weak_password), pokud ho služba poslala. */
  code: string;
  constructor(message: string, code = '') {
    super(message);
    this.code = code;
  }
}

/** Kam se vrátit z odkazu v e-mailu: stejná stránka (provozovna nebo konzole), bez části za # a ?. */
function returnUrl(): string | null {
  if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return null;
  return location.origin + location.pathname;
}

async function authFetch<T>(path: string, body: unknown, bearer?: string, method: 'POST' | 'PUT' = 'POST'): Promise<T> {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) throw new AuthError('Přihlášení není nastavené (chybí adresa Supabase).');
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/auth/v1${path}`, {
      method,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AuthError('Nepodařilo se spojit s přihlašovací službou. Zkontrolujte připojení.');
  }
  const text = await res.text().catch(() => '');
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }
  const data = parsed as T & { error_code?: string };
  if (!res.ok) {
    const code = typeof data.error_code === 'string' ? data.error_code : '';
    if (res.status === 429) throw new AuthError('Příliš mnoho pokusů. Počkejte prosím chvíli a zkuste to znovu.', code || 'rate_limited');
    if (code === 'otp_expired') throw new AuthError('Kód je neplatný nebo vypršel. Nechte si poslat nový.', code);
    throw new AuthError(path.startsWith('/verify') ? 'Kód je neplatný nebo vypršel. Nechte si poslat nový.' : 'Přihlášení se nepodařilo. Zkuste to prosím znovu.', code);
  }
  return data;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at?: number;
  user?: { email?: string };
}

function fromTokens(t: TokenResponse, email: string): StoredAuth {
  const expiresAt = t.expires_at ? t.expires_at * 1000 : Date.now() + t.expires_in * 1000;
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt, email: (t.user?.email ?? email).toLowerCase(), provider: 'supabase' };
}

/** Pošle na e-mail jednorázový přihlašovací kód (nový e-mail = nový účet). */
export async function requestCode(email: string): Promise<void> {
  const normalized = email.trim().toLowerCase();
  const back = returnUrl();
  // odkaz z tohoto e-mailu otevřený v tomto prohlížeči se pak převezme bez potvrzení (consumeAuthRedirect)
  rememberPendingLogin(normalized);
  await authFetch(back ? `/otp?redirect_to=${encodeURIComponent(back)}` : '/otp', { email: normalized, create_user: true });
}

/** Ověří kód z e-mailu a přihlásí. */
export async function verifyCode(email: string, code: string): Promise<void> {
  const normalized = email.trim().toLowerCase();
  const t = await authFetch<TokenResponse>('/verify', { type: 'email', email: normalized, token: code.replace(/\s/g, '') });
  write(fromTokens(t, normalized));
}

/** Přihlášení e-mailem a heslem. */
export async function signInWithPassword(email: string, password: string): Promise<void> {
  const normalized = email.trim().toLowerCase();
  try {
    const t = await authFetch<TokenResponse>('/token?grant_type=password', { email: normalized, password });
    write(fromTokens(t, normalized));
  } catch (e) {
    if (!(e instanceof AuthError) || e.code === 'rate_limited' || e.code === 'over_request_rate_limit') throw e;
    if (e.code === 'email_not_confirmed') throw new AuthError('E-mail ještě není ověřený. Přihlaste se prosím kódem z e-mailu.', e.code);
    if (e.code === 'invalid_credentials' || e.code === 'validation_failed' || e.code === '') throw new AuthError('Nesprávný e-mail nebo heslo.', e.code);
    throw e;
  }
}

/** Nejmenší délka hesla (stejné pravidlo hlídá Supabase Auth; navíc písmena i číslice a ne heslo z úniků dat). */
export const PASSWORD_MIN_LENGTH = 10;

/** Jde nastavit heslo? Jen u přihlášení přes Supabase Auth (ne vývojové přihlášení ani testovací verze). */
export function canUsePassword(): boolean {
  return current?.provider === 'supabase';
}

/** Co heslu chybí (česky), nebo null. Předběžná kontrola kvůli srozumitelné hlášce – pravidla vynucuje Supabase Auth. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Heslo musí mít aspoň ${PASSWORD_MIN_LENGTH} znaků.`;
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) return 'Heslo musí obsahovat písmena i číslice.';
  return null;
}

/** Nastaví nebo změní heslo přihlášeného uživatele. */
export async function setPassword(password: string): Promise<void> {
  const token = await accessToken();
  if (!token || current?.provider !== 'supabase') throw new AuthError('Nejdřív se prosím přihlaste.');
  try {
    await authFetch('/user', { password, data: { has_password: true } }, token, 'PUT');
  } catch (e) {
    if (!(e instanceof AuthError)) throw e;
    if (e.code === 'weak_password') throw new AuthError('Heslo je příliš slabé nebo se objevilo v úniku dat. Zvolte prosím jiné.', e.code);
    if (e.code === 'same_password') throw new AuthError('Nové heslo musí být jiné než to současné.', e.code);
    if (e.code === 'reauthentication_needed')
      throw new AuthError('Kvůli bezpečnosti se prosím odhlaste, přihlaste se znovu kódem z e-mailu a heslo změňte hned potom.', e.code);
    if (e.code === 'rate_limited' || e.code === 'over_request_rate_limit') throw e;
    throw new AuthError('Heslo se nepodařilo uložit. Zkuste to prosím znovu.', e.code);
  }
  rememberPassword(current.email);
}

const PASSWORD_KEY = storageKey('auth.password.v1');

/** Na tomto zařízení už uživatel heslo nastavil (nebo nabídku odložil) – nabídka hesla se neopakuje. */
function rememberPassword(email: string, until = Number.MAX_SAFE_INTEGER): void {
  try {
    const all = JSON.parse(localStorage.getItem(PASSWORD_KEY) || '{}') as Record<string, number>;
    all[email] = until;
    localStorage.setItem(PASSWORD_KEY, JSON.stringify(all));
  } catch {
    /* bez úložiště se nabídka jen zopakuje */
  }
}

/** Odloží nabídku hesla o 30 dní („Teď ne“). */
export function postponePasswordOffer(): void {
  if (current) rememberPassword(current.email, Date.now() + 30 * 24 * 3600_000);
}

/**
 * Nabídnout nastavení hesla? Ano po přihlášení kódem nebo odkazem, dokud účet heslo nemá (podle údajů v tokenu)
 * a uživatel nabídku na tomto zařízení neodložil. Jen nápověda pro rozhraní – nic neověřuje.
 */
export function shouldOfferPassword(): boolean {
  const a = current;
  if (!a || a.provider !== 'supabase') return false;
  const claims = jwtClaims(a.accessToken);
  if (claims.user_metadata?.has_password === true) return false;
  if (Array.isArray(claims.amr) && claims.amr.some((m) => m?.method === 'password')) return false;
  try {
    const all = JSON.parse(localStorage.getItem(PASSWORD_KEY) || '{}') as Record<string, number>;
    const until = all[a.email];
    if (typeof until === 'number' && until > Date.now()) return false;
  } catch {
    /* bez úložiště nabídnout */
  }
  return true;
}

/** Vývojové přihlášení (jen lokální server s VITE_DEV_LOGIN=1). */
export async function devLogin(email: string): Promise<void> {
  if (!DEV_LOGIN) throw new AuthError('Vývojové přihlášení je vypnuté.');
  const res = await fetch(`${API_URL}/dev/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
  if (!res.ok) throw new AuthError('Vývojové přihlášení se nepodařilo.');
  const data = (await res.json()) as { token: string; user: { email: string } };
  write({ accessToken: data.token, refreshToken: '', expiresAt: Date.now() + 12 * 3600_000, email: data.user.email, provider: 'dev' });
}

async function refresh(a: StoredAuth): Promise<StoredAuth | null> {
  if (a.provider !== 'supabase' || !a.refreshToken) return null;
  try {
    const t = await authFetch<TokenResponse>('/token?grant_type=refresh_token', { refresh_token: a.refreshToken });
    const next = fromTokens(t, a.email);
    write(next);
    return next;
  } catch (e) {
    // jiná záložka mohla token mezitím obnovit
    const latest = read();
    if (latest && latest.refreshToken !== a.refreshToken && latest.expiresAt > Date.now() + 30_000) {
      current = latest;
      return latest;
    }
    if (e instanceof AuthError) write(null);
    return null;
  }
}

/** Platný přístupový token (podle potřeby ho obnoví), nebo null = nepřihlášeno. */
export async function accessToken(): Promise<string | null> {
  const a = current;
  if (!a) return null;
  if (a.expiresAt - Date.now() > 60_000) return a.accessToken;
  if (a.provider === 'dev') {
    write(null);
    return null;
  }
  refreshing ??= refresh(a).finally(() => {
    refreshing = null;
  });
  const next = await refreshing;
  return next?.accessToken ?? null;
}

/** Odhlásí (a zneplatní obnovovací token na serveru, pokud to jde). */
export async function signOut(): Promise<void> {
  const a = current;
  // po odhlášení se odkaz ze starší žádosti už nepřevezme sám
  clearPendingLogin();
  write(null);
  if (a?.provider === 'supabase') {
    await authFetch('/logout', {}, a.accessToken).catch(() => undefined);
  }
}

/** Server odmítl token (vypršel nebo byl zneplatněn) – zapomenout přihlášení. */
export function forgetAuth(): void {
  write(null);
}
