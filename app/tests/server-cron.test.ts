import { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor, ClinicState } from '../src/domain/types';
import { SMS_OFF_REASON } from '../src/engine/channels';
import { createBooking, createClient, saveCampaign, sendCampaign, updateSettings } from '../src/engine/commands';
import { DEMO_ACCOUNT } from '../src/engine/defaults';
import { createApi, productionBaseState } from '../server/api';
import { devAuth } from '../server/auth';
import { ClinicEngine } from '../server/core/executor';
import { stateToChunkJson } from '../server/core/state';
import { bankJob, bankWindowStart, deliveryJob } from '../server/cron';
import type { Messenger, OutgoingEmail, OutgoingSms, SendResult } from '../server/providers';
import { MIGRATIONS } from '../server/store/migrations';
import { SUPABASE_ROLES_SQL, createSqlStore } from '../server/store/sql';
import type { StateStore } from '../server/store/types';


const CRON = 'cron-secret-for-tests-0002';
const UNSUB = 'unsubscribe-secret-for-tests';
const OWNER = '00000000-0000-4000-8000-0000000000f1';
const NOW = '2026-11-17T09:00';
const CLOCK = new Date('2026-11-17T08:00:00Z');
const reception: Actor = { role: 'reception', name: 'Recepce' };

interface Sent {
  emails: OutgoingEmail[];
  sms: OutgoingSms[];
}

function fakeMessenger(result: (kind: 'email' | 'sms') => SendResult = () => ({ ok: true, providerId: 'x' })): Messenger & { sent: Sent } {
  const sent: Sent = { emails: [], sms: [] };
  return {
    sent,
    async sendEmail(m) {
      sent.emails.push(m);
      return result('email');
    },
    async sendSms(m) {
      sent.sms.push(m);
      return result('sms');
    },
  };
}

function fioStatement(txs: { id: number; date: string; amount: number; vs?: string; message?: string; counterName?: string }[]): Response {
  const body = {
    accountStatement: {
      info: { accountId: '1234567020', bankId: '2010', currency: 'CZK' },
      transactionList: {
        transaction: txs.map((t) => ({
          column22: { value: t.id, name: 'ID pohybu', id: 22 },
          column0: { value: `${t.date}+0100`, name: 'Datum', id: 0 },
          column1: { value: t.amount, name: 'Objem', id: 1 },
          column14: { value: 'CZK', name: 'Měna', id: 14 },
          column5: t.vs ? { value: t.vs, name: 'VS', id: 5 } : null,
          column16: t.message ? { value: t.message, name: 'Zpráva pro příjemce', id: 16 } : null,
          column10: t.counterName ? { value: t.counterName, name: 'Název protiúčtu', id: 10 } : null,
        })),
      },
    },
  };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

let db: PGlite;
let store: StateStore;
let engine: ClinicEngine;
let clinicId: string;

async function setup(): Promise<void> {
  db = new PGlite();
  await db.exec(SUPABASE_ROLES_SQL);
  for (const m of MIGRATIONS) await db.exec(m);
  store = createSqlStore((sql, params) => db.query(sql, params));
  const base: ClinicState = productionBaseState('Klinika Test', '2026-11-01');
  base.settings.senderEmail = 'recepce@klinika.example';
  base.settings.payments = { ...base.settings.payments, qrEnabled: true, accountNumber: DEMO_ACCOUNT.accountNumber, iban: DEMO_ACCOUNT.iban };
  const chunks = [...stateToChunkJson(base)].map(([key, data]) => ({ key, data: JSON.parse(data) as unknown }));
  clinicId = await store.createClinic('Klinika Test', OWNER, 'Majitelka', chunks, 'majitelka@example.cz');
  engine = new ClinicEngine(store);
}

async function run<I, R>(cmd: (d: ClinicState, i: I, c: { now: string; actor: Actor }) => { ok: boolean }, input: I, id: string): Promise<R> {
  const r = await engine.execute(clinicId, cmd as never, input, { actor: reception, now: NOW, commandId: id });
  if (!r.ok) throw new Error(r.error);
  return r.value as R;
}

/** SMS čekající ve frontě, jak ji zanechala starší verze (dnešní engine SMS nezařazuje). */
function queueLegacySms(d: ClinicState, input: { clientId: string }): { ok: true; value: undefined; notices: string[] } {
  d.messages.push({ id: 'm_starsi_sms', clientId: input.clientId, channel: 'sms', kind: 'reminder', subject: '', body: 'Klinika Test: připomínáme termín.', at: NOW, status: 'queued' });
  return { ok: true, value: undefined, notices: [] };
}

async function client(email: string, sms = true): Promise<string> {
  return run<unknown, string>(
    createClient as never,
    { firstName: 'Eva', lastName: 'Testová', email, phone: '777 123 456', consents: { gdpr: true, health: false, marketingEmail: true, sms } },
    `cl-${email.replace(/[^a-z0-9]/g, '')}`.slice(0, 40),
  );
}

function api(jobs: Parameters<typeof createApi>[0]['cronJobs']) {
  return createApi({ store, engine, auth: devAuth('vyvojovy-klic-pro-testy-0002'), clock: () => CLOCK, cronSecret: CRON, unsubscribeSecret: UNSUB, cronJobs: jobs, log: () => undefined });
}

const cron = (handle: (r: Request) => Promise<Response>) =>
  handle(new Request('http://localhost/api/cron', { method: 'POST', headers: { 'x-cron-secret': CRON } })).then((r) => r.json() as Promise<Record<string, unknown>>);

beforeEach(setup, 60_000);

describe('automatika: odeslání zpráv', () => {
  it('odešle potvrzení rezervace a zapíše ho jako odeslané', async () => {
    const id = await client('eva@example.cz');
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'onsite' } }, 'book000001');
    const queued = (await engine.current(clinicId))!.state.messages.filter((m) => m.status === 'queued');
    expect(queued.length).toBeGreaterThan(0);

    const messenger = fakeMessenger();
    const report = await cron(api([deliveryJob({ messenger })]));
    expect(report.ok).toBe(true);
    expect(messenger.sent.emails[0]).toMatchObject({ to: 'eva@example.cz', toName: 'Eva Testová', replyTo: 'recepce@klinika.example', fromName: 'Klinika Test' });
    expect(messenger.sent.emails[0].html).toContain('<html');

    const after = (await new ClinicEngine(store).current(clinicId))!.state.messages;
    expect(after.filter((m) => m.status === 'queued')).toHaveLength(0);
    expect(after.find((m) => m.id === queued[0].id)).toMatchObject({ status: 'sent', sentAt: NOW, attempts: 1 });
  });

  it('patička automatických e-mailů nese identifikaci provozovny (firma, sídlo, IČO, zápis v rejstříku)', async () => {
    const owner: Actor = { role: 'owner', name: 'Majitelka' };
    const business = {
      legalName: 'Klinika Test s.r.o.',
      legalForm: 'company',
      ico: '12345679',
      registeredAddress: { street: 'Ukázková 299/12', city: 'Brno', zip: '60200' },
      registryNote: 'Společnost zapsaná v obchodním rejstříku vedeném Krajským soudem v Brně, oddíl C, vložka 12345',
    };
    // fakturační údaje mění jen majitel
    expect((await engine.execute(clinicId, updateSettings as never, { business }, { actor: reception, now: NOW, commandId: 'biz0000001' })).ok).toBe(false);
    expect((await engine.execute(clinicId, updateSettings as never, { business }, { actor: owner, now: NOW, commandId: 'biz0000002' })).ok).toBe(true);
    const id = await client('eva@example.cz');
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'onsite' } }, 'book000009');
    const messenger = fakeMessenger();
    await cron(api([deliveryJob({ messenger })]));
    const mail = messenger.sent.emails[0];
    const identity = 'Klinika Test s.r.o., Ukázková 299/12, 602 00 Brno, IČO 12345679';
    expect(mail.text).toContain(`\n\n${identity}\nSpolečnost zapsaná v obchodním rejstříku vedeném Krajským soudem v Brně, oddíl C, vložka 12345`);
    expect(mail.html).toContain(identity);
    expect(mail.text).not.toContain('Odhlásit odběr'); // odkaz na odhlášení jen u novinek
  });

  it('chyba účtu u poskytovatele (401) nechá zprávy ve frontě', async () => {
    const id = await client('eva@example.cz');
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'onsite' } }, 'book000002');
    const messenger = fakeMessenger(() => ({ ok: false, httpStatus: 401, permanent: true, error: 'Neplatný klíč' }));
    const report = await cron(api([deliveryJob({ messenger })]));
    const clinic = (report.clinics as Record<string, { stopped?: string }>[])[0];
    expect(clinic.messages).toMatchObject({ sent: 0, failed: 0 });
    const msgs = (await new ClinicEngine(store).current(clinicId))!.state.messages;
    expect(msgs.some((m) => m.status === 'queued' && !m.attempts)).toBe(true);
  });

  it('dočasná chyba = další pokus, trvalá chyba = neodesláno', async () => {
    const id = await client('eva@example.cz', false);
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'onsite' } }, 'book000003');
    await cron(api([deliveryJob({ messenger: fakeMessenger(() => ({ ok: false, httpStatus: 503, error: 'Nedostupné' })) })]));
    const sendable = (s: ClinicState) => s.messages.filter((m) => m.clientId === id && m.status !== 'skipped');
    let msgs = sendable((await new ClinicEngine(store).current(clinicId))!.state);
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((m) => m.status === 'queued' && m.attempts === 1 && m.error === 'Nedostupné')).toBe(true);
    await cron(api([deliveryJob({ messenger: fakeMessenger(() => ({ ok: false, permanent: true, error: 'Neplatná adresa' })) })]));
    msgs = sendable((await new ClinicEngine(store).current(clinicId))!.state);
    expect(msgs.every((m) => m.status === 'failed' && m.error === 'Neplatná adresa')).toBe(true);
  });

  it('SMS, která zůstala ve frontě ze starších dat, se neodešle a označí se důvodem; e-maily odejdou', async () => {
    const id = await client('eva@example.cz');
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'onsite' } }, 'book000006');
    await run(queueLegacySms as never, { clientId: id }, 'legacysms01');
    const messenger = fakeMessenger();
    const report = await cron(api([deliveryJob({ messenger })]));
    expect(messenger.sent.sms).toHaveLength(0);
    expect(messenger.sent.emails.length).toBeGreaterThan(0);
    expect((report.clinics as Record<string, unknown>[])[0].messages).toMatchObject({ failed: 0, skipped: 1 });
    const msgs = (await new ClinicEngine(store).current(clinicId))!.state.messages;
    const sms = msgs.find((m) => m.id === 'm_starsi_sms');
    expect(sms).toMatchObject({ status: 'skipped', skipReason: SMS_OFF_REASON });
    expect(sms?.attempts).toBeUndefined();
    expect(msgs.filter((m) => m.status === 'queued')).toHaveLength(0);
    expect(msgs.filter((m) => m.channel === 'sms')).toHaveLength(1);
  });

  it('novinky mají odkaz na odhlášení, který funguje jen s platným podpisem', async () => {
    const id = await client('eva@example.cz');
    const campaignId = await run<unknown, string>(
      saveCampaign as never,
      {
        id: '',
        name: 'Novinky',
        subject: 'Novinky z kliniky',
        preheader: '',
        blocks: [{ type: 'text', text: 'Nové lekce jógy.' }],
        segment: { match: 'all', rules: [], exclude: [] },
        status: 'draft',
        scheduledAt: null,
        sentAt: null,
        recipients: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      'camp000001',
    );
    await run(sendCampaign as never, { campaignId }, 'camp000002');
    const messenger = fakeMessenger();
    const handle = api([deliveryJob({ messenger, publicApiUrl: 'https://api.example.cz/api', unsubscribeSecret: UNSUB })]);
    await cron(handle);
    const mail = messenger.sent.emails.find((m) => m.subject === 'Novinky z kliniky');
    expect(mail?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const link = /<(https:[^>]+)>/.exec(mail!.headers!['List-Unsubscribe'])![1];
    expect(mail!.text).toContain(link);

    const local = link.replace('https://api.example.cz', 'http://localhost');
    expect((await handle(new Request(local))).status).toBe(200);
    expect((await handle(new Request(local.replace(/s=[^&]+/, 's=podvrh'), { method: 'POST' }))).status).toBe(400);
    expect((await handle(new Request(local, { method: 'POST' }))).status).toBe(200);
    const c = (await new ClinicEngine(store).current(clinicId))!.state.clients.find((x) => x.id === id)!;
    expect(c.consents.marketingEmail).toBeNull();

    // s adresou webu potvrzení ukáže stránka webu (Supabase u Edge Function HTML neukáže) – odkaz přesměruje
    const web = createApi({ store, engine, auth: devAuth('vyvojovy-klic-pro-testy-0002'), clock: () => CLOCK, cronSecret: CRON, unsubscribeSecret: UNSUB, publicAppUrl: 'https://bookacek.cz/', log: () => undefined });
    const redirect = await web(new Request(local));
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get('Location')).toBe(`https://bookacek.cz/odhlaseni.html?${new URL(local).searchParams.toString()}`);
    expect((await web(new Request(local.replace(/s=[^&]+/, 's=podvrh')))).status).toBe(400);
  });
});

describe('automatika: párování plateb z Fio', () => {
  const bankReport = (report: Record<string, unknown>): Record<string, unknown> => (report.clinics as { bank: Record<string, unknown> }[])[0].bank;

  it('spáruje QR platbu podle VS, cizí platbu nechá recepci a podruhé nic nenačte', async () => {
    const id = await client('eva@example.cz');
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'qr' } }, 'book000004');
    const req = (await engine.current(clinicId))!.state.paymentRequests[0];
    expect(req.status).toBe('pending');

    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input));
      return fioStatement([
        { id: 900001, date: '2026-11-17', amount: req.amount, vs: req.vs, message: 'EVA TESTOVA' },
        { id: 900002, date: '2026-11-17', amount: 500, vs: '99999999' },
        { id: 900009, date: '2026-11-17', amount: -300, message: 'odchozí' },
      ]);
    };
    const handle = api([bankJob({ tokenFor: async () => 'tajny-token-fio', fetchImpl })]);
    const report = await cron(handle);
    expect(bankReport(report)).toMatchObject({ transactions: 3, imported: 2, paired: 1, unassigned: 1 });
    // poprvé jen poslední týden
    expect(urls[0]).toContain('/periods/tajny-token-fio/2026-11-10/2026-11-17/transactions.json');
    const s = (await new ClinicEngine(store).current(clinicId))!.state;
    expect(s.paymentRequests[0]).toMatchObject({ status: 'paid', resolvedBy: 'Banka (Fio)' });
    expect(s.bookings[0].payment.paid).toBe(true);
    expect(s.bankPayments.map((b) => [b.id, b.status])).toEqual([
      ['fio:900001', 'paired'],
      ['fio:900002', 'unassigned'],
    ]);
    // klient dostane potvrzení o přijaté platbě
    expect(s.messages.find((m) => m.kind === 'payment_received' && m.clientId === id)).toMatchObject({ status: 'queued', channel: 'email' });

    const again = await cron(handle);
    expect(bankReport(again)).toMatchObject({ imported: 0, paired: 0 });
    // další stažení od poslední načtené platby (s rezervou tří dnů)
    expect(urls[1]).toContain('/periods/tajny-token-fio/2026-11-14/2026-11-17/transactions.json');
    expect((await new ClinicEngine(store).current(clinicId))!.state.bankPayments).toHaveLength(2);
  });

  it('platba jen se jménem klienta ve zprávě uhradí výzvu na stejnou částku, jiná částka jde na kredit', async () => {
    const id = await client('eva@example.cz');
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'qr' } }, 'book000006');
    const req = (await engine.current(clinicId))!.state.paymentRequests[0];
    const fetchImpl: typeof fetch = async () =>
      fioStatement([
        { id: 900010, date: '2026-11-17', amount: req.amount, message: 'Eva Testová' },
        { id: 900011, date: '2026-11-17', amount: 800, counterName: 'TESTOVA EVA' },
      ]);
    const report = await cron(api([bankJob({ tokenFor: async () => 'tajny-token-fio', fetchImpl })]));
    expect(bankReport(report)).toMatchObject({ imported: 2, paired: 1, credited: 1 });
    const s = (await new ClinicEngine(store).current(clinicId))!.state;
    expect(s.paymentRequests[0].status).toBe('paid');
    expect(s.ledger.filter((l) => l.clientId === id).reduce((sum, l) => sum + l.amount, 0)).toBe(800);
  });

  it('platba starší než výzva se podle VS nespáruje', async () => {
    const id = await client('eva@example.cz');
    await run(createBooking as never, { clientId: id, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-19T09:00', payment: { method: 'qr' } }, 'book000005');
    const req = (await engine.current(clinicId))!.state.paymentRequests[0];
    const fetchImpl: typeof fetch = async () => fioStatement([{ id: 900003, date: '2026-11-10', amount: req.amount, vs: req.vs }]);
    const report = await cron(api([bankJob({ tokenFor: async () => 'tajny-token-fio', fetchImpl })]));
    expect(bankReport(report)).toMatchObject({ paired: 0, unassigned: 1 });
    expect((await engine.current(clinicId))!.state.paymentRequests[0].status).toBe('pending');
  });

  it('bez tokenu se banka nevolá; chyba Fio nic nezapíše', async () => {
    let calls = 0;
    const failing: typeof fetch = async () => {
      calls++;
      return new Response('Not found', { status: 404 });
    };
    expect(bankReport(await cron(api([bankJob({ tokenFor: async () => null, fetchImpl: failing })])))).toBe('bez napojení na banku');
    expect(calls).toBe(0);
    const report = await cron(api([bankJob({ tokenFor: async () => 'tajny-token-fio', fetchImpl: failing })]));
    expect(bankReport(report)).toHaveProperty('error');
    expect((await new ClinicEngine(store).current(clinicId))!.state.bankPayments).toEqual([]);
  });
});

describe('automatika: okno pro stažení plateb z Fio', () => {
  const base = (): ClinicState => productionBaseState('Klinika Test', '2026-11-01');
  it('poprvé týden zpátky, potom od poslední platby, čekající výzvy vždy od jejich vzniku, nejvýš 30 dní', () => {
    const s = base();
    expect(bankWindowStart(s, '2026-11-17')).toBe('2026-11-10');
    s.bankPayments.push({ id: 'fio:1', at: '2026-11-16T00:00', amount: 100, source: 'fio', status: 'unassigned', note: '', importedAt: '2026-11-16T09:00' });
    expect(bankWindowStart(s, '2026-11-17')).toBe('2026-11-13');
    s.paymentRequests.push({ id: 'pr1', clientId: 'c1', at: '2026-11-05T10:00', createdBy: 'client', amount: 100, vs: '1', label: 'x', purpose: 'credit_topup', status: 'pending', dueAt: '2026-11-07T10:00' });
    expect(bankWindowStart(s, '2026-11-17')).toBe('2026-11-05');
    s.paymentRequests[0].at = '2026-09-01T10:00';
    expect(bankWindowStart(s, '2026-11-17')).toBe('2026-10-18');
  });
});

describe('automatika: souběh', () => {
  it('druhé souběžné spuštění se přeskočí', async () => {
    expect(await store.acquireLock('cron', 'jiny-proces', 240)).toBe(true);
    const report = await cron(api([]));
    expect(report.skipped).toBeTruthy();
    await store.releaseLock('cron', 'jiny-proces');
    const ok = await cron(api([]));
    expect(ok.clinics).toBeTruthy();
  });
});
