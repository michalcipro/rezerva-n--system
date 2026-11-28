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
  updateSettings,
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
