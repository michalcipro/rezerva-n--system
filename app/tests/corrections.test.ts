import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { ClinicState, Ctx, Id } from '../src/domain/types';
import {
  cancelBooking,
  cancelPackage,
  createBooking,
  createClient,
  markCompleted,
  markNoShow,
  payOutCredit,
  sellPackage,
  topUpCredit,
  updateSettings,
  withdrawFromPackage,
} from '../src/engine/commands';
import { createBaseState } from '../src/engine/defaults';
import { noShowPreview } from '../src/engine/noShow';
import { clientCredit, packageUsage } from '../src/engine/selectors';

const staff = (now: string): Ctx => ({ now, actor: { role: 'reception', name: 'Recepce' } });
const asClient = (now: string, clientId: string): Ctx => ({ now, actor: { role: 'client', name: 'Eva Testová', clientId } });

function run<I, R>(s: ClinicState, cmd: (d: ClinicState, i: I, c: Ctx) => { ok: boolean; value?: R; error?: string }, input: I, ctx: Ctx): { state: ClinicState; value: R } {
  let value: R | undefined;
  let error: string | undefined;
  const next = produce(s, (d) => {
    const r = cmd(d, input, ctx);
    if (r.ok) value = r.value as R;
    else error = r.error;
  });
  if (error) throw new Error(error);
  return { state: next, value: value as R };
}

function setup(): { s: ClinicState; eva: Id } {
  const s = createBaseState('2026-01-01');
  const c = run(s, createClient, { firstName: 'Eva', lastName: 'Testová', email: 'eva@example.cz', phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } }, staff('2026-11-01T09:00'));
  return { s: c.state, eva: c.value as unknown as Id };
}

/** Platby k termínu minus pohyby kreditu k termínu = co klient za termín opravdu zaplatil. */
const netPaid = (s: ClinicState, bookingId: Id): number =>
  s.payments.filter((p) => p.bookingId === bookingId).reduce((a, p) => a + p.amount, 0) - s.ledger.filter((e) => e.bookingId === bookingId).reduce((a, e) => a + e.amount, 0);

describe('oprava nedostavení na „proběhlo“', () => {
  it('poplatek 50 % z předplaceného termínu: vrácená polovina se vezme zpět z kreditu', () => {
    let { s, eva } = setup();
    s = run(s, updateSettings, { policy: { noShowFeePct: 50 } }, staff('2026-11-01T09:30')).state;
    const b = run(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-16T09:00', payment: { method: 'online' } }, asClient('2026-11-10T10:00', eva));
    s = run(b.state, markNoShow, { bookingId: b.value }, staff('2026-11-16T09:20')).state;
    expect(clientCredit(s, eva)).toBe(595);
    s = run(s, markCompleted, { bookingId: b.value, settleWith: null }, staff('2026-11-16T10:00')).state;
    expect(clientCredit(s, eva)).toBe(0);
    expect(s.bookings.find((x) => x.id === b.value)!.payment).toMatchObject({ paid: true, paidAmount: 1190 });
    expect(netPaid(s, b.value)).toBe(1190);
  });

  it('vrácenou část klient mezitím utratil: chybějící částka zůstane k úhradě na místě', () => {
    let { s, eva } = setup();
    s = run(s, updateSettings, { policy: { noShowFeePct: 50 } }, staff('2026-11-01T09:30')).state;
    const b = run(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-16T09:00', payment: { method: 'online' } }, asClient('2026-11-10T10:00', eva));
    s = run(b.state, markNoShow, { bookingId: b.value }, staff('2026-11-16T09:20')).state;
    s = run(s, payOutCredit, { clientId: eva, amount: 595, method: 'transfer' }, staff('2026-11-16T09:40')).state;
    s = run(s, markCompleted, { bookingId: b.value, settleWith: 'cash' }, staff('2026-11-16T10:00')).state;
    expect(s.bookings.find((x) => x.id === b.value)!.payment).toMatchObject({ paid: true, paidAmount: 1190 });
    expect(clientCredit(s, eva)).toBe(0);
  });
});

describe('permanentka a otevřená náhrada', () => {
  function withMakeup(): { s: ClinicState; eva: Id; pkgId: Id } {
    let { s, eva } = setup();
    const pk = run(s, sellPackage, { clientId: eva, templateId: 'pt_fyzio5', paidBy: 'cash' }, staff('2026-11-02T09:00'));
    s = pk.state;
    const b = run(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-10T09:00', payment: { method: 'package', packageId: pk.value } }, staff('2026-11-02T10:00'));
    s = run(b.state, cancelBooking, { bookingId: b.value, option: 'excuse', reason: 'nemoc' }, asClient('2026-11-09T23:00', eva)).state;
    return { s, eva, pkgId: pk.value };
  }

  it('zrušení permanentky vrátí i vstup držený náhradou a náhradu zruší', () => {
    const { s, eva, pkgId } = withMakeup();
    expect(packageUsage(s, s.packages[0], '2026-11-10')).toMatchObject({ free: 4, reserved: 1, makeupsOpen: 1 });
    const r = run(s, cancelPackage, { packageId: pkgId, refundToCredit: true }, staff('2026-11-10T10:00')).state;
    expect(clientCredit(r, eva)).toBe(5 * Math.round(5650 / 5));
    expect(r.makeups[0].status).toBe('cancelled');
  });
});

describe('dialog „Nedostavil se“ s vypnutým kreditem', () => {
  it('neslibuje vrácení na kredit, který klient nemůže použít', () => {
    let { s, eva } = setup();
    s = run(s, updateSettings, { policy: { noShowFeePct: 50 }, modules: { credit: false } }, staff('2026-11-01T09:30')).state;
    const b = run(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-16T09:00', payment: { method: 'online' } }, asClient('2026-11-10T10:00', eva));
    const text = noShowPreview(b.state, b.state.bookings[0], '2026-11-16T09:20').replace(/ /g, ' ');
    expect(text).toContain('595 Kč se klientovi vrátí');
    expect(text).not.toContain('na kredit');
  });
});

describe('nálezy bezpečnostní prověrky 28. 11. 2026', () => {
  it('klient si nezvolí začátek platnosti permanentky (F5)', async () => {
    const { validateInput } = await import('../server/core/validate');
    expect(validateInput('sellPackage', 'client', { clientId: 'c1', templateId: 'pt_fyzio5', paidBy: 'credit', startDate: '2099-01-01' })).toBeTruthy();
    expect(validateInput('sellPackage', 'client', { clientId: 'c1', templateId: 'pt_fyzio5', paidBy: 'credit' })).toBeNull();
  });

  it('termín zdarma zapíše jen recepce nebo majitel, terapeut ne (F7)', () => {
    const { s, eva } = setup();
    const input = { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-16T09:00', payment: { method: 'free' as const } };
    const therapist: Ctx = { now: '2026-11-10T10:00', actor: { role: 'therapist', name: 'Terapeut', therapistId: 't_mala' } };
    expect(() => run(s, createBooking, input, therapist)).toThrow(/recepce nebo majitel/);
    expect(run(s, createBooking, input, staff('2026-11-10T10:00')).state.bookings).toHaveLength(1);
  });

  it('odstoupení od permanentky placené kreditem vrací na kredit, ne penězi (F9)', () => {
    let { s, eva } = setup();
    s = run(s, topUpCredit, { clientId: eva, amount: 5000, method: 'cash' }, staff('2026-11-01T10:00')).state;
    s = run(s, sellPackage, { clientId: eva, templateId: 'pt_masaz5', paidBy: 'credit' }, asClient('2026-11-02T09:00', eva)).state;
    const credit = clientCredit(s, eva);
    s = run(s, withdrawFromPackage, { packageId: s.packages[0].id }, asClient('2026-11-03T09:00', eva)).state;
    const p = s.packages[0];
    expect(p.withdrawal).toMatchObject({ refundAmount: p.priceCzk });
    expect(p.withdrawal?.refundedAt).toBeDefined();
    expect(clientCredit(s, eva)).toBe(credit + p.priceCzk);
    expect(s.payments.some((x) => x.amount < 0)).toBe(false);
  });
});

describe('ochrana proti zahlcení e-mailů (F3)', () => {
  it('smyčka rezervovat – zrušit z portálu pošle klientovi nejvýš limit e-mailů za hodinu', async () => {
    const { EMAIL_HOURLY_LIMIT } = await import('../src/engine/messages');
    let { s, eva } = setup();
    for (let i = 0; i < 20; i++) {
      const now = `2026-11-10T10:${String(i * 2).padStart(2, '0')}`;
      const b = run(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-20T09:00', payment: { method: 'onsite' } }, asClient(now, eva));
      s = run(b.state, cancelBooking, { bookingId: b.value, option: 'free' }, asClient(now, eva)).state;
    }
    const emails = s.messages.filter((m) => m.clientId === eva && m.channel === 'email');
    expect(emails.length).toBe(40);
    expect(emails.filter((m) => m.status !== 'skipped')).toHaveLength(EMAIL_HOURLY_LIMIT);
    expect(emails.find((m) => m.status === 'skipped')?.skipReason).toMatch(/za poslední hodinu/);
    // o hodinu později chodí e-maily zase normálně
    const later = run(s, createBooking, { clientId: eva, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-20T09:00', payment: { method: 'onsite' } }, asClient('2026-11-10T11:45', eva)).state;
    expect(later.messages.at(-1)?.status).not.toBe('skipped');
  });
});
