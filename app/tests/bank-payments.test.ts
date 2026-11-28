import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { ClinicState, Ctx } from '../src/domain/types';
import { projectForClient } from '../server/core/projection';
import {
  clientsNamedIn,
  identifyPayer,
  nameIndex,
  normalizeName,
  parseCsvStatement,
  parseGpc,
  parseStatement,
  parseStatementAmount,
  parseStatementDate,
  type IncomingPayment,
} from '../src/engine/bank';
import {
  assignBankPayment,
  confirmPaymentRequest,
  createBooking,
  createClient,
  createPaymentRequest,
  ignoreBankPayment,
  importBankPayments,
  MAX_BANK_IMPORT,
  settleBooking,
  topUpCredit,
  updateSettings,
  type BankImportInput,
  type BankImportReport,
} from '../src/engine/commands';
import { createBaseState } from '../src/engine/defaults';
import { anonymizeClient, clientDataExport } from '../src/engine/gdpr';
import { clientCredit } from '../src/engine/selectors';

/**
 * Platby z účtu provozovny: klient zaplatí QR kódem (VS + jméno ve zprávě) nebo ručním převodem se svým
 * jménem ve zprávě. Systém platbu spáruje podle VS, potom podle jména; co nesedí na výzvu, připíše na kredit;
 * nejasné platby nechá recepci.
 */

const staff = (now: string): Ctx => ({ now, actor: { role: 'reception', name: 'Recepce' } });
const owner = (now: string): Ctx => ({ now, actor: { role: 'owner', name: 'Majitelka', therapistId: 't_mala' } });
const bank = (now = '2026-10-15T12:00'): Ctx => ({ now, actor: { role: 'reception', name: 'Banka (Fio)' } });

type Cmd<I, R> = (d: ClinicState, i: I, c: Ctx) => { ok: boolean; value?: R; error?: string; notices?: string[] };

function run<I, R>(s: ClinicState, cmd: Cmd<I, R>, input: I, ctx: Ctx): { state: ClinicState; value: R; notices: string[] } {
  let value: R | undefined;
  let error: string | undefined;
  let notices: string[] = [];
  const next = produce(s, (d) => {
    const r = cmd(d, input, ctx);
    if (r.ok) {
      value = r.value as R;
      notices = r.notices ?? [];
    } else error = r.error;
  });
  if (error) throw new Error(error);
  return { state: next, value: value as R, notices };
}

function tryRun<I, R>(s: ClinicState, cmd: Cmd<I, R>, input: I, ctx: Ctx): string | null {
  let error: string | null = null;
  produce(s, (d) => {
    const r = cmd(d, input, ctx);
    if (!r.ok) error = r.error ?? 'chyba';
  });
  return error;
}

interface World {
  s: ClinicState;
  jana: string;
  petr: string;
}

function addClient(w: { s: ClinicState }, firstName: string, lastName: string, email: string): string {
  const r = run(w.s, createClient, { firstName, lastName, email, phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } }, staff('2026-10-01T09:00'));
  w.s = r.state;
  return r.value as unknown as string;
}

function world(): World {
  const w = { s: run(createBaseState('2026-01-01'), updateSettings, { payments: { accountNumber: '19-2000145399/0800' } }, owner('2026-10-01T08:00')).state };
  const jana = addClient(w, 'Jana', 'Nováková', 'jana@example.com');
  const petr = addClient(w, 'Petr', 'Svoboda', 'petr@example.com');
  return { s: w.s, jana, petr };
}

/** Termín Fyzioterapie 45 min (1 190 Kč) a QR výzva k jeho úhradě, vytvořená 14. 10. */
function bookingRequest(w: World, clientId: string, start = '2026-10-21T09:00'): { bookingId: string; requestId: string; vs: string } {
  const b = run(w.s, createBooking, { clientId, serviceId: 's_fyzio45', therapistId: 't_mala', start, payment: { method: 'onsite' } }, staff('2026-10-14T10:00'));
  const bookingId = b.value as unknown as string;
  const r = run(b.state, createPaymentRequest, { clientId, purpose: 'booking', bookingId }, staff('2026-10-14T10:05'));
  w.s = r.state;
  const v = r.value as { requestId: string; vs: string };
  return { bookingId, requestId: v.requestId, vs: v.vs };
}

const tx = (id: string, amount: number, extra: Partial<IncomingPayment> = {}): IncomingPayment => ({ id, date: '2026-10-15', amount, currency: 'CZK', ...extra });

function importTx(w: World, payments: IncomingPayment[], source: BankImportInput['source'] = 'fio', ctx: Ctx = bank()): { report: BankImportReport; notices: string[] } {
  const r = run(w.s, importBankPayments, { source, payments }, ctx);
  w.s = r.state;
  return { report: r.value, notices: r.notices };
}

const bp = (w: World, i = -1) => w.s.bankPayments[i < 0 ? w.s.bankPayments.length + i : i];
const request = (w: World, id: string) => w.s.paymentRequests.find((r) => r.id === id)!;
const booking = (w: World, id: string) => w.s.bookings.find((b) => b.id === id)!;
const receivedMails = (w: World, clientId: string) => w.s.messages.filter((m) => m.clientId === clientId && m.kind === 'payment_received');

describe('platby z účtu – párování', () => {
  it('VS z QR uhradí otevřenou výzvu a klient dostane potvrzení', () => {
    const w = world();
    const { bookingId, requestId, vs } = bookingRequest(w, w.jana);
    const { report, notices } = importTx(w, [tx('1001', 1190, { vs, message: 'JANA NOVAKOVA', counterName: 'NOVAKOVA JANA' })]);
    expect(report).toMatchObject({ imported: 1, paired: 1, credited: 0, unassigned: 0 });
    expect(notices[0]).toMatch(/spárováno 1/);
    expect(request(w, requestId).status).toBe('paid');
    expect(booking(w, bookingId).payment).toMatchObject({ paid: true, settledBy: 'qr' });
    expect(bp(w)).toMatchObject({ id: 'fio:1001', status: 'paired', clientId: w.jana, requestId, resolvedBy: 'Banka (Fio)' });
    expect(receivedMails(w, w.jana)).toHaveLength(1);
  });

  it('bez VS stačí celé jméno ve zprávě – bez diakritiky, v libovolném pořadí – a stejná částka', () => {
    const w = world();
    const { bookingId, requestId } = bookingRequest(w, w.jana);
    const { report } = importTx(w, [tx('1002', 1190, { message: 'novakova jana' })]);
    expect(report.paired).toBe(1);
    expect(request(w, requestId).status).toBe('paid');
    expect(booking(w, bookingId).payment.paid).toBe(true);
    expect(bp(w).note).toMatch(/Jméno ve zprávě/);
  });

  it('když zpráva chybí, pozná klienta podle jména majitele účtu', () => {
    const w = world();
    const { requestId } = bookingRequest(w, w.jana);
    importTx(w, [tx('1003', 1190, { counterName: 'Nováková Jana' })]);
    expect(request(w, requestId).status).toBe('paid');
    expect(bp(w).note).toMatch(/Majitel účtu/);
  });

  it('jméno ve zprávě má přednost před majitelem účtu (rodič platí za dítě)', () => {
    const w = world();
    const { requestId } = bookingRequest(w, w.petr);
    importTx(w, [tx('1004', 1190, { message: 'Petr Svoboda', counterName: 'NOVAKOVA JANA' })]);
    expect(request(w, requestId).status).toBe('paid');
    expect(bp(w).clientId).toBe(w.petr);
  });

  it('jméno bez výzvy na stejnou částku: platba jde na kredit klienta (s bonusem za dobití)', () => {
    const w = world();
    const { requestId } = bookingRequest(w, w.jana);
    const { report } = importTx(w, [tx('1005', 500, { message: 'Jana Nováková' }), tx('1006', 5000, { message: 'Jana Nováková kredit' })]);
    expect(report).toMatchObject({ imported: 2, credited: 2, paired: 0 });
    expect(clientCredit(w.s, w.jana)).toBe(500 + 5000 + 500);
    expect(request(w, requestId).status).toBe('pending');
    expect(w.s.payments.filter((p) => p.clientId === w.jana && p.purpose === 'credit_topup').map((p) => [p.amount, p.method])).toEqual([
      [500, 'transfer'],
      [5000, 'transfer'],
    ]);
    const mails = receivedMails(w, w.jana);
    expect(mails).toHaveLength(2);
    expect(mails[0].body).toMatch(/neuveden/);
    expect(mails[1].body).toMatch(/kredit/);
  });

  it('přeplatek podle VS: výzva je zaplacená a rozdíl jde na kredit', () => {
    const w = world();
    const { bookingId, requestId, vs } = bookingRequest(w, w.jana);
    importTx(w, [tx('1007', 1500, { vs })]);
    expect(request(w, requestId).status).toBe('paid');
    expect(booking(w, bookingId).payment.paidAmount).toBe(1190);
    expect(clientCredit(w.s, w.jana)).toBe(310);
    expect(bp(w).note).toMatch(/Přeplatek 310/);
    expect(receivedMails(w, w.jana)).toHaveLength(1);
    expect(receivedMails(w, w.jana)[0].body).toMatch(/1\s500\sKč[\s\S]*Přeplatek 310\sKč je připsaný na kredit/);
  });

  it('nižší částka podle VS: celá jde na kredit, termín zůstává k úhradě', () => {
    const w = world();
    const { bookingId, requestId, vs } = bookingRequest(w, w.jana);
    const { report } = importTx(w, [tx('1008', 1000, { vs })]);
    expect(report.credited).toBe(1);
    expect(clientCredit(w.s, w.jana)).toBe(1000);
    expect(request(w, requestId).status).toBe('pending');
    expect(booking(w, bookingId).payment.paid).toBe(false);
    expect(bp(w).note).toMatch(/nižší než výzva/);
  });

  it('opakovaná platba se stejným VS: první uhradí výzvu, druhá jde na kredit', () => {
    const w = world();
    const { requestId, vs } = bookingRequest(w, w.jana);
    const { report } = importTx(w, [tx('1010', 1190, { vs, date: '2026-10-16' }), tx('1009', 1190, { vs, date: '2026-10-15' })]);
    expect(report).toMatchObject({ paired: 1, credited: 1 });
    expect(w.s.bankPayments.find((b) => b.id === 'fio:1009')).toMatchObject({ status: 'paired', requestId });
    expect(w.s.bankPayments.find((b) => b.id === 'fio:1010')).toMatchObject({ status: 'credited' });
    expect(clientCredit(w.s, w.jana)).toBe(1190);
  });

  it('platbu, kterou recepce už potvrdila ručně, banka jen doplní – nic se nepřipíše dvakrát', () => {
    const w = world();
    const { bookingId, requestId, vs } = bookingRequest(w, w.jana);
    w.s = run(w.s, confirmPaymentRequest, { requestId }, staff('2026-10-15T09:00')).state;
    const mailsBefore = receivedMails(w, w.jana).length;
    const { report } = importTx(w, [tx('1011', 1190, { vs })]);
    expect(report.paired).toBe(1);
    expect(bp(w)).toMatchObject({ status: 'paired', requestId });
    expect(bp(w).note).toMatch(/potvrdila recepce/);
    expect(clientCredit(w.s, w.jana)).toBe(0);
    expect(w.s.payments.filter((p) => p.bookingId === bookingId)).toHaveLength(1);
    expect(receivedMails(w, w.jana)).toHaveLength(mailsBefore);
  });

  it('převod, který recepce už zapsala ručně u termínu, se nepřipíše podruhé na kredit', () => {
    const w = world();
    const b = run(w.s, createBooking, { clientId: w.jana, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-10-21T09:00', payment: { method: 'onsite' } }, staff('2026-10-14T10:00'));
    const bookingId = b.value as unknown as string;
    w.s = run(b.state, settleBooking, { bookingId, method: 'transfer' }, staff('2026-10-14T10:30')).state;
    const { report } = importTx(w, [tx('1030', 1190, { message: 'Jana Nováková', date: '2026-10-15' }), tx('1031', 1190, { message: 'Jana Nováková', date: '2026-10-16' })]);
    expect(report).toMatchObject({ paired: 1, credited: 1 });
    expect(w.s.bankPayments.find((x) => x.id === 'fio:1030')!.note).toMatch(/už .* zapsala recepce/);
    expect(w.s.payments.find((p) => p.bookingId === bookingId)!.bankPaymentId).toBe('fio:1030');
    // druhý převod už je skutečně navíc
    expect(clientCredit(w.s, w.jana)).toBe(1190);
  });

  it('dobití kreditu převodem zapsané recepcí banka jen doplní', () => {
    const w = world();
    w.s = run(w.s, topUpCredit, { clientId: w.jana, amount: 2000, method: 'transfer' }, staff('2026-10-15T09:00')).state;
    const { report } = importTx(w, [tx('1032', 2000, { counterName: 'NOVAKOVA JANA' })]);
    expect(report.paired).toBe(1);
    expect(clientCredit(w.s, w.jana)).toBe(2000);
  });

  it('výzvu potvrzenou ručně a zaplacenou jen se jménem (bez VS) banka také doplní', () => {
    const w = world();
    const { requestId } = bookingRequest(w, w.jana);
    w.s = run(w.s, confirmPaymentRequest, { requestId }, staff('2026-10-15T09:00')).state;
    importTx(w, [tx('1033', 1190, { message: 'Jana Nováková' })]);
    expect(bp(w)).toMatchObject({ status: 'paired', requestId });
    expect(clientCredit(w.s, w.jana)).toBe(0);
  });

  it('stejná platba se nenačte dvakrát', () => {
    const w = world();
    bookingRequest(w, w.jana);
    importTx(w, [tx('1012', 700, { message: 'Jana Nováková' })]);
    const before = w.s;
    const { report, notices } = importTx(w, [tx('1012', 700, { message: 'Jana Nováková' })]);
    expect(report).toMatchObject({ imported: 0, duplicates: 1 });
    expect(notices).toEqual([]);
    expect(w.s.bankPayments).toHaveLength(1);
    expect(clientCredit(w.s, w.jana)).toBe(700);
    expect(w.s.ledger).toBe(before.ledger);
  });

  it('VS ze dne před vznikem výzvy se nepáruje (náhodná shoda)', () => {
    const w = world();
    const { requestId, vs } = bookingRequest(w, w.jana);
    const { report } = importTx(w, [tx('1013', 1190, { vs, date: '2026-10-13' })]);
    expect(report.unassigned).toBe(1);
    expect(request(w, requestId).status).toBe('pending');
    expect(bp(w).note).toMatch(/nepatří žádné výzvě/);
  });

  it('víc klientů stejného jména: rozhodne recepce – ani otevřená výzva na stejnou částku nerozhoduje', () => {
    // klient si může jméno v portálu změnit na cizí a založit výzvu; cizí platba bez VS nesmí skončit u něj
    const w = world();
    const jana2 = addClient(w as { s: ClinicState }, 'Jana', 'Nováková', 'jana.druha@example.com');
    const { requestId } = bookingRequest(w, jana2);
    const { report } = importTx(w, [tx('1014', 700, { message: 'Jana Nováková' }), tx('1015', 1190, { message: 'Jana Nováková' })]);
    expect(report).toMatchObject({ unassigned: 2, paired: 0 });
    for (const id of ['fio:1014', 'fio:1015']) {
      expect(w.s.bankPayments.find((b) => b.id === id)).toMatchObject({ status: 'unassigned' });
      expect(w.s.bankPayments.find((b) => b.id === id)!.note).toMatch(/víc klientů \(2\)/);
    }
    expect(request(w, requestId).status).toBe('pending');
  });

  it('neznámou platbu přiřadí recepce: k výzvě, na kredit, nebo ji odloží', () => {
    const w = world();
    const { bookingId, requestId } = bookingRequest(w, w.jana);
    const { report } = importTx(w, [tx('1016', 1190, { message: 'Platba za termín' }), tx('1017', 300, { counterName: 'Neznámý plátce' }), tx('1018', 25000, { message: 'Nájem listopad' })]);
    expect(report.unassigned).toBe(3);

    expect(tryRun(w.s, assignBankPayment, { bankPaymentId: 'fio:1017', clientId: w.jana, requestId }, staff('2026-10-15T13:00'))).toMatch(/nestačí/);
    expect(tryRun(w.s, assignBankPayment, { bankPaymentId: 'fio:1016', clientId: w.petr, requestId }, staff('2026-10-15T13:00'))).toMatch(/nepatří tomuto klientovi/);

    w.s = run(w.s, assignBankPayment, { bankPaymentId: 'fio:1016', clientId: w.jana, requestId }, staff('2026-10-15T13:00')).state;
    expect(booking(w, bookingId).payment.paid).toBe(true);
    expect(w.s.bankPayments.find((b) => b.id === 'fio:1016')).toMatchObject({ status: 'paired', requestId, resolvedBy: 'Recepce' });

    w.s = run(w.s, assignBankPayment, { bankPaymentId: 'fio:1017', clientId: w.petr }, staff('2026-10-15T13:01')).state;
    expect(clientCredit(w.s, w.petr)).toBe(300);
    expect(tryRun(w.s, assignBankPayment, { bankPaymentId: 'fio:1017', clientId: w.petr }, staff('2026-10-15T13:02'))).toMatch(/už vyřízená/);

    w.s = run(w.s, ignoreBankPayment, { bankPaymentId: 'fio:1018', reason: 'Nájem od podnájemce' }, staff('2026-10-15T13:03')).state;
    expect(w.s.bankPayments.find((b) => b.id === 'fio:1018')).toMatchObject({ status: 'ignored', note: 'Nájem od podnájemce' });
    // odložená omylem: jde ji přiřadit i dodatečně
    w.s = run(w.s, assignBankPayment, { bankPaymentId: 'fio:1018', clientId: w.petr }, staff('2026-10-15T13:04')).state;
    expect(clientCredit(w.s, w.petr)).toBe(300 + 25000 + 2500);
  });

  it('s vypnutým kreditem čeká nespárovaná platba na recepci', () => {
    const w = world();
    w.s = run(w.s, updateSettings, { modules: { ...w.s.settings.modules, credit: false } }, owner('2026-10-02T08:00')).state;
    const { requestId, vs } = bookingRequest(w, w.jana);
    const { report } = importTx(w, [tx('1019', 500, { message: 'Jana Nováková' }), tx('1020', 1190, { vs })]);
    expect(report).toMatchObject({ unassigned: 1, paired: 1 });
    const pending = w.s.bankPayments.find((b) => b.id === 'fio:1019')!;
    expect(pending).toMatchObject({ status: 'unassigned', clientId: w.jana });
    expect(pending.note).toMatch(/Kredit je vypnutý/);
    expect(request(w, requestId).status).toBe('paid');
    expect(tryRun(w.s, assignBankPayment, { bankPaymentId: 'fio:1019', clientId: w.jana }, staff('2026-10-15T13:00'))).toMatch(/Kredit je vypnutý/);
  });

  it('platby z účtu zpracuje jen majitel nebo recepce', () => {
    const w = world();
    const input = { source: 'statement' as const, payments: [tx('1', 100)] };
    expect(tryRun(w.s, importBankPayments, input, { now: '2026-10-15T12:00', actor: { role: 'therapist', name: 'Terapeut', therapistId: 't_mala' } })).toMatch(/majitel nebo recepce/);
    expect(tryRun(w.s, importBankPayments, input, { now: '2026-10-15T12:00', actor: { role: 'client', name: 'Klient', clientId: w.jana } })).toMatch(/majitel nebo recepce/);
    expect(tryRun(w.s, importBankPayments, input, owner('2026-10-15T12:00'))).toBeNull();
    expect(tryRun(w.s, importBankPayments, { source: 'fio', payments: Array.from({ length: MAX_BANK_IMPORT + 1 }, (_, i) => tx(String(i), 100)) }, bank())).toMatch(/nejvýš 500/);
  });

  it('VS i ID pohybu jako číslo (některé exporty) se nepřehlédnou', () => {
    const w = world();
    const { requestId, vs } = bookingRequest(w, w.jana);
    importTx(w, [{ id: 1040 as unknown as string, date: '2026-10-15', amount: 1190, vs: Number(vs) as unknown as string }]);
    expect(request(w, requestId).status).toBe('paid');
    expect(bp(w).id).toBe('fio:1040');
  });

  it('odchozí platby, cizí měna a neúplné řádky se přeskočí', () => {
    const w = world();
    const { report } = importTx(w, [tx('a', -500), tx('b', 100, { currency: 'EUR' }), tx('c', 100, { date: '15.10.2026' }), tx('', 100), tx('d', Number.NaN), tx('e', 200, { message: 'Jana Nováková' })]);
    expect(report).toMatchObject({ skipped: 5, imported: 1, credited: 1 });
  });

  it('výpis bez čísla transakce: ID je otisk, bez jména plátce', () => {
    const w = world();
    importTx(w, [tx('2026-10-15|700.00||123456789|jana novakova|novakova jana#1', 700, { message: 'Jana Nováková' })], 'statement', staff('2026-10-15T12:00'));
    expect(bp(w).id).toMatch(/^stmt:[0-9a-z]+$/);
    expect(bp(w).id).not.toMatch(/novak/i);
    expect(bp(w).source).toBe('statement');
  });

  it('anonymizovaný klient se podle jména nepozná; export a výmaz údajů pokrývají platby z účtu', () => {
    const w = world();
    importTx(w, [tx('1021', 700, { message: 'Jana Nováková', counterName: 'NOVAKOVA JANA', counterAccount: '123456789/0800' })]);
    const exported = clientDataExport(w.s, w.jana)!;
    expect(exported['Platby z účtu']).toEqual([expect.objectContaining({ 'Částka (Kč)': 700, 'Zpráva pro příjemce': 'Jana Nováková', 'Účet plátce': '123456789/0800' })]);

    w.s = run(w.s, anonymizeClient, { clientId: w.jana }, owner('2026-10-16T09:00')).state;
    expect(w.s.bankPayments[0].message).toBeUndefined();
    expect(w.s.bankPayments[0].counterName).toBeUndefined();
    expect(w.s.bankPayments[0].counterAccount).toBeUndefined();
    expect(JSON.stringify(w.s.bankPayments)).not.toMatch(/Nov[aá]k/i);

    const { report } = importTx(w, [tx('1022', 700, { message: 'Jana Nováková' })]);
    expect(report.unassigned).toBe(1);
  });

  it('klient v portálu platby z účtu nevidí', () => {
    const w = world();
    importTx(w, [tx('1023', 700, { message: 'Jana Nováková' })]);
    expect(projectForClient(w.s, w.jana, '2026-10-15T12:00').bankPayments).toEqual([]);
  });
});

describe('platby z účtu – kdo zaplatil', () => {
  const clients = [
    { id: 'c1', firstName: 'Jan', lastName: 'Novák' },
    { id: 'c2', firstName: 'Jana Marie', lastName: 'Dvořáková' },
    { id: 'c3', firstName: 'Eva', lastName: 'Malá', anonymizedAt: '2026-01-01T00:00' },
  ] as unknown as ClinicState['clients'];
  const index = nameIndex(clients);
  const ids = (text: string): string[] => clientsNamedIn(index, text).map((c) => c.id);

  it('jméno jen jako celá slova', () => {
    expect(normalizeName('  NOVÁKOVÁ,  Jana!')).toBe('novakova jana');
    expect(ids('Jan Novák')).toEqual(['c1']);
    expect(ids('platba NOVAK JAN rezervace')).toEqual(['c1']);
    expect(ids('Jan Nováková')).toEqual([]);
    expect(ids('Novák')).toEqual([]);
  });

  it('víc křestních jmen: stačí první', () => {
    expect(ids('Jana Marie Dvořáková')).toEqual(['c2']);
    expect(ids('JANA DVORAKOVA')).toEqual(['c2']);
  });

  it('anonymizovaný klient se nepozná', () => {
    expect(ids('Eva Malá')).toEqual([]);
  });

  it('víc stejných jmen ve zprávě rozhodne majitel účtu', () => {
    const twins = [
      { id: 'a', firstName: 'Jan', lastName: 'Novák' },
      { id: 'b', firstName: 'Jan', lastName: 'Novák' },
      { id: 'c', firstName: 'Petr', lastName: 'Novák' },
    ] as unknown as ClinicState['clients'];
    const s = { clients: twins, paymentRequests: [] as ClinicState['paymentRequests'] };
    expect(identifyPayer(s, { amount: 100, message: 'Jan Novák' }).ambiguous?.map((c) => c.id)).toEqual(['a', 'b']);
    expect(identifyPayer(s, { amount: 100, message: 'Petr Novák', counterName: 'Jan Novák' })).toMatchObject({ client: { id: 'c' }, by: 'message' });
    expect(identifyPayer(s, { amount: 100, counterName: 'NOVAK PETR' })).toMatchObject({ client: { id: 'c' }, by: 'account' });
    expect(identifyPayer(s, { amount: 100, message: 'Nájem' })).toEqual({});
  });
});

/* ------------------------------------------------------------------ */
/* Výpisy                                                              */
/* ------------------------------------------------------------------ */

/** Věta 075 formátu GPC (pevné pozice, 128 znaků). */
function gpc075(f: { counter?: string; doc?: string; halere: number; code: '1' | '2' | '4' | '5'; vs?: string; bank?: string; name?: string; currency?: string; due: string }): string {
  const put = (line: string[], from: number, value: string, width: number, pad: 'left' | 'right' = 'left'): void => {
    const v = pad === 'left' ? value.padStart(width, '0').slice(-width) : value.padEnd(width, ' ').slice(0, width);
    for (let i = 0; i < width; i++) line[from - 1 + i] = v[i];
  };
  const line = Array.from({ length: 128 }, () => ' ');
  put(line, 1, '075', 3);
  put(line, 4, '2000145399', 16);
  put(line, 20, f.counter ?? '0', 16);
  put(line, 36, f.doc ?? '0', 13);
  put(line, 49, String(f.halere), 12);
  line[60] = f.code;
  put(line, 62, f.vs ?? '0', 10);
  put(line, 72, `00${f.bank ?? '0000'}0000`, 10);
  put(line, 82, '0', 10);
  put(line, 92, f.due, 6);
  put(line, 98, f.name ?? '', 20, 'right');
  line[117] = '0';
  put(line, 119, f.currency ?? '0203', 4);
  put(line, 123, f.due, 6);
  return line.join('');
}

describe('výpisy z banky', () => {
  it('datum a částka v českých formátech', () => {
    expect(['28.11.2026', '28. 11. 2026', '2026-11-28', '28/11/2026', '281126', '28.11.2026 10:15'].map(parseStatementDate)).toEqual(Array(6).fill('2026-11-28'));
    expect(parseStatementDate('31.02.2026')).toBeNull();
    expect(parseStatementDate('dnes')).toBeNull();
    expect(['1 250,00', '1250', '+1 250,00 CZK', '1.250,00', '1,250.00', '1250.0'].map(parseStatementAmount)).toEqual(Array(6).fill(1250));
    expect(parseStatementAmount('-480,50')).toBe(-480.5);
    expect(parseStatementAmount('12,5')).toBe(12.5);
    expect(parseStatementAmount('abc')).toBeNull();
  });

  it('GPC: jen příchozí platby v Kč, zpráva z vět 078/079, stálé ID', () => {
    const text = [
      '0740000002000145399NEXUM CARE S.R.O.   01102600000000150000+00000000250000+000000000000000000000000000150102620251015',
      gpc075({ counter: '123456789', doc: '1111', halere: 119000, code: '2', vs: '26100001', bank: '0800', name: 'NOVAKOVA JANA', due: '151026' }),
      '078JANA NOVAKOVA',
      gpc075({ counter: '555', doc: '2222', halere: 50000, code: '1', name: 'DODAVATEL', due: '151026' }),
      gpc075({ counter: '777', doc: '3333', halere: 70000, code: '2', name: 'SVOBODA PETR', due: '161026' }),
      '078PETR SVOBODA',
      '079KREDIT',
      gpc075({ counter: '888', doc: '4444', halere: 10000, code: '2', name: 'CIZINEC', due: '161026', currency: '0978' }),
      gpc075({ counter: '999', doc: '5555', halere: 20000, code: '5', name: 'STORNO', due: '161026' }),
    ].join('\r\n');
    const r = parseStatement(text);
    expect(r.format).toBe('gpc');
    expect(r.rows).toBe(5);
    expect(r.payments).toEqual([
      { id: 'gpc:1111:2026-10-15:1190.00', date: '2026-10-15', amount: 1190, currency: 'CZK', vs: '26100001', counterAccount: '123456789/0800', counterName: 'NOVAKOVA JANA', message: 'JANA NOVAKOVA' },
      { id: 'gpc:3333:2026-10-16:700.00', date: '2026-10-16', amount: 700, currency: 'CZK', vs: undefined, counterAccount: '777', counterName: 'SVOBODA PETR', message: 'PETR SVOBODA KREDIT' },
    ]);
    expect(parseGpc(text)).toEqual(r);
  });

  it('CSV z Fio: záhlaví po úvodních řádcích, ID pohybu, zpráva pro příjemce', () => {
    const text = [
      '"accountId";"2000145399"',
      '"bankId";"2010"',
      '"dateStart";"01.10.2026"',
      '',
      '"ID pohybu";"Datum";"Objem";"Měna";"Protiúčet";"Název protiúčtu";"Kód banky";"Název banky";"KS";"VS";"SS";"Poznámka";"Zpráva pro příjemce";"Typ"',
      '"26512345678";"15.10.2026";"1190,00";"CZK";"123456789";"Nováková Jana";"0800";"Česká spořitelna";"";"26100001";"";"Jana Nováková";"Jana Nováková";"Bezhotovostní příjem"',
      '"26512345679";"15.10.2026";"-480,50";"CZK";"555";"Dodavatel";"0100";"KB";"";"";"";"";"";"Bezhotovostní platba"',
      '"26512345680";"16.10.2026";"700,00";"CZK";"777";"Svoboda Petr";"2010";"Fio";"";"";"";"";"Petr Svoboda";"Bezhotovostní příjem"',
    ].join('\n');
    const r = parseCsvStatement(text);
    expect(r).toMatchObject({ format: 'csv', rows: 3 });
    expect(r.payments).toEqual([
      { id: 'csv:26512345678', date: '2026-10-15', amount: 1190, currency: 'CZK', vs: '26100001', message: 'Jana Nováková', counterName: 'Nováková Jana', counterAccount: '123456789' },
      { id: 'csv:26512345680', date: '2026-10-16', amount: 700, currency: 'CZK', vs: undefined, message: 'Petr Svoboda', counterName: 'Svoboda Petr', counterAccount: '777' },
    ]);
  });

  it('CSV bez čísla transakce (oddělené čárkou, s uvozovkami): opakované nahrání dá stejná ID', () => {
    const text = [
      'Datum zaúčtování,Částka,Měna,Název protistrany,Číslo účtu protistrany,Variabilní symbol,Zpráva pro příjemce,Poznámka pro mne',
      '15.10.2026,"1 190,00",CZK,"Nováková, Jana",123456789/0800,26100001,JANA NOVAKOVA,',
      '15.10.2026,"500,00",CZK,Svoboda Petr,777/2010,,PETR SVOBODA,moje poznámka',
      '15.10.2026,"500,00",CZK,Svoboda Petr,777/2010,,PETR SVOBODA,',
      '16.10.2026,"-200,00",CZK,Obchod,1/0100,,,',
    ].join('\r\n');
    const a = parseStatement(text);
    expect(a).toMatchObject({ format: 'csv', rows: 4 });
    expect(a.payments.map((p) => [p.date, p.amount, p.vs, p.message, p.counterName])).toEqual([
      ['2026-10-15', 1190, '26100001', 'JANA NOVAKOVA', 'Nováková, Jana'],
      ['2026-10-15', 500, undefined, 'PETR SVOBODA', 'Svoboda Petr'],
      ['2026-10-15', 500, undefined, 'PETR SVOBODA', 'Svoboda Petr'],
    ]);
    // dvě stejné platby ve stejný den se liší pořadím
    expect(new Set(a.payments.map((p) => p.id)).size).toBe(3);
    expect(parseStatement(text).payments.map((p) => p.id)).toEqual(a.payments.map((p) => p.id));
  });

  it('soubor, který není výpis, nic nenačte', () => {
    expect(parseStatement('jméno;příjmení\nJana;Nováková')).toEqual({ format: 'unknown', rows: 0, payments: [] });
  });

  it('výpis nahraný do aplikace spáruje platby stejně jako Fio', () => {
    const w = world();
    const { requestId, vs } = bookingRequest(w, w.jana);
    const text = ['Datum;Částka;VS;Zpráva pro příjemce', `15.10.2026;1190,00;${vs};JANA NOVAKOVA`, '15.10.2026;700,00;;PETR SVOBODA'].join('\n');
    const { payments } = parseStatement(text);
    const first = importTx(w, payments, 'statement', staff('2026-10-15T12:00'));
    expect(first.report).toMatchObject({ imported: 2, paired: 1, credited: 1 });
    expect(request(w, requestId).status).toBe('paid');
    expect(clientCredit(w.s, w.petr)).toBe(700);
    const again = importTx(w, parseStatement(text).payments, 'statement', staff('2026-10-16T12:00'));
    expect(again.report).toMatchObject({ imported: 0, duplicates: 2 });
    expect(again.notices).toEqual([]);
  });
});
