import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { ClinicState, Ctx } from '../src/domain/types';
import { createBooking, createClient, markCompleted, markNoShow, updateSettings } from '../src/engine/commands';
import { createBaseState } from '../src/engine/defaults';
import { runProcesses } from '../src/engine/processes';
import { clientCredit } from '../src/engine/selectors';
import { noShowConsequence } from '../src/screens/stats/today';

/**
 * Automatická docházka (Nastavení → Rezervace online) označí potvrzený termín po skončení jako proběhlý
 * a předpokládá platbu na místě kartou. Když recepce potom zapíše, že klient nepřišel, předpokládaná
 * platba neproběhla: nesmí zůstat v tržbách, poplatek za nedostavení je k úhradě a klient nedostane kredit.
 */

const staff = (now: string): Ctx => ({ now, actor: { role: 'reception', name: 'Recepce' } });
const owner = (now: string): Ctx => ({ now, actor: { role: 'owner', name: 'Majitelka', therapistId: 't_mala' } });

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

/** Termín na místě St 21. 10. 9:00–9:45, po skončení prošlý automatickou docházkou. */
function autoCompleted(noShowFeePct = 100): { s: ClinicState; clientId: string; bookingId: string } {
  let s = createBaseState('2026-01-01');
  if (noShowFeePct !== 100) s = run(s, updateSettings, { policy: { ...s.settings.policy, noShowFeePct } }, owner('2026-10-01T08:00')).state;
  const c = run(s, createClient, { firstName: 'Ota', lastName: 'Nepřišel', email: 'ota@example.com', phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } }, staff('2026-10-01T09:00'));
  s = c.state;
  const clientId = c.value as unknown as string;
  const b = run(s, createBooking, { clientId, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-10-21T09:00', payment: { method: 'onsite' } }, staff('2026-10-14T10:00'));
  s = b.state;
  const bookingId = b.value as unknown as string;
  s = run(s, runProcesses, {}, staff('2026-10-21T09:50')).state;
  return { s, clientId, bookingId };
}

const paymentsOf = (s: ClinicState, bookingId: string): number => s.payments.filter((p) => p.bookingId === bookingId).reduce((a, p) => a + p.amount, 0);

describe('automatická docházka a dodatečné nedostavení', () => {
  it('automatická docházka zapíše předpokládanou platbu kartou a označí ji', () => {
    const { s, bookingId } = autoCompleted();
    const b = s.bookings.find((x) => x.id === bookingId)!;
    expect(b.status).toBe('completed');
    expect(b.payment).toMatchObject({ paid: true, settledBy: 'card', autoSettled: true });
    expect(s.payments.filter((p) => p.bookingId === bookingId)).toEqual([expect.objectContaining({ method: 'card', amount: b.price, auto: true })]);
  });

  it('nedostavení po automatické docházce zruší předpokládanou platbu a poplatek je k úhradě', () => {
    const { s: before, clientId, bookingId } = autoCompleted();
    const price = before.bookings.find((x) => x.id === bookingId)!.price;
    expect(noShowConsequence(before, before.bookings.find((x) => x.id === bookingId)!, '2026-10-21T10:00')).not.toMatch(/uhrazené částky|na kredit/);
    const s = run(before, markNoShow, { bookingId }, staff('2026-10-21T10:00')).state;
    const b = s.bookings.find((x) => x.id === bookingId)!;
    expect(b.status).toBe('no_show');
    expect(paymentsOf(s, bookingId)).toBe(0);
    expect(b.payment.paid).toBe(false);
    expect(b.fee).toMatchObject({ amount: price, status: 'due', reason: 'no_show' });
    expect(clientCredit(s, clientId)).toBe(0);
  });

  it('s poplatkem 50 % klient nedostane „vrácený“ kredit z platby, která neproběhla', () => {
    const { s: before, clientId, bookingId } = autoCompleted(50);
    const s = run(before, markNoShow, { bookingId }, staff('2026-10-21T10:00')).state;
    const b = s.bookings.find((x) => x.id === bookingId)!;
    expect(paymentsOf(s, bookingId)).toBe(0);
    expect(b.fee).toMatchObject({ amount: Math.round(b.price / 2), status: 'due' });
    expect(clientCredit(s, clientId)).toBe(0);
  });

  it('oprava omylem zapsaného nedostavení zpět na proběhlo kredit nepřidá', () => {
    const { s: before, clientId, bookingId } = autoCompleted();
    let s = run(before, markNoShow, { bookingId }, staff('2026-10-21T10:00')).state;
    s = run(s, markCompleted, { bookingId, settleWith: 'cash' }, staff('2026-10-21T10:05')).state;
    const b = s.bookings.find((x) => x.id === bookingId)!;
    expect(b.status).toBe('completed');
    expect(b.fee).toBeUndefined();
    expect(clientCredit(s, clientId)).toBe(0);
    expect(s.payments.filter((p) => p.bookingId === bookingId)).toEqual([expect.objectContaining({ method: 'cash', amount: b.price })]);
  });

  it('platba zapsaná recepcí (ne automaticky) se při nedostavení dál chová jako zaplacená', () => {
    let s = createBaseState('2026-01-01');
    const c = run(s, createClient, { firstName: 'Iva', lastName: 'Zaplatila', email: 'iva@example.com', phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } }, staff('2026-10-01T09:00'));
    s = c.state;
    const clientId = c.value as unknown as string;
    const b = run(s, createBooking, { clientId, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-10-21T09:00', payment: { method: 'onsite' } }, staff('2026-10-14T10:00'));
    s = run(b.state, markCompleted, { bookingId: b.value as unknown as string, settleWith: 'cash' }, staff('2026-10-21T09:40')).state;
    s = run(s, markNoShow, { bookingId: b.value as unknown as string }, staff('2026-10-21T10:00')).state;
    const after = s.bookings.find((x) => x.id === (b.value as unknown as string))!;
    expect(paymentsOf(s, after.id)).toBe(after.price);
    expect(after.fee).toMatchObject({ status: 'paid' });
  });
});
