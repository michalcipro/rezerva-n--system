import { PGlite } from '@electric-sql/pglite';
import { produce } from 'immer';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CommandResponse, PlatformTenant, SessionInfo, StatePayload } from '../src/api/protocol';
import type { ClinicState, Command, CommandResult, Ctx, Message, PaymentRequest } from '../src/domain/types';
import { checkBookingSlot } from '../src/engine/availability';
import {
  cancelPaymentRequest,
  createBooking,
  createClient,
  createPaymentRequest,
  joinWaitlist,
  markCompleted,
  MAX_CLIENT_PENDING_REQUESTS,
  MAX_CLIENT_REQUESTS_PER_DAY,
  MAX_CLIENT_WAITLIST,
  recordDeliveries,
  rescheduleBooking,
  updateClient,
  updateSettings,
  updateTemplate,
} from '../src/engine/commands';
import { createBaseState } from '../src/engine/defaults';
import { noAutoLink } from '../src/engine/messages';
import { isVsFree, nextVs } from '../src/engine/qr';
import { commandFor } from '../src/engine/registry';
import { addDays, addHours } from '../src/engine/time';
import { createApi, productionBaseState } from '../server/api';
import { devAuth } from '../server/auth';
import { ClinicEngine } from '../server/core/executor';
import { chunksToState, stateToChunkJson } from '../server/core/state';
import { bankJob, deliveryJob } from '../server/cron';
import { renderEmailHtml, type Messenger, type OutgoingEmail } from '../server/providers';
import { MIGRATIONS } from '../server/store/migrations';
import { SUPABASE_ROLES_SQL, createSqlStore } from '../server/store/sql';

/**
 * Regresní testy k bezpečnostnímu auditu serveru (28. 11. 2026): VS a párování plateb, opakované odesílání
 * zpráv, e-maily přes portál, skupinové lekce, peníze a terapeut, čekací listina, propojení účtu, šablony,
 * pohled klienta.
 */

/* ------------------------------------------------------------------ */
/* Engine (bez serveru)                                                */
/* ------------------------------------------------------------------ */

const NOW = '2026-11-16T09:00'; // pondělí
const reception: Ctx = { now: NOW, actor: { role: 'reception', name: 'Recepce' } };
const owner: Ctx = { now: NOW, actor: { role: 'owner', name: 'Majitelka' } };
const therapist: Ctx = { now: NOW, actor: { role: 'therapist', name: 'Marek Kos', therapistId: 't_kos' } };
const asClient = (clientId: string, now = NOW): Ctx => ({ now, actor: { role: 'client', name: 'Klient', clientId } });

interface Ran<R> {
  s: ClinicState;
  r: CommandResult<R>;
}

/** Spustí příkaz nad stavem; při neúspěchu zůstane stav beze změny (jako v ClinicEngine). */
function exec<I, R>(s: ClinicState, cmd: Command<I, R>, input: I, ctx: Ctx): Ran<R> {
  const out: { r: CommandResult<R> } = { r: { ok: false, error: 'nespuštěno' } };
  const next = produce(s, (d) => {
    out.r = cmd(d as ClinicState, input, ctx);
  });
  return { s: out.r.ok ? next : s, r: out.r };
}

function okv<R>(x: Ran<R>): { s: ClinicState; value: R } {
  if (!x.r.ok) throw new Error(x.r.error);
  return { s: x.s, value: x.r.value };
}

const errorOf = (x: Ran<unknown>): string => (x.r.ok ? '' : x.r.error);

/** Ukázkový katalog (skupinové lekce, permanentky) + klientka Eva + účet pro QR platby. */
function base(): { s: ClinicState; eva: string } {
  const c = okv(
    exec(createBaseState('2026-01-01'), createClient, { firstName: 'Eva', lastName: 'Testová', email: 'eva@example.cz', phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } }, reception),
  );
  const s = okv(exec(c.s, updateSettings, { payments: { accountNumber: '19-2000145399/0800' } }, owner)).s;
  return { s, eva: c.value };
}

const request = (id: string, clientId: string, vs: string, extra: Partial<PaymentRequest> = {}): PaymentRequest => ({
  id,
  clientId,
  at: '2026-11-16T08:00',
  createdBy: 'staff',
  amount: 500,
  vs,
  label: 'Dobití kreditu',
  purpose: 'credit_topup',
  status: 'pending',
  dueAt: '2026-11-18T08:00',
  ...extra,
});

describe('variabilní symbol QR plateb', () => {
  it('po 9999 výzvách v měsíci pokračuje dál (10 000, 10 001…) a nikdy se neopakuje', () => {
    const { s, eva } = base();
    // dřív: VS delší než 8 číslic se přehlížely → od 10 000. výzvy v měsíci měly všechny stejný VS 261110000
    const at9999 = produce(s, (d) => {
      d.paymentRequests.push(request('pr_9999', eva, '26119999'));
    });
    expect(nextVs(at9999, '2026-11-20T10:00')).toBe('261110000');
    const at10000 = produce(at9999, (d) => {
      d.paymentRequests.push(request('pr_10000', eva, '261110000'));
    });
    expect(nextVs(at10000, '2026-11-20T10:00')).toBe('261110001');

    // výzvy z portálu přes příkaz: každá další má nový VS
    const one = okv(exec(at9999, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 700 }, asClient(eva)));
    const two = okv(exec(one.s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 900 }, asClient(eva)));
    expect([one.value.vs, two.value.vs]).toEqual(['261110000', '261110001']);
  });

  it('VS zadaný ručně s úvodními nulami (banka je nepočítá) se znovu nepřidělí', () => {
    const { s, eva } = base();
    const manual = produce(s, (d) => {
      d.paymentRequests.push(request('pr_manual', eva, '026110001'));
    });
    expect(isVsFree(manual, '26110001')).toBe(false);
    expect(nextVs(manual, '2026-11-20T10:00')).toBe('26110002');
  });
});

describe('QR výzvy z portálu: znovupoužití a limity', () => {
  it('stejná čekající výzva se použije znovu, nejvýš 3 čekající, po zrušení zase jde', () => {
    let { s, eva } = base();
    const first = okv(exec(s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 500 }, asClient(eva)));
    const again = exec(first.s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 500 }, asClient(eva));
    expect(again.r).toMatchObject({ ok: true, value: first.value, notices: ['Platební výzva už existuje.'] });
    s = first.s;
    // jedna výzva = jeden e-mail; stejná výzva podruhé e-mail neposílá
    expect(again.s.messages.filter((m) => m.kind === 'manual')).toHaveLength(1);
    const pkg = okv(exec(s, createPaymentRequest, { clientId: eva, purpose: 'package', packageTemplateId: 'pt_fyzio10' }, asClient(eva)));
    s = okv(exec(pkg.s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 600 }, asClient(eva))).s;
    expect(s.paymentRequests.filter((r) => r.status === 'pending')).toHaveLength(MAX_CLIENT_PENDING_REQUESTS);
    const fourth = exec(s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 700 }, asClient(eva));
    expect(errorOf(fourth)).toMatch(/^Máte 3\s+nezaplacené QR platby\./);
    // personál limit nemá
    expect(exec(s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 700 }, reception).r.ok).toBe(true);
    // po zrušení jedné jde založit další
    s = okv(exec(s, cancelPaymentRequest, { requestId: pkg.value.requestId }, asClient(eva))).s;
    expect(exec(s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 700 }, asClient(eva)).r.ok).toBe(true);
  });

  it('za 24 hodin nejvýš 10 výzev, i když je klient průběžně ruší', () => {
    let { s, eva } = base();
    for (let i = 0; i < MAX_CLIENT_REQUESTS_PER_DAY; i++) {
      const r = okv(exec(s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 100 + i }, asClient(eva)));
      s = okv(exec(r.s, cancelPaymentRequest, { requestId: r.value.requestId }, asClient(eva))).s;
    }
    expect(errorOf(exec(s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 999 }, asClient(eva)))).toContain('příliš mnoho QR plateb');
    // o den později zase jde
    expect(exec(s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 999 }, asClient(eva, addHours(NOW, 25))).r.ok).toBe(true);
  });

  it('před spuštěním online rezervací QR výzvu založí jen personál', () => {
    const { s, eva } = base();
    const closed = produce(s, (d) => {
      d.settings.bookingRules.onlineOpen = false;
    });
    expect(errorOf(exec(closed, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 500 }, asClient(eva)))).toContain('Online rezervace připravujeme');
    expect(exec(closed, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 500 }, reception).r.ok).toBe(true);
  });
});

describe('zápis doručení zpráv', () => {
  it('výsledek se zapíše k čekající zprávě, ne k už odeslané se stejným ID', () => {
    const { s, eva } = base();
    const msg = (status: Message['status']): Message => ({ id: 'm_dup', clientId: eva, channel: 'email', kind: 'manual', subject: 'S', body: 'B', at: NOW, status });
    const dup = produce(s, (d) => {
      d.messages.push({ ...msg('sent'), attempts: 1, sentAt: '2026-10-01T09:00' }, msg('queued'));
    });
    const r = okv(exec(dup, recordDeliveries, { results: [{ messageId: 'm_dup', ok: true }] }, owner));
    expect(r.s.messages.filter((m) => m.id === 'm_dup').map((m) => [m.status, m.attempts ?? 0])).toEqual([
      ['sent', 1],
      ['sent', 1],
    ]);
  });
});

describe('e-maily: text od klienta není odkaz', () => {
  it('jméno „https://…“ se v HTML e-mailu neproklikne, odkaz ze šablony ano', () => {
    let { s, eva } = base();
    s = okv(exec(s, updateClient, { clientId: eva, patch: { firstName: 'https://evil.example/login' } }, asClient(eva))).s;
    s = okv(
      exec(s, updateTemplate, { key: 'booking_confirmation', patch: { body: 'Dobrý den, [jméno] [příjmení],\nstorno: https://studio.example/storno' } }, owner),
    ).s;
    const booked = okv(exec(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-18T10:00', payment: { method: 'onsite' } }, reception));
    const paid = okv(exec(booked.s, createPaymentRequest, { clientId: eva, purpose: 'credit_topup', amount: 500 }, asClient(eva)));
    const mails = paid.s.messages.filter((m) => m.clientId === eva && m.channel === 'email');
    expect(mails.map((m) => m.kind).sort()).toEqual(['booking_confirmation', 'manual']);
    for (const m of mails) {
      const html = renderEmailHtml({ clinicName: 'Klinika', subject: m.subject, body: m.body });
      expect(html).not.toContain('href="https://evil.example');
      // jméno zůstane čitelné (neviditelné mezery jen oddělí znaky odkazu)
      expect(m.body.replace(/\u200b/g, '')).toContain('https://evil.example/login');
    }
    const confirmation = renderEmailHtml({ clinicName: 'Klinika', subject: 'S', body: mails.find((m) => m.kind === 'booking_confirmation')!.body });
    expect(confirmation).toContain('href="https://studio.example/storno"');
    expect(noAutoLink('Ing. Jan')).toBe('Ing\u200b. Jan');
  });
});

describe('skupinové lekce', () => {
  /** Eva na Kruhovém tréninku ve čtvrtek 19. 11. 7:00 (Kruhový trénink 290 Kč, Zdravá záda 320 Kč). */
  function inGroup(): { s: ClinicState; eva: string; bookingId: string } {
    const { s, eva } = base();
    const b = okv(exec(s, createBooking, { clientId: eva, serviceId: 's_g_kruhovy', therapistId: 't_kos', start: '2026-11-19T07:00', sessionId: 'g_kruh_ct@2026-11-19', payment: { method: 'onsite' } }, asClient(eva)));
    return { s: b.s, eva, bookingId: b.value };
  }

  it('termín lekce musí patřit službě rezervace (rezervace, kontrola termínu, přesun)', () => {
    const { s, eva, bookingId } = inGroup();
    // dřív prošlo: levná služba + termín jiné (dražší) lekce
    const cross = exec(s, createBooking, { clientId: eva, serviceId: 's_g_kruhovy', therapistId: 't_kos', start: '2026-11-18T12:00', sessionId: 'g_zada_st@2026-11-18', payment: { method: 'onsite' } }, asClient(eva));
    expect(errorOf(cross)).toBe('Vyberte termín lekce.');
    expect(exec(s, createBooking, { clientId: eva, serviceId: 's_g_kruhovy', therapistId: 't_kos', start: '2026-11-18T12:00', sessionId: 'g_zada_st@2026-11-18', payment: { method: 'onsite' } }, reception).r.ok).toBe(false);
    const check = checkBookingSlot(s, { serviceId: 's_g_kruhovy', therapistId: 't_kos', start: '2026-11-18T12:00', clientId: eva, now: NOW, mode: 'client', sessionId: 'g_zada_st@2026-11-18' });
    expect(check).toMatchObject({ ok: false, errors: ['Termín lekce neexistuje.'] });
    expect(errorOf(exec(s, rescheduleBooking, { bookingId, start: '2026-11-18T12:00', sessionId: 'g_zada_st@2026-11-18' }, asClient(eva)))).toBe('Vyberte termín lekce.');
  });

  it('přesun lekce jen na jiný termín téže lekce; čas, lektor a místnost jsou z termínu', () => {
    const { s, eva, bookingId } = inGroup();
    // dřív: přesun bez termínu lekce změnil jen čas a místo na lekci zůstalo (pak „neproběhla“ a šla zrušit zdarma)
    expect(errorOf(exec(s, rescheduleBooking, { bookingId, start: '2026-12-10T10:00' }, asClient(eva)))).toBe('Vyberte termín lekce.');
    expect(errorOf(exec(s, rescheduleBooking, { bookingId, start: '2026-12-10T10:00' }, reception))).toBe('Vyberte termín lekce.');
    const moved = okv(exec(s, rescheduleBooking, { bookingId, start: '2026-12-10T10:00', sessionId: 'g_kruh_ut@2026-11-24' }, asClient(eva)));
    expect(moved.s.bookings.find((b) => b.id === bookingId)).toMatchObject({ sessionId: 'g_kruh_ut@2026-11-24', start: '2026-11-24T07:00', end: '2026-11-24T08:00', therapistId: 't_kos', roomId: 'r_sal' });
  });
});

describe('peníze: terapeut ne', () => {
  it('platby, kredit a permanentky jen majitel, recepce a klient sám za sebe', () => {
    for (const name of ['topUpCredit', 'receiveQrPayment', 'settleBooking', 'payFee', 'sellPackage', 'createPaymentRequest', 'cancelPaymentRequest', 'withdrawFromPackage', 'adjustCredit', 'confirmPaymentRequest'])
      expect([name, commandFor(name, 'therapist')]).toEqual([name, 'forbidden']);
    for (const name of ['topUpCredit', 'receiveQrPayment', 'settleBooking', 'payFee', 'sellPackage']) expect(commandFor(name, 'reception')).not.toBe('forbidden');
    for (const name of ['topUpCredit', 'sellPackage', 'createPaymentRequest', 'cancelPaymentRequest', 'notifyPaymentSent', 'withdrawFromPackage']) expect(commandFor(name, 'client')).not.toBe('forbidden');
    // docházka terapeutovi zůstává
    expect(commandFor('markCompleted', 'therapist')).not.toBe('forbidden');
    expect(commandFor('markNoShow', 'therapist')).not.toBe('forbidden');
  });

  it('terapeut zapíše, že termín proběhl, ale ne platbu', () => {
    const { s, eva } = base();
    const b = okv(exec(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-16T07:00', payment: { method: 'onsite' }, override: true }, reception));
    expect(errorOf(exec(b.s, markCompleted, { bookingId: b.value, settleWith: 'cash' }, therapist))).toContain('Platbu zapisuje recepce');
    const done = okv(exec(b.s, markCompleted, { bookingId: b.value, settleWith: null }, therapist));
    expect(done.s.bookings.find((x) => x.id === b.value)).toMatchObject({ status: 'completed', payment: { paid: false } });
    expect(exec(b.s, markCompleted, { bookingId: b.value, settleWith: 'cash' }, reception).r.ok).toBe(true);
  });
});

describe('čekací listina z portálu', () => {
  it('nejvýš 10 aktivních přihlášek a jen v horizontu online rezervací', () => {
    let { s, eva } = base();
    const horizon = s.settings.bookingRules.horizonDays;
    const join = (dateFrom: string, ctx: Ctx = asClient(eva)) => exec(s, joinWaitlist, { clientId: eva, serviceId: 's_fyzio45', therapistId: null, dateFrom }, ctx);
    expect(errorOf(join(addDays('2026-11-16', horizon + 1)))).toContain('dopředu');
    expect(join(addDays('2026-11-16', horizon)).r.ok).toBe(true);
    for (let i = 0; i < MAX_CLIENT_WAITLIST; i++) s = okv(join(addDays('2026-11-17', i))).s;
    expect(errorOf(join('2026-12-20'))).toContain(`nejvýše ${MAX_CLIENT_WAITLIST} přihlášek`);
    // personál (recepce zapisuje po telefonu) limit nemá
    expect(join(addDays('2026-11-16', horizon + 30), reception).r.ok).toBe(true);
  });
});

describe('šablony zpráv: tvar změny', () => {
  it('kanály jen jako seznam známých kanálů, texty jako text, žádná jiná pole', () => {
    const { s } = base();
    const upd = (patch: unknown) => exec(s, updateTemplate, { key: 'booking_confirmation', patch } as never, reception);
    // dřív prošlo a rozbilo odesílání všech potvrzení („channels.filter is not a function“)
    expect(upd({ channels: 'email' }).r.ok).toBe(false);
    expect(upd({ channels: ['email', 'fax'] }).r.ok).toBe(false);
    expect(upd({ channels: ['email', 'email'] }).r.ok).toBe(false);
    expect(upd({ enabled: 'ano' }).r.ok).toBe(false);
    expect(upd({ key: 'reminder' }).r.ok).toBe(false);
    expect(upd({ body: 42 }).r.ok).toBe(false);
    expect(upd({ subject: 'x'.repeat(301) }).r.ok).toBe(false);
    expect(upd({ toString: 'x' }).r.ok).toBe(false);
    expect(upd({ enabled: false }).r.ok).toBe(true);
    expect(upd({ subject: 'Potvrzení', body: 'Text [jméno]', smsBody: '', channels: ['email'] }).r.ok).toBe(true);
    // odmítnutá změna šablonu nezmění (rozbitá šablona by zastavila i rezervace)
    const before = s.templates.find((t) => t.key === 'booking_confirmation')!;
    expect(upd({ channels: 'email' }).s.templates.find((t) => t.key === 'booking_confirmation')).toEqual(before);
  });
});

/* ------------------------------------------------------------------ */
/* Server: API a automatika nad PGlite                                 */
/* ------------------------------------------------------------------ */

const CRON = 'cron-secret-for-security-tests-01';
const CLOCK = new Date('2026-11-17T08:00:00Z'); // út 17. 11. 2026 9:00 v Praze
const A = 'bezpecnost-a';
const B = 'bezpecnost-b';

describe('server: API', () => {
  let handle: (req: Request) => Promise<Response>;
  let auth: ReturnType<typeof devAuth>;
  const tokens: Record<string, string> = {};
  const mails: OutgoingEmail[] = [];
  let n = 0;
  const messenger: Messenger = {
    async sendEmail(m) {
      mails.push(m);
      return { ok: true, providerId: `m${mails.length}` };
    },
    async sendSms() {
      return { ok: false, error: 'SMS se neposílají.' };
    },
  };

  async function call<T = unknown>(method: string, path: string, opts: { as?: string; body?: unknown; tenant?: string | null; headers?: Record<string, string> } = {}): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = { 'content-type': 'application/json', ...opts.headers };
    const tenant = opts.tenant === undefined ? A : opts.tenant;
    if (tenant) headers['x-tenant'] = tenant;
    if (opts.as) headers.authorization = `Bearer ${tokens[opts.as]}`;
    const res = await handle(new Request(`http://localhost/api${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }));
    return { status: res.status, body: (await res.json()) as T };
  }
  /** ID akce ve tvaru z prohlížeče (čas v base36 podle hodin testu + 8 znaků). */
  const cid = (): string => `${CLOCK.getTime().toString(36)}-${String(++n).padStart(8, '0')}`;
  const cmd = (as: string, name: string, input: unknown, tenant = A) => call<CommandResponse>('POST', '/command', { as, body: { name, input, commandId: cid() }, tenant });
  const cron = () => call<{ clinics: Record<string, unknown>[] }>('POST', '/cron', { tenant: null, headers: { 'x-cron-secret': CRON } });

  async function staffState(as: string, tenant = A): Promise<ClinicState> {
    const r = await call<StatePayload>('GET', '/state', { as, tenant });
    if (r.body.kind !== 'chunks') throw new Error('čekal jsem části stavu');
    return chunksToState(new Map(r.body.chunks.map((c) => [c.key, c.data])))!;
  }
  async function clientView(as: string, tenant = A): Promise<ClinicState> {
    const r = await call<StatePayload>('GET', '/state', { as, tenant });
    if (r.body.kind !== 'client') throw new Error('čekal jsem pohled klienta');
    return r.body.state;
  }
  const register = (as: string, firstName: string, tenant = A) =>
    call<SessionInfo>('POST', '/register', { as, tenant, body: { firstName, lastName: 'Testová', phone: '', consents: { gdpr: true } } });

  beforeAll(async () => {
    const db = new PGlite();
    await db.exec(SUPABASE_ROLES_SQL);
    for (const m of MIGRATIONS) await db.exec(m);
    const store = createSqlStore((sql, params) => db.query(sql, params));
    auth = devAuth('vyvojovy-klic-pro-bezpecnostni-testy');
    handle = createApi({
      store,
      auth,
      devAuth: auth,
      clock: () => CLOCK,
      cronSecret: CRON,
      platformAdmins: ['platforma@example.cz'],
      cronJobs: [deliveryJob({ messenger })],
      log: () => undefined,
    });
    for (const [name, email] of Object.entries({
      platforma: 'platforma@example.cz',
      owner: 'majitelka@example.cz',
      ownerB: 'majitel-b@example.cz',
      terapeut: 'terapeut@example.cz',
      mallory: 'mallory@example.cz',
      victim: 'victim@example.cz',
      mallory2: 'mallory2@example.cz',
      victim2: 'victim2@example.cz',
      eva: 'eva@example.cz',
      evaNova: 'eva.nova@example.cz',
      pavel: 'pavel@example.cz',
    }))
      tokens[name] = (await auth.issue(email)).token;
    for (const [slug, email] of [
      [A, 'majitelka@example.cz'],
      [B, 'majitel-b@example.cz'],
    ]) {
      const r = await call<PlatformTenant>('POST', '/platform/tenants', {
        as: 'platforma',
        tenant: null,
        body: { name: 'Studio ' + slug, slug, preset: 'fyzio', ownerName: 'Majitel', ownerEmail: email, plan: 'lifetime', validUntil: null },
      });
      expect(r.status).toBe(200);
    }
    // A: spuštěné online rezervace; B: jen účet pro QR platby (před spuštěním)
    expect(
      (
        await cmd('owner', 'updateSettings', {
          senderEmail: 'recepce@studio.example',
          business: { legalName: 'Studio s.r.o.', legalForm: 'company', ico: '12345679', registeredAddress: { street: 'Ukázková 299/12', city: 'Brno', zip: '602 00' } },
          payments: { accountNumber: '19-2000145399/0800' },
          legal: { terms: '# Obchodní podmínky\n\nText.', privacy: '# Zpracování údajů\n\nText.' },
        })
      ).body.ok,
    ).toBe(true);
    expect((await cmd('owner', 'updateSettings', { bookingRules: { onlineOpen: true } })).body.ok).toBe(true);
    expect((await cmd('ownerB', 'updateSettings', { payments: { accountNumber: '19-2000145399/0800' } }, B)).body.ok).toBe(true);
  }, 60_000);

  it('klient si e-mail karty nezmění (personál ano)', async () => {
    expect((await register('eva', 'Eva')).status).toBe(200);
    const me = (await clientView('eva')).clients[0];
    const change = await cmd('eva', 'updateClient', { clientId: me.id, patch: { email: 'cizi@example.cz' } });
    expect(change.body).toMatchObject({ ok: false, error: expect.stringContaining('E-mail změníme na požádání') });
    // stejný e-mail (starší verze portálu ho posílá s ostatními údaji) projde
    expect((await cmd('eva', 'updateClient', { clientId: me.id, patch: { email: 'eva@example.cz', phone: '777 000 111' } })).body.ok).toBe(true);
    expect((await cmd('owner', 'updateClient', { clientId: me.id, patch: { email: 'eva.nova@example.cz' } })).body.ok).toBe(true);
    expect((await staffState('owner')).clients.find((c) => c.id === me.id)!.email).toBe('eva.nova@example.cz');
    // staré přihlášení ke kartě s novým e-mailem už nepatří; nová adresa se připojí sama (audit 28. 11. 2026)
    expect((await call<StatePayload>('GET', '/state', { as: 'eva' })).status).toBe(403);
    expect((await call<SessionInfo>('GET', '/session', { as: 'evaNova' })).body).toMatchObject({ role: 'client', clientId: me.id });
    expect((await clientView('evaNova')).clients[0].id).toBe(me.id);
  });

  it('před spuštěním online rezervací klient QR platbu nezaloží', async () => {
    expect((await register('pavel', 'Pavel', B)).status).toBe(200);
    const me = (await clientView('pavel', B)).clients[0];
    const r = await cmd('pavel', 'createPaymentRequest', { clientId: me.id, purpose: 'credit_topup', amount: 500 }, B);
    expect(r.body).toMatchObject({ ok: false, error: expect.stringContaining('Online rezervace připravujeme') });
    expect((await staffState('ownerB', B)).paymentRequests).toEqual([]);
  });

  it('jméno od klienta v e-mailu není klikací odkaz (doručení přes automatiku)', async () => {
    expect((await register('mallory', 'https://evil.example/overit-ucet')).status).toBe(200);
    const me = (await clientView('mallory')).clients[0];
    expect((await cmd('mallory', 'createPaymentRequest', { clientId: me.id, purpose: 'credit_topup', amount: 500 })).body.ok).toBe(true);
    const before = mails.length;
    expect((await cron()).status).toBe(200);
    const sent = mails.slice(before).filter((m) => m.to === 'mallory@example.cz');
    expect(sent).toHaveLength(1);
    expect(sent[0].html).not.toContain('href="https://evil.example');
    expect(sent[0].text.replace(/\u200b/g, '')).toContain('Dobrý den, https://evil.example/overit-ucet,');
  });

  it('terapeut: platby a kredit nesmí (403), docházku bez platby ano', async () => {
    const st = await staffState('owner');
    const add = await call('POST', '/members', { as: 'owner', body: { email: 'terapeut@example.cz', role: 'therapist', displayName: 'Terapeut', therapistId: st.therapists[0].id } });
    expect(add.status).toBe(200);
    const eva = st.clients.find((c) => c.firstName === 'Eva')!;
    const svc = st.services.find((x) => x.kind !== 'group' && x.active)!;
    const past = await cmd('owner', 'createBooking', { clientId: eva.id, serviceId: svc.id, therapistId: st.therapists[0].id, start: '2026-11-16T10:00', payment: { method: 'onsite' }, override: true });
    expect(past.body.ok).toBe(true);
    const bookingId = String((past.body as { value: string }).value);
    expect((await cmd('terapeut', 'topUpCredit', { clientId: eva.id, amount: 100000, method: 'cash' })).status).toBe(403);
    expect((await cmd('terapeut', 'receiveQrPayment', { clientId: eva.id, purpose: 'credit_topup', amount: 100000 })).status).toBe(403);
    expect((await cmd('terapeut', 'settleBooking', { bookingId, method: 'cash' })).status).toBe(403);
    expect((await cmd('terapeut', 'sellPackage', { clientId: eva.id, templateId: 'x', paidBy: 'cash' })).status).toBe(403);
    expect((await cmd('terapeut', 'markCompleted', { bookingId, settleWith: 'cash' })).body).toMatchObject({ ok: false });
    expect((await cmd('terapeut', 'markCompleted', { bookingId, settleWith: null })).body.ok).toBe(true);
    const after = (await staffState('owner')).bookings.find((b) => b.id === bookingId)!;
    expect(after).toMatchObject({ status: 'completed', payment: { paid: false } });
  });

  it('propojení podle e-mailu přeskočí kartu, kterou už má jiné přihlášení', async () => {
    // karta s cizím e-mailem (zapsala ho recepce omylem) dřív zablokovala propojení i registraci (409)
    expect((await register('mallory2', 'Mallory')).status).toBe(200);
    const m2 = (await clientView('mallory2')).clients[0];
    expect((await cmd('owner', 'updateClient', { clientId: m2.id, patch: { email: 'victim@example.cz' } })).body.ok).toBe(true);
    const s = await call<SessionInfo>('GET', '/session', { as: 'victim' });
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ role: null, needsRegistration: true });
    const reg = await register('victim', 'Viktorie');
    expect(reg.status).toBe(200);
    expect(reg.body.role).toBe('client');
    expect(reg.body.clientId).not.toBe(m2.id);

    // starší propojená karta a novější volná se stejným e-mailem → propojí se volná
    const taken = (await staffState('owner')).clients.find((c) => c.id === m2.id)!;
    expect((await cmd('owner', 'updateClient', { clientId: taken.id, patch: { email: 'victim2@example.cz' } })).body.ok).toBe(true);
    const free = await cmd('owner', 'createClient', { firstName: 'Vera', lastName: 'Druhá', email: 'victim2@example.cz', phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } });
    expect(free.body.ok).toBe(true);
    const s2 = await call<SessionInfo>('GET', '/session', { as: 'victim2' });
    expect(s2.body).toMatchObject({ role: 'client', clientId: (free.body as { value: string }).value });
  });

  it('klient ve svém pohledu nevidí štítky ani interní značky své karty (portál je nepotřebuje)', async () => {
    const st = await staffState('owner');
    const eva = st.clients.find((c) => c.firstName === 'Eva')!;
    expect((await cmd('owner', 'updateClient', { clientId: eva.id, patch: { tags: ['Neplatič', 'VIP'], internalNote: 'Pozor na…' } })).body.ok).toBe(true);
    expect((await staffState('owner')).clients.find((c) => c.id === eva.id)!.tags).toEqual(['Neplatič', 'VIP']);
    const own = (await clientView('evaNova')).clients[0];
    expect(own).toMatchObject({ id: eva.id, tags: [], internalNote: '', notes: [] });
    expect(own).not.toHaveProperty('demo');
    expect(own).not.toHaveProperty('reactivationSentAt');
    expect(own).not.toHaveProperty('birthdaySentAt');
  });
});

describe('server: automatika nad zdvojenými záznamy', () => {
  const OWNER = '00000000-0000-4000-8000-0000000000f2';

  async function setup(mutate: (s: ClinicState, clients: string[]) => void): Promise<{ handle: (j: Parameters<typeof createApi>[0]['cronJobs']) => (r: Request) => Promise<Response>; engine: ClinicEngine; clinicId: string; clients: string[] }> {
    const db = new PGlite();
    await db.exec(SUPABASE_ROLES_SQL);
    for (const m of MIGRATIONS) await db.exec(m);
    const store = createSqlStore((sql, params) => db.query(sql, params));
    let s = productionBaseState('Klinika Test', '2026-11-01');
    s = produce(s, (d) => {
      d.settings.payments = { ...d.settings.payments, accountNumber: '19-2000145399/0800' };
    });
    const clients: string[] = [];
    for (const email of ['eva@example.cz', 'jana@example.cz']) {
      const c = okv(exec(s, createClient, { firstName: 'Klientka', lastName: email, email, phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } }, reception));
      s = c.s;
      clients.push(c.value);
    }
    s = produce(s, (d) => mutate(d as ClinicState, clients));
    const chunks = [...stateToChunkJson(s)].map(([key, data]) => ({ key, data: JSON.parse(data) as unknown }));
    const clinicId = await store.createClinic('Klinika Test', OWNER, 'Majitelka', chunks, 'majitelka@example.cz');
    const engine = new ClinicEngine(store);
    const handle = (cronJobs: Parameters<typeof createApi>[0]['cronJobs']) =>
      createApi({ store, engine, auth: devAuth('vyvojovy-klic-pro-bezpecnostni-testy'), clock: () => CLOCK, cronSecret: CRON, cronJobs, log: () => undefined });
    return { handle, engine, clinicId, clients };
  }

  const runCron = (h: (r: Request) => Promise<Response>) =>
    h(new Request('http://localhost/api/cron', { method: 'POST', headers: { 'x-cron-secret': CRON } })).then((r) => r.json() as Promise<{ clinics: Record<string, unknown>[] }>);

  it('zpráva se stejným ID jako už odeslaná odejde jen jednou (žádné nekonečné odesílání)', async () => {
    const { handle, engine, clinicId } = await setup((d, [eva]) => {
      const msg = { id: 'm_dvojce', clientId: eva, channel: 'email' as const, kind: 'manual' as const, subject: 'Zpráva', body: 'Text', at: '2026-11-17T08:00' };
      d.messages.push({ ...msg, status: 'sent', sentAt: '2026-10-01T09:00', attempts: 1, at: '2026-10-01T09:00' }, { ...msg, status: 'queued' });
    });
    const sent: OutgoingEmail[] = [];
    const messenger: Messenger = {
      async sendEmail(m) {
        sent.push(m);
        return { ok: true, providerId: 'x' };
      },
      async sendSms() {
        return { ok: false, error: 'ne' };
      },
    };
    const h = handle([deliveryJob({ messenger })]);
    await runCron(h);
    await runCron(h);
    await runCron(h);
    expect(sent).toHaveLength(1);
    const s = (await engine.current(clinicId))!.state;
    expect(s.messages.filter((m) => m.id === 'm_dvojce').map((m) => m.status)).toEqual(['sent', 'sent']);
  });

  it('stejný VS u dvou čekajících výzev se z banky nepáruje automaticky', async () => {
    const { handle, engine, clinicId } = await setup((d, [eva, jana]) => {
      d.paymentRequests.push(request('pr_eva', eva, '26110042', { amount: 650, at: '2026-11-16T08:00' }), request('pr_jana', jana, '26110042', { amount: 650, at: '2026-11-17T08:00' }));
    });
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          accountStatement: {
            info: { currency: 'CZK' },
            transactionList: { transaction: [{ column22: { value: 900001 }, column0: { value: '2026-11-17+0100' }, column1: { value: 650 }, column14: { value: 'CZK' }, column5: { value: '26110042' } }] },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const report = await runCron(handle([bankJob({ tokenFor: async () => 'tajny-token-fio', fetchImpl })]));
    expect(report.clinics[0].bank).toMatchObject({ imported: 1, paired: 0, unassigned: 1 });
    const s = (await engine.current(clinicId))!.state;
    expect(s.paymentRequests.map((r) => r.status)).toEqual(['pending', 'pending']);
    // platbu přiřadí recepce – ví, proč čeká
    expect(s.bankPayments[0]).toMatchObject({ status: 'unassigned' });
    expect(s.bankPayments[0].note).toMatch(/víc otevřených výzev/);
  });
});
