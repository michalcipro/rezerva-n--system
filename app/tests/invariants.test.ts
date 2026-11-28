import { produce } from 'immer';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Actor, Booking, ClinicState, Command, CommandResult, Ctx, Id, LocalDateTime, MoneyMethod, PaymentMethod } from '../src/domain/types';
import { availableSlots, daySchedule, workingIntervals } from '../src/engine/availability';
import type { IncomingPayment } from '../src/engine/bank';
import {
  acceptWaitlistOffer,
  adjustCredit,
  assignBankPayment,
  cancelBooking,
  cancelPackage,
  cancelPaymentRequest,
  cancelSession,
  confirmPaymentRequest,
  createBooking,
  createClient,
  createPaymentRequest,
  declineWaitlistOffer,
  extendPackage,
  ignoreBankPayment,
  importBankPayments,
  joinWaitlist,
  leaveWaitlist,
  markCompleted,
  markNoShow,
  markWithdrawalRefunded,
  notifyPaymentSent,
  payFee,
  receiveQrPayment,
  rescheduleBooking,
  sellPackage,
  settleBooking,
  topUpCredit,
  updateSettings,
  waiveFee,
  withdrawFromPackage,
  type BankImportReport,
  type CreateBookingInput,
  type PaymentRequestInput,
} from '../src/engine/commands';
import { createBaseState } from '../src/engine/defaults';
import { formatMoney } from '../src/engine/format';
import { groupSessionsOverview } from '../src/engine/groups';
import { sequentialIds, withIdGenerator } from '../src/engine/ids';
import { evaluateCancellation } from '../src/engine/policy';
import { runProcesses } from '../src/engine/processes';
import { pendingPaymentRequests } from '../src/engine/qr';
import { generateDemoState } from '../src/engine/seed';
import {
  bookingsOfClient,
  clientCredit,
  clientSummary,
  eligibleMakeups,
  eligiblePackages,
  getClient,
  getService,
  isOccupying,
  packageUsage,
  sessionFreeSpots,
  sessionParticipants,
  sessionsOnDate,
  upcomingBookingsOfClient,
} from '../src/engine/selectors';
import { computeStats, daySummary } from '../src/engine/stats';
import { addDays, addMinutes, combine, dateOf, minutesOf, startOfMonth, startOfWeek, timeFromMinutes } from '../src/engine/time';
import { packageEntryIndex, visitPaymentInfo, visitsOverview } from '../src/engine/visits';
import { bookingPaymentInfo, cancelState, clientPendingRequests, paymentOptions } from '../src/portal/logic';
import { packageEntry, paymentHint, scheduleSummary } from '../src/screens/calendar/model';
import { bookingMoneyNote, buildClientRows, debtItems, packageEntryNumber, stornoChip } from '../src/screens/clients/model';
import { creditBalances, soldPackageRows } from '../src/screens/settings/helpers';
import { capacityModel, hourlyOccupancy } from '../src/screens/stats/model';
import { activeOffers, dayLists, dueFees, makeupsDue, noShowConsequence, packagesExpiring, paymentsOn } from '../src/screens/stats/today';
import { rowStats } from '../src/screens/visits/model';

/**
 * Náhodné procházky: deterministický generátor (mulberry32) střídá realistické akce personálu a klientů
 * (rezervace, zrušení, přesuny, docházka, platby hotově / kartou / kreditem / permanentkou, dobití kreditu,
 * prodej permanentek, QR výzvy, platby z účtu párované podle VS i podle jména, čekací listina, automatické
 * procesy při posunu času…). Po každém kroku se kontrolují základní pravidla enginu (invarianty).
 *
 * Odmítnutá akce (ok: false) je v pořádku – stav se nemění, jako v aplikaci. Každé porušení se zapíše jednou
 * (pro každou entitu) i s historií akcí, které se jí týkaly, a testy na konci ukážou všechna porušení
 * jednotlivých pravidel. Procházka je deterministická: stejné semínko = stejné kroky i ID (sequentialIds).
 */

const SEEDS = [11, 23, 37, 53];
const STEPS = 300;
const START: LocalDateTime = '2026-12-02T10:24';

/* ------------------------------------------------------------------ */
/* Generátor náhodných čísel                                           */
/* ------------------------------------------------------------------ */

class Rng {
  private a: number;
  constructor(seed: number) {
    this.a = seed >>> 0;
  }
  next(): number {
    this.a = (this.a + 0x6d2b79f5) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(xs: readonly T[]): T | undefined {
    return xs.length ? xs[Math.floor(this.next() * xs.length)] : undefined;
  }
}

/* ------------------------------------------------------------------ */
/* Svět procházky                                                      */
/* ------------------------------------------------------------------ */

const RECEPTION: Actor = { role: 'reception', name: 'Recepce' };
const OWNER: Actor = { role: 'owner', name: 'Majitelka', therapistId: 't_mala' };
const SYSTEM: Actor = { role: 'owner', name: 'Systém' };
const BANK: Actor = { role: 'reception', name: 'Banka (Fio)' };
const clientActor = (id: Id): Actor => ({ role: 'client', name: 'Klient', clientId: id });
const therapistActor = (id: Id): Actor => ({ role: 'therapist', name: 'Terapeut', therapistId: id });

interface World {
  seed: number;
  s: ClinicState;
  now: LocalDateTime;
  rng: Rng;
  step: number;
  /** Klienti, kterých se týká většina akcí (aby se historie vrstvila). */
  hot: Id[];
  trace: string[];
  /** Entita → indexy v `trace`, které se jí týkaly. */
  touched: Map<Id, number[]>;
  sentBank: IncomingPayment[];
  bankSeq: number;
}

interface Violation {
  seed: number;
  step: number;
  detail: string;
  history: string[];
}

/** Porušení podle pravidla (klíč = název testu). */
const violations = new Map<string, Violation[]>();
/** Už nahlášené (pravidlo | semínko | entita) – každá entita jen jednou. */
const reported = new Set<string>();
/** Úspěšné / všechny pokusy podle akce a výsledky párování plateb z účtu (pokrytí procházky). */
const coverage = new Map<string, { ok: number; total: number }>();

function count(key: string, success: boolean): void {
  const c = coverage.get(key) ?? { ok: 0, total: 0 };
  c.total++;
  if (success) c.ok++;
  coverage.set(key, c);
}

const ID_RE = /\b(?:b|c|pk|pr|mk|w|p|l)_[a-z0-9_]+|\b(?:fio|stmt):[\w-]+/g;

function report(w: World, rule: string, entity: string, detail: string): void {
  const key = `${rule}|${w.seed}|${entity}`;
  if (reported.has(key)) return;
  reported.add(key);
  const ids = new Set([entity, ...(detail.match(ID_RE) ?? [])]);
  const steps = new Set<number>();
  for (const id of ids) for (const i of w.touched.get(id) ?? []) steps.add(i);
  const history = [...steps].sort((a, b) => a - b).slice(-12).map((i) => w.trace[i]);
  const list = violations.get(rule) ?? [];
  list.push({ seed: w.seed, step: w.step, detail, history });
  violations.set(rule, list);
}

/** Provede příkaz jako aplikace (Immer; při chybě zůstane původní stav) a zapíše ho do historie. */
function exec<I, R>(w: World, label: string, command: Command<I, R>, input: I, actor: Actor): CommandResult<R> | null {
  const ctx: Ctx = { now: w.now, actor };
  let result: CommandResult<R> | undefined;
  let next: ClinicState;
  try {
    next = produce(w.s, (d) => {
      result = command(d as ClinicState, input, ctx);
    });
  } catch (e) {
    report(w, RULES.noThrow, `${label}#${w.step}`, `${label} (${actor.role}, ${w.now}) vyhodil výjimku: ${e instanceof Error ? e.stack?.split('\n').slice(0, 3).join(' ') : String(e)}`);
    return null;
  }
  const r = result as CommandResult<R>;
  const name = label.split(' ')[0];
  count(name, r.ok);
  const value = r.ok && r.value !== undefined ? ` ${JSON.stringify(r.value)}` : '';
  w.trace.push(`[${w.seed}#${w.step} ${w.now} ${actor.role}] ${label} ${JSON.stringify(input)} → ${r.ok ? `ok${value.slice(0, 160)}` : `odmítnuto: ${r.error}`}`);
  const at = w.trace.length - 1;
  const ids = new Set([...(JSON.stringify(input).match(ID_RE) ?? []), ...(r.ok ? (value.match(ID_RE) ?? []) : [])]);
  for (const id of ids) w.touched.set(id, [...(w.touched.get(id) ?? []), at]);
  if (r.ok) w.s = next;
  return r;
}

const today = (w: World) => dateOf(w.now);

function pickClient(w: World): Id {
  const all = w.s.clients.filter((c) => !c.anonymizedAt);
  return (w.rng.chance(0.75) ? w.rng.pick(w.hot) : w.rng.pick(all)?.id) ?? all[0].id;
}

const money = (w: World): MoneyMethod => w.rng.pick(['cash', 'card', 'card', 'transfer', 'qr', 'online'] as const)!;

/* ------------------------------------------------------------------ */
/* Akce                                                                */
/* ------------------------------------------------------------------ */

/** Volba platby: v portálu z toho, co klientovi nabízí paymentOptions; jinak (a občas i v portálu) cokoli. */
function choosePayment(w: World, clientId: Id, serviceId: Id, start: LocalDateTime, asClient: boolean): CreateBookingInput['payment'] {
  if (asClient && w.rng.chance(0.8)) {
    const offered = paymentOptions(w.s, { clientId, serviceId, start, now: w.now }).filter((o) => !o.disabled);
    const o = w.rng.pick(offered);
    if (o) return { ...o.payment };
  }
  const methods: PaymentMethod[] = asClient ? ['onsite', 'online', 'qr', 'credit', 'package', 'makeup'] : ['onsite', 'onsite', 'credit', 'online', 'qr', 'package', 'makeup', 'free'];
  const method = w.rng.pick(methods)!;
  if (method === 'package') return { method, packageId: w.rng.pick(eligiblePackages(w.s, clientId, serviceId, dateOf(start), today(w)))?.id };
  if (method === 'makeup') return { method, makeupId: w.rng.pick(eligibleMakeups(w.s, clientId, serviceId, start, w.now))?.id };
  return { method };
}

const PAYMENT_ERRORS = [/permanentku/, /Na kreditu je/, /náhradu/];

/** Nová rezervace individuální služby (recepce nebo klient v portálu). */
function bookIndividual(w: World, asClient: boolean): void {
  const clientId = pickClient(w);
  const services = w.s.services.filter((x) => x.active && x.kind === 'individual' && (!asClient || x.onlineBookable));
  const svc = w.rng.pick(services)!;
  const date = addDays(today(w), w.rng.int(0, 8));
  const mode = asClient ? 'client' : 'staff';
  const slots = availableSlots(w.s, { serviceId: svc.id, therapistId: 'any', date, now: w.now, mode, clientId });
  let therapistId: Id;
  let start: LocalDateTime;
  const slot = w.rng.chance(0.85) ? w.rng.pick(slots) : undefined;
  if (slot) {
    therapistId = slot.therapistId;
    start = slot.start;
  } else {
    // libovolný čas v pracovní době – i obsazený (zkouší, že engine kolizi odmítne)
    therapistId = w.rng.pick(svc.therapistIds)!;
    const iv = w.rng.pick(workingIntervals(w.s, therapistId, date));
    if (!iv) return;
    const from = Math.ceil(minutesOf(iv.start) / 15) * 15;
    const to = minutesOf(iv.end) - svc.durationMin;
    if (to < from) return;
    start = combine(date, timeFromMinutes(from + 15 * w.rng.int(0, Math.floor((to - from) / 15))));
  }
  const payment = choosePayment(w, clientId, svc.id, start, asClient);
  const offered = asClient ? paymentOptions(w.s, { clientId, serviceId: svc.id, start, now: w.now }) : [];
  const r = exec(
    w,
    `createBooking ${svc.id}`,
    createBooking,
    { clientId, serviceId: svc.id, therapistId, start, payment, override: !asClient && w.rng.chance(0.5), channel: asClient ? 'online' : w.rng.pick(['recepce', 'telefon'] as const) },
    asClient ? clientActor(clientId) : RECEPTION,
  );
  // portál: co nabízí volba platby, to engine přijme (a co nenabízí / má zakázané, odmítne)
  if (asClient && r && (payment.method === 'credit' || payment.method === 'package' || payment.method === 'makeup')) {
    const option = offered.find((o) => o.payment.method === payment.method && (!payment.packageId || o.payment.packageId === payment.packageId) && (!payment.makeupId || o.payment.makeupId === payment.makeupId));
    const refusedForPayment = !r.ok && PAYMENT_ERRORS.some((re) => re.test(r.error));
    if (r.ok && (!option || option.disabled))
      report(w, RULES.predictions, `pay#${w.step}`, `portál nenabízel platbu ${JSON.stringify(payment)} (${option ? 'zakázaná' : 'chybí'}), engine rezervaci přijal (klient ${clientId}, kredit ${clientCredit(w.s, clientId)})`);
    if (refusedForPayment && option && !option.disabled)
      report(w, RULES.predictions, `pay#${w.step}`, `portál nabízel platbu ${JSON.stringify(payment)}, engine odmítl: ${!r.ok ? r.error : ''}`);
  }
}

/** Přihlášení na skupinovou lekci. */
function bookGroup(w: World, asClient: boolean): void {
  const sessions = [0, 1, 2, 3, 4, 5, 6].flatMap((k) => sessionsOnDate(w.s, addDays(today(w), k))).filter((x) => !x.cancelled && x.end > w.now);
  const ses = w.rng.pick(sessions);
  if (!ses) return;
  const clientId = pickClient(w);
  exec(
    w,
    `createBooking ${ses.serviceId}`,
    createBooking,
    { clientId, serviceId: ses.serviceId, therapistId: ses.therapistId, start: ses.start, sessionId: ses.id, payment: choosePayment(w, clientId, ses.serviceId, ses.start, asClient) },
    asClient ? clientActor(clientId) : RECEPTION,
  );
}

const confirmedAhead = (w: World): Booking[] => w.s.bookings.filter((b) => b.status === 'confirmed' && b.end > w.now);
const preferHot = (w: World, list: Booking[]): Booking | undefined => {
  const hot = list.filter((b) => w.hot.includes(b.clientId));
  return w.rng.pick(hot.length && w.rng.chance(0.7) ? hot : list);
};

/** Zrušení – klient v portálu nebo recepce, s volbou, kterou nabízí evaluateCancellation (jako dialog). */
function cancel(w: World): void {
  const b = preferHot(w, confirmedAhead(w));
  if (!b) return;
  const asClient = w.rng.chance(0.6);
  const role = asClient ? 'client' : 'staff';
  const ev = evaluateCancellation(w.s, b, w.now, role);
  const option = w.rng.pick(ev.options);
  const kind = option?.kind ?? w.rng.pick(['free', 'fee', 'excuse'] as const)!;
  const before = b;
  const r = exec(w, `cancelBooking ${kind}`, cancelBooking, { bookingId: b.id, option: kind, reason: 'procházka' }, asClient ? clientActor(b.clientId) : RECEPTION);
  // uvolněný termín dostali čekající e-mailem – někdo z nich ho hned potvrdí
  const offer = w.rng.pick(w.s.waitlist.filter((e) => e.status === 'offered' && e.offer?.start === b.start));
  if (r?.ok && offer?.offer && w.rng.chance(0.7)) {
    exec(w, 'acceptWaitlistOffer', acceptWaitlistOffer, { entryId: offer.id, payment: choosePayment(w, offer.clientId, offer.serviceId, offer.offer.start, true) }, clientActor(offer.clientId));
  }
  // dialog zrušení (CancelBookingDialog, portál BookingDetailScreen) ukazuje poplatek option.feeAmount
  if (r?.ok && option && kind === 'fee' && before.payment.method !== 'package' && before.payment.method !== 'makeup') {
    const fee = w.s.bookings.find((x) => x.id === b.id)?.fee;
    const shown = option.feeAmount;
    const recorded = fee?.status === 'waived' ? 0 : (fee?.amount ?? 0);
    if (shown !== recorded) report(w, RULES.predictions, b.id, `zrušení ${b.id} (${before.payment.method}): dialog ukázal poplatek ${shown} Kč, zapsáno ${JSON.stringify(fee)}`);
  }
}

/** Přesun termínu (recepce kamkoli, klient v bezplatné lhůtě nebo s omluvenkou). */
function reschedule(w: World): void {
  const b = preferHot(
    w,
    confirmedAhead(w).filter((x) => x.start > w.now),
  );
  if (!b) return;
  const asClient = w.rng.chance(0.5);
  const svc = getService(w.s, b.serviceId);
  if (!svc) return;
  if (svc.kind === 'group') {
    const sessions = [0, 1, 2, 3, 4, 5, 6].flatMap((k) => sessionsOnDate(w.s, addDays(today(w), k))).filter((x) => x.serviceId === svc.id && x.id !== b.sessionId);
    const ses = w.rng.pick(sessions);
    if (!ses) return;
    exec(w, 'rescheduleBooking group', rescheduleBooking, { bookingId: b.id, start: ses.start, sessionId: ses.id, useExcuse: asClient && w.rng.chance(0.5) }, asClient ? clientActor(b.clientId) : RECEPTION);
    return;
  }
  const date = addDays(today(w), w.rng.int(0, 8));
  const slot = w.rng.pick(
    availableSlots(w.s, { serviceId: b.serviceId, therapistId: w.rng.chance(0.5) ? b.therapistId : 'any', date, now: w.now, mode: asClient ? 'client' : 'staff', clientId: b.clientId, ignoreBookingId: b.id }),
  );
  if (!slot) return;
  exec(
    w,
    'rescheduleBooking',
    rescheduleBooking,
    { bookingId: b.id, start: slot.start, therapistId: slot.therapistId, override: !asClient && w.rng.chance(0.5), useExcuse: asClient && w.rng.chance(0.6) },
    asClient ? clientActor(b.clientId) : RECEPTION,
  );
}

/** Docházka: proběhlo (s úhradou na místě) – i oprava omylem zapsaného nedostavení. */
function complete(w: World): void {
  const list = w.s.bookings.filter((b) => (b.status === 'confirmed' && b.start <= w.now) || (b.status === 'no_show' && b.start > addDays(w.now, -14)));
  // oprava nedostavení u termínu s poplatkem k úhradě (případně už s QR výzvou k poplatku)
  const withFee = list.filter((b) => b.status === 'no_show' && b.fee?.status === 'due');
  const b = withFee.length && w.rng.chance(0.3) ? w.rng.pick(withFee) : preferHot(w, list);
  if (!b) return;
  const settleWith = w.rng.pick([null, null, 'card', 'cash', 'qr', 'transfer', 'credit'] as const) ?? null;
  const actor = w.rng.chance(0.1) ? therapistActor(b.therapistId) : RECEPTION;
  exec(w, `markCompleted ${b.status}`, markCompleted, { bookingId: b.id, settleWith }, actor);
}

/** Nedostavení – a kontrola, že dialog na Přehledu (noShowConsequence) popsal, co se opravdu zapsalo. */
function noShow(w: World): void {
  const list = w.s.bookings.filter((b) => (b.status === 'confirmed' || b.status === 'completed') && b.start <= w.now && b.start > addDays(w.now, -10));
  const b = preferHot(w, list);
  if (!b) return;
  const text = noShowConsequence(w.s, b, w.now);
  const r = exec(w, `markNoShow ${b.status}`, markNoShow, { bookingId: b.id }, RECEPTION);
  if (!r?.ok) return;
  const fee = w.s.bookings.find((x) => x.id === b.id)?.fee;
  if (!fee || fee.settledBy === 'package_entry') {
    if (!/propadne/.test(text)) report(w, RULES.predictions, b.id, `nedostavení ${b.id}: dialog „${text}“, zapsáno ${JSON.stringify(fee)}`);
    return;
  }
  const m = formatMoney(fee.amount);
  const ok =
    fee.status === 'waived'
      ? /Bez poplatku/.test(text)
      : fee.status === 'due'
        ? text.includes(`poplatek ${m}`) && /k úhradě/.test(text)
        : text.includes(m) && (/z kreditu/.test(text) || /Z uhrazené částky/.test(text));
  if (!ok) report(w, RULES.predictions, b.id, `nedostavení ${b.id} (${b.payment.method}): dialog „${text}“, zapsáno ${fee.status} ${fee.amount} Kč (${fee.pct} %)`);
}

function settle(w: World): void {
  const list = w.s.bookings.filter((b) => !b.payment.paid && (b.status === 'confirmed' || b.status === 'completed'));
  const b = preferHot(w, list);
  if (!b) return;
  const method = w.rng.chance(0.2) ? 'credit' : money(w);
  exec(w, `settleBooking ${method}`, settleBooking, { bookingId: b.id, method }, RECEPTION);
}

function fees(w: World): void {
  const due = w.s.bookings.filter((b) => b.fee?.status === 'due');
  const paid = w.s.bookings.filter((b) => b.fee?.status === 'paid');
  if (w.rng.chance(0.7)) {
    const b = w.rng.pick(due);
    if (b) exec(w, 'payFee', payFee, { bookingId: b.id, method: w.rng.chance(0.25) ? 'credit' : money(w) }, RECEPTION);
  } else {
    const b = w.rng.pick(w.rng.chance(0.5) ? due : paid);
    if (b) exec(w, 'waiveFee', waiveFee, { bookingId: b.id, reason: 'procházka' }, w.rng.chance(0.5) ? OWNER : RECEPTION);
  }
}

function credit(w: World): void {
  const clientId = pickClient(w);
  const roll = w.rng.next();
  if (roll < 0.55) exec(w, 'topUpCredit staff', topUpCredit, { clientId, amount: w.rng.pick([50, 500, 1000, 2000, 3000, 5000])!, method: money(w) }, RECEPTION);
  else if (roll < 0.8) exec(w, 'topUpCredit client', topUpCredit, { clientId, amount: w.rng.pick([500, 1500, 3000, 5000])!, method: 'online' }, clientActor(clientId));
  else exec(w, 'adjustCredit', adjustCredit, { clientId, amount: w.rng.pick([-2000, -500, -100, 100, 300])!, note: 'procházka' }, OWNER);
}

function packages(w: World): void {
  const clientId = pickClient(w);
  const roll = w.rng.next();
  const tpl = w.rng.pick(w.s.packageTemplates.filter((t) => t.active))!;
  const own = w.s.packages.filter((p) => p.clientId === clientId);
  if (roll < 0.45) {
    exec(w, 'sellPackage staff', sellPackage, { clientId, templateId: tpl.id, paidBy: w.rng.chance(0.25) ? 'credit' : money(w) }, RECEPTION);
  } else if (roll < 0.7) {
    const onlineTpl = w.rng.chance(0.5) ? (w.rng.pick(w.s.packageTemplates.filter((t) => t.active && t.withdrawalAllowed !== false)) ?? tpl) : tpl;
    exec(w, 'sellPackage client', sellPackage, { clientId, templateId: onlineTpl.id, paidBy: w.rng.chance(0.5) ? 'credit' : 'online' }, clientActor(clientId));
  } else if (roll < 0.8) {
    // odstoupení do 14 dnů od nákupu online (jen permanentky, u kterých to zákon dovoluje – ne zdravotní služby)
    const p = w.rng.pick(w.s.packages.filter((x) => x.onlinePurchase && !x.withdrawal && w.s.packageTemplates.find((t) => t.id === x.templateId)?.withdrawalAllowed !== false));
    if (p) exec(w, 'withdrawFromPackage', withdrawFromPackage, { packageId: p.id }, w.rng.chance(0.7) ? clientActor(p.clientId) : RECEPTION);
  } else if (roll < 0.86) {
    const p = w.rng.pick(w.s.packages.filter((x) => x.withdrawal && !x.withdrawal.refundedAt));
    if (p) exec(w, 'markWithdrawalRefunded', markWithdrawalRefunded, { packageId: p.id, method: w.rng.pick(['transfer', 'cash'] as const)! }, RECEPTION);
  } else if (roll < 0.94) {
    const p = w.rng.pick(own.filter((x) => !x.cancelled && packageUsage(w.s, x, today(w)).reserved === 0));
    if (p) exec(w, 'cancelPackage', cancelPackage, { packageId: p.id, refundToCredit: w.rng.chance(0.6) }, OWNER);
  } else {
    const p = w.rng.pick(own);
    if (p) exec(w, 'extendPackage', extendPackage, { packageId: p.id, days: w.rng.pick([7, 14, 30])!, reason: 'nemoc' }, RECEPTION);
  }
}

/** Vstup pro QR výzvu: termín, poplatek, permanentka nebo dobití kreditu. */
function requestInput(w: World, clientId: Id): PaymentRequestInput | null {
  const own = bookingsOfClient(w.s, clientId);
  const roll = w.rng.next();
  if (roll < 0.4) {
    const b = w.rng.pick(own.filter((x) => !x.payment.paid && (x.status === 'confirmed' || x.status === 'completed')));
    if (b) return { clientId, purpose: 'booking', bookingId: b.id };
  }
  if (roll < 0.6) {
    const b = w.rng.pick(own.filter((x) => x.fee?.status === 'due'));
    if (b) return { clientId, purpose: 'storno_fee', bookingId: b.id };
  }
  if (roll < 0.8) return { clientId, purpose: 'package', packageTemplateId: w.rng.pick(w.s.packageTemplates)!.id };
  return { clientId, purpose: 'credit_topup', amount: w.rng.pick([300, 1000, 3000, 5000])! };
}

function qr(w: World): void {
  const roll = w.rng.next();
  const pending = w.s.paymentRequests.filter((r) => r.status === 'pending');
  if (roll < 0.4) {
    const clientId = pickClient(w);
    const input = requestInput(w, clientId);
    if (!input) return;
    const asClient = w.rng.chance(0.6);
    exec(w, `createPaymentRequest ${input.purpose}`, createPaymentRequest, { ...input, sendEmail: w.rng.chance(0.5) }, asClient ? clientActor(clientId) : RECEPTION);
  } else if (roll < 0.62) {
    const r = w.rng.pick(pending);
    if (r) exec(w, `confirmPaymentRequest ${r.purpose}`, confirmPaymentRequest, { requestId: r.id }, RECEPTION);
  } else if (roll < 0.75) {
    const r = w.rng.pick(pending);
    if (r) exec(w, `cancelPaymentRequest ${r.purpose}`, cancelPaymentRequest, { requestId: r.id }, w.rng.chance(0.5) ? clientActor(r.clientId) : RECEPTION);
  } else if (roll < 0.9) {
    const clientId = pickClient(w);
    const input = requestInput(w, clientId);
    if (input) exec(w, `receiveQrPayment ${input.purpose}`, receiveQrPayment, input, RECEPTION);
  } else {
    const r = w.rng.pick(pending);
    if (r) exec(w, 'notifyPaymentSent', notifyPaymentSent, { requestId: r.id }, clientActor(r.clientId));
  }
}

const ascii = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Platby z účtu: podle VS, podle jména ve zprávě, starý VS, dobití převodem, cizí platba, duplicita. */
function bank(w: World): void {
  const date = today(w);
  const payments: IncomingPayment[] = [];
  const kinds: string[] = [];
  for (let i = w.rng.int(1, 3); i > 0; i--) {
    const id = `t${w.seed}x${++w.bankSeq}`;
    const pending = w.s.paymentRequests.filter((r) => r.status === 'pending' && dateOf(r.at) <= date);
    const roll = w.rng.next();
    if (roll < 0.35 && pending.length) {
      const r = w.rng.pick(pending)!;
      const c = getClient(w.s, r.clientId);
      const amount = w.rng.chance(0.7) ? r.amount : w.rng.chance(0.5) ? r.amount + w.rng.int(1, 400) : Math.max(1, r.amount - w.rng.int(50, 400));
      const vs = w.rng.chance(0.2) ? `00${r.vs}` : r.vs;
      payments.push({ id, date, amount, currency: 'CZK', vs, message: c && w.rng.chance(0.7) ? `${c.firstName} ${c.lastName}` : undefined, counterName: c ? `${c.lastName} ${c.firstName}`.toUpperCase() : undefined });
      kinds.push('vs');
    } else if (roll < 0.62 && pending.length) {
      const r = w.rng.pick(pending)!;
      const c = getClient(w.s, r.clientId);
      if (!c) continue;
      const message = w.rng.chance(0.5) ? `${c.firstName} ${c.lastName}` : ascii(`${c.lastName} ${c.firstName}`).toUpperCase();
      payments.push({ id, date, amount: w.rng.chance(0.65) ? r.amount : w.rng.int(1, 30) * 100, currency: 'CZK', message, counterName: w.rng.chance(0.3) ? message : 'PLATCE NEZNAMY' });
      kinds.push('jméno');
    } else if (roll < 0.72) {
      const r = w.rng.pick(w.s.paymentRequests.filter((x) => x.status !== 'pending'));
      if (!r) continue;
      payments.push({ id, date, amount: r.amount, currency: 'CZK', vs: r.vs });
      kinds.push('starý VS');
    } else if (roll < 0.86) {
      const c = getClient(w.s, pickClient(w))!;
      payments.push({ id, date, amount: w.rng.pick([500, 1000, 2000, 3000, 5000])!, currency: 'CZK', message: `${c.firstName} ${c.lastName}` });
      kinds.push('dobití');
    } else if (roll < 0.94 || !w.sentBank.length) {
      payments.push({ id, date, amount: w.rng.int(100, 20000), currency: 'CZK', message: w.rng.pick(['Nájem prosinec', 'Vratka od dodavatele', 'Pojišťovna'])!, counterName: 'DODAVATEL S.R.O.' });
      kinds.push('cizí');
    } else {
      payments.push(w.rng.pick(w.sentBank)!);
      kinds.push('duplicita');
    }
  }
  if (!payments.length) return;
  const r = exec(w, `importBankPayments ${kinds.join('+')}`, importBankPayments, { source: 'fio', payments }, BANK);
  if (r?.ok) {
    w.sentBank.push(...payments);
    const rep: BankImportReport = r.value;
    // jak se nové platby spárovaly (poznámka platby: „VS …“, „Jméno ve zprávě …“, „Majitel účtu …“)
    for (const bp of rep.imported ? w.s.bankPayments.slice(-rep.imported) : []) {
      if (bp.status === 'paired' && /^VS /.test(bp.note)) count('bank:podle VS', true);
      if (bp.status === 'paired' && /^(Jméno ve zprávě|Majitel účtu)/.test(bp.note)) count('bank:podle jména', true);
    }
    if (rep.paired) count('bank:spárováno', true);
    if (rep.credited) count('bank:na kredit', true);
    if (rep.unassigned) count('bank:k přiřazení', true);
    if (rep.duplicates) count('bank:duplicita', true);
  }
}

function bankManual(w: World): void {
  const bp = w.rng.pick(w.s.bankPayments.filter((b) => b.status === 'unassigned' || b.status === 'ignored'));
  if (!bp) return;
  if (bp.status === 'unassigned' && w.rng.chance(0.3)) {
    exec(w, 'ignoreBankPayment', ignoreBankPayment, { bankPaymentId: bp.id, reason: 'nepatří klientovi' }, RECEPTION);
    return;
  }
  const clientId = pickClient(w);
  const request = w.rng.chance(0.5) ? w.rng.pick(w.s.paymentRequests.filter((r) => r.status === 'pending' && r.clientId === clientId)) : undefined;
  exec(w, 'assignBankPayment', assignBankPayment, { bankPaymentId: bp.id, clientId, requestId: request?.id }, OWNER);
}

function waitlist(w: World): void {
  const roll = w.rng.next();
  const offered = w.s.waitlist.filter((x) => x.status === 'offered');
  if (roll < 0.45) {
    const clientId = pickClient(w);
    if (w.rng.chance(0.4)) {
      // plná lekce
      const full = groupSessionsOverview(w.s, today(w), addDays(today(w), 7), {}, w.now).filter((r) => r.free <= 0);
      const r = w.rng.pick(full);
      if (r) exec(w, 'joinWaitlist session', joinWaitlist, { clientId, serviceId: r.session.serviceId, therapistId: null, dateFrom: dateOf(r.session.start), sessionId: r.session.id }, clientActor(clientId));
      return;
    }
    // termín, který má někdo jiný (uvolní se, až ho zruší)
    const b = w.rng.pick(confirmedAhead(w).filter((x) => !x.sessionId && x.clientId !== clientId && x.start > w.now));
    if (!b) return;
    exec(w, 'joinWaitlist', joinWaitlist, { clientId, serviceId: b.serviceId, therapistId: w.rng.chance(0.5) ? b.therapistId : null, dateFrom: dateOf(b.start), dateTo: addDays(dateOf(b.start), w.rng.int(0, 2)) }, clientActor(clientId));
  } else if (roll < 0.85) {
    const e = w.rng.pick(offered);
    if (!e?.offer) return;
    const payment = choosePayment(w, e.clientId, e.serviceId, e.offer.start, true);
    exec(w, 'acceptWaitlistOffer', acceptWaitlistOffer, { entryId: e.id, payment }, clientActor(e.clientId));
  } else if (roll < 0.93) {
    const e = w.rng.pick(offered);
    if (e) exec(w, 'declineWaitlistOffer', declineWaitlistOffer, { entryId: e.id }, clientActor(e.clientId));
  } else {
    const e = w.rng.pick(w.s.waitlist.filter((x) => x.status === 'waiting' || x.status === 'offered'));
    if (e) exec(w, 'leaveWaitlist', leaveWaitlist, { entryId: e.id }, clientActor(e.clientId));
  }
}

/** Občasná změna nastavení majitelkou (storno podmínky, moduly) a zrušení lekce. */
function admin(w: World): void {
  const roll = w.rng.next();
  const p = w.s.settings.policy;
  if (roll < 0.3) exec(w, 'updateSettings noShowFeePct', updateSettings, { policy: { noShowFeePct: p.noShowFeePct === 100 ? 50 : 100 } }, OWNER);
  else if (roll < 0.5) exec(w, 'updateSettings packageLateHandling', updateSettings, { policy: { packageLateHandling: p.packageLateHandling === 'forfeit_entry' ? 'charge_fee' : 'forfeit_entry' } }, OWNER);
  else if (roll < 0.6) exec(w, 'updateSettings graceFirstLateCancel', updateSettings, { policy: { graceFirstLateCancel: !p.graceFirstLateCancel } }, OWNER);
  else if (roll < 0.8) exec(w, 'updateSettings credit', updateSettings, { modules: { credit: w.s.settings.modules.credit === false } }, OWNER);
  else {
    const ses = w.rng.pick([1, 2, 3].flatMap((k) => sessionsOnDate(w.s, addDays(today(w), k))).filter((x) => !x.cancelled));
    if (ses) exec(w, 'cancelSession', cancelSession, { sessionId: ses.id, reason: 'nemoc lektora' }, OWNER);
  }
}

const processes = (w: World): void => {
  exec(w, 'runProcesses', runProcesses, {}, SYSTEM);
};

const ACTIONS: [number, (w: World) => void][] = [
  [10, (w) => bookIndividual(w, false)],
  [9, (w) => bookIndividual(w, true)],
  [5, (w) => bookGroup(w, w.rng.chance(0.6))],
  [7, cancel],
  [4, reschedule],
  [4, complete],
  [3, noShow],
  [3, settle],
  [3, fees],
  [4, credit],
  [4, packages],
  [8, qr],
  [6, bank],
  [2, bankManual],
  [5, waitlist],
  [0.8, admin],
  [2, processes],
];
const TOTAL_WEIGHT = ACTIONS.reduce((s, [wt]) => s + wt, 0);

function step(w: World): void {
  let x = w.rng.next() * TOTAL_WEIGHT;
  for (const [weight, action] of ACTIONS) {
    x -= weight;
    if (x <= 0) {
      action(w);
      break;
    }
  }
  // čas běží dál; automatické procesy běží v aplikaci každou minutu (při ruční docházce jen část z nich má co dělat)
  const r = w.rng.next();
  w.now = addMinutes(w.now, r < 0.55 ? w.rng.int(1, 40) : r < 0.92 ? w.rng.int(40, 200) : w.rng.int(600, 1100));
  if (w.rng.chance(0.75)) processes(w);
}

/* ------------------------------------------------------------------ */
/* Pravidla                                                            */
/* ------------------------------------------------------------------ */

const RULES = {
  noThrow: 'příkazy nikdy nevyhodí výjimku',
  therapistOverlap: 'terapeut nemá dva překrývající se individuální termíny',
  clientOverlap: 'klient nemá dva překrývající se termíny',
  creditNonNegative: 'zůstatek kreditu není nikdy záporný',
  packageEntries: 'permanentka nemá čerpáno víc vstupů, než kolik jich má',
  paidRequest: 'zaplacená QR výzva odkazuje na existující záznam o platbě',
  pendingRequest: 'čekající QR výzva odpovídá stavu termínu / poplatku',
  bookingMoney: 'zaplacený termín má odpovídající peníze (platby, kredit, permanentka)',
  bank: 'platba z účtu spárovaná / připsaná na kredit má klienta a existující výzvu / záznam o platbě',
  capacity: 'skupinová lekce nemá víc účastníků než míst',
  makeups: 'náhrada a náhradní termín na sebe odkazují',
  waitlist: 'čekací listina odkazuje na existující nabídku / rezervaci',
  screens: 'obrazovky ukazují stejná čísla',
  selectors: 'výpočty pro obrazovky nevyhodí výjimku',
  predictions: 'dialog ukazuje to, co příkaz opravdu udělá',
} as const;

type Finding = [entity: string, detail: string];

function overlaps(list: Booking[], label: (a: Booking, b: Booking) => string): Finding[] {
  const out: Finding[] = [];
  const sorted = [...list].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  let open: Booking | null = null;
  for (const b of sorted) {
    if (open && b.start < open.end) out.push([b.id, label(open, b)]);
    if (!open || b.end > open.end) open = b;
  }
  return out;
}

const describeBooking = (b: Booking): string => `${b.id} ${b.start.slice(5)}–${b.end.slice(11)} ${b.status}${b.sessionId ? ` lekce ${b.sessionId}` : ''}`;

function checkOverlaps(s: ClinicState): { therapist: Finding[]; client: Finding[] } {
  const byTherapist = new Map<string, Booking[]>();
  const byClient = new Map<Id, Booking[]>();
  for (const b of s.bookings) {
    if (!isOccupying(b.status)) continue;
    if (!b.sessionId) {
      const k = `${b.therapistId}|${dateOf(b.start)}`;
      byTherapist.set(k, [...(byTherapist.get(k) ?? []), b]);
    }
    byClient.set(b.clientId, [...(byClient.get(b.clientId) ?? []), b]);
  }
  const therapist: Finding[] = [];
  for (const [k, list] of byTherapist) {
    therapist.push(...overlaps(list, (a, b) => `${k.split('|')[0]}: ${describeBooking(a)} × ${describeBooking(b)}`));
    // individuální termín přes skupinovou lekci téhož lektora
    const [tid, date] = k.split('|');
    for (const ses of sessionsOnDate(s, date)) {
      if (ses.therapistId !== tid || ses.cancelled) continue;
      for (const b of list) if (b.start < ses.end && ses.start < b.end) therapist.push([b.id, `${tid}: ${describeBooking(b)} × lekce ${ses.id}`]);
    }
  }
  const client: Finding[] = [];
  for (const [id, list] of byClient) client.push(...overlaps(list, (a, b) => `klient ${id}: ${describeBooking(a)} × ${describeBooking(b)}`));
  return { therapist, client };
}

function checkCredit(s: ClinicState): Finding[] {
  const out: Finding[] = [];
  for (const [id, v] of creditBalances(s)) if (v < 0) out.push([id, `klient ${id} má zůstatek kreditu ${v} Kč`]);
  return out;
}

function checkPackages(s: ClinicState, now: LocalDateTime): Finding[] {
  const out: Finding[] = [];
  for (const p of s.packages) {
    const u = packageUsage(s, p, dateOf(now));
    if (u.used + u.forfeited + u.reserved > u.total)
      out.push([p.id, `permanentka ${p.id} (${p.name}, klient ${p.clientId}): ${u.total} vstupů, čerpáno ${u.used} + propadlé ${u.forfeited} + rezervované ${u.reserved}`]);
  }
  return out;
}

function checkRequests(s: ClinicState): { paid: Finding[]; pending: Finding[] } {
  const paid: Finding[] = [];
  const pending: Finding[] = [];
  const payments = new Map(s.payments.map((p) => [p.id, p]));
  const bookings = new Map(s.bookings.map((b) => [b.id, b]));
  const pendingByBooking = new Map<Id, number>();
  for (const r of s.paymentRequests) {
    if (r.status === 'paid') {
      const rec = r.paymentId ? payments.get(r.paymentId) : undefined;
      if (!rec) paid.push([r.id, `výzva ${r.id} (${r.purpose}, ${r.amount} Kč, VS ${r.vs}) je zaplacená, ale záznam o platbě ${r.paymentId ?? '(chybí)'} neexistuje`]);
      else if (rec.clientId !== r.clientId) paid.push([r.id, `výzva ${r.id} klienta ${r.clientId} ukazuje na platbu ${rec.id} klienta ${rec.clientId}`]);
    }
    if (r.status !== 'pending') continue;
    const b = r.bookingId ? bookings.get(r.bookingId) : undefined;
    if (r.purpose === 'booking') {
      pendingByBooking.set(r.bookingId ?? '', (pendingByBooking.get(r.bookingId ?? '') ?? 0) + 1);
      if (!b || b.payment.paid || (b.status !== 'confirmed' && b.status !== 'completed'))
        pending.push([r.id, `výzva ${r.id} k termínu ${r.bookingId} čeká na platbu, ale termín je ${b?.status ?? 'smazaný'}, zaplaceno ${b?.payment.paid}`]);
    }
    if (r.purpose === 'storno_fee' && b?.fee?.status !== 'due')
      pending.push([r.id, `výzva ${r.id} k poplatku termínu ${r.bookingId} čeká na platbu, ale termín poplatek k úhradě nemá (${b?.status}, poplatek ${JSON.stringify(b?.fee ?? null)})`]);
  }
  for (const b of s.bookings) {
    if ((b.status === 'confirmed' || b.status === 'completed') && b.payment.method === 'qr' && !b.payment.paid && (pendingByBooking.get(b.id) ?? 0) !== 1)
      pending.push([b.id, `termín ${b.id} čeká na QR platbu, čekajících výzev k němu je ${pendingByBooking.get(b.id) ?? 0}`]);
  }
  return { paid, pending };
}

/**
 * Peníze k termínu: přijaté platby (úhrada, poplatek) minus pohyby kreditu k termínu (stržení −, vrácení +).
 * Podle stavu termínu musí sedět s tím, co klient za termín opravdu zaplatil:
 *  - potvrzený / proběhlý: zaplacená cena (na místě, QR, online, z kreditu), u permanentky a zdarma 0,
 *  - nedostavení / pozdní storno: uhrazený poplatek (kromě propadlého vstupu z permanentky),
 *  - omluvený: předplacená částka zůstává (je z ní náhradní termín), zrušený: 0 (vše vráceno).
 * Náhradní termín (method makeup) se platí z omluveného termínu – sám nemá žádné peníze.
 */
function checkBookingMoney(s: ClinicState): Finding[] {
  const out: Finding[] = [];
  const paid = new Map<Id, number>();
  const ledger = new Map<Id, number>();
  for (const p of s.payments) if (p.bookingId) paid.set(p.bookingId, (paid.get(p.bookingId) ?? 0) + p.amount);
  for (const e of s.ledger) if (e.bookingId) ledger.set(e.bookingId, (ledger.get(e.bookingId) ?? 0) + e.amount);
  const makeups = new Map(s.makeups.map((m) => [m.id, m]));
  const packages = new Map(s.packages.map((p) => [p.id, p]));
  for (const b of s.bookings) {
    const m = b.payment.method;
    const P = Math.round(paid.get(b.id) ?? 0);
    const L = Math.round(ledger.get(b.id) ?? 0);
    const net = P - L;
    const what = `termín ${b.id} (${b.status}, ${m}, zaplaceno ${b.payment.paid} ${b.payment.paidAmount}/${b.price} Kč, poplatek ${JSON.stringify(b.fee ?? null)}): platby ${P} Kč, kredit ${L} Kč`;
    const active = b.status === 'confirmed' || b.status === 'completed';
    if (active && (m === 'credit' || m === 'online' || m === 'package' || m === 'makeup' || m === 'free') && !b.payment.paid) out.push([b.id, `${what} – nezaplacený, i když se platí předem`]);
    if (active && m === 'package') {
      const pkg = b.payment.packageId ? packages.get(b.payment.packageId) : undefined;
      if (!pkg || pkg.clientId !== b.clientId) out.push([b.id, `${what} – permanentka ${b.payment.packageId} neexistuje nebo patří jinému klientovi`]);
    }
    if (active && m === 'makeup') {
      const right = b.payment.makeupId ? makeups.get(b.payment.makeupId) : undefined;
      if (!right || right.clientId !== b.clientId) out.push([b.id, `${what} – náhrada ${b.payment.makeupId} neexistuje nebo patří jinému klientovi`]);
    }
    if (m === 'makeup') {
      if (active && net !== 0) out.push([b.id, `${what} – náhradní termín nemá mít vlastní peníze (klient zaplatil ${net} Kč)`]);
      continue;
    }
    let expected: number;
    switch (b.status) {
      case 'confirmed':
      case 'completed':
        expected = m === 'package' || m === 'free' || !b.payment.paid ? 0 : b.payment.paidAmount;
        if (m === 'credit' && P !== 0) out.push([b.id, `${what} – termín placený kreditem má záznam o přijetí peněz`]);
        break;
      case 'no_show':
      case 'late_cancelled':
        expected = b.fee?.status === 'paid' && b.fee.settledBy !== 'package_entry' ? b.fee.amount : 0;
        break;
      case 'excused':
        expected = m !== 'package' && b.payment.paid ? b.payment.paidAmount : 0;
        break;
      default:
        expected = 0;
    }
    if (net !== expected) out.push([b.id, `${what} – klient za termín zaplatil ${net} Kč, podle stavu termínu má ${expected} Kč`]);
  }
  return out;
}

function checkBank(s: ClinicState): Finding[] {
  const out: Finding[] = [];
  const requests = new Map(s.paymentRequests.map((r) => [r.id, r]));
  const linked = new Map<Id, number[]>();
  for (const p of s.payments) if (p.bankPaymentId) linked.set(p.bankPaymentId, [...(linked.get(p.bankPaymentId) ?? []), p.amount]);
  const requestUse = new Map<Id, string[]>();
  for (const bp of s.bankPayments) {
    const recs = linked.get(bp.id) ?? [];
    const total = recs.reduce((a, x) => a + x, 0);
    const what = `platba z účtu ${bp.id} (${bp.status}, ${bp.amount} Kč, VS ${bp.vs ?? '-'}, klient ${bp.clientId ?? '-'}, výzva ${bp.requestId ?? '-'}; „${bp.note}“)`;
    if (bp.requestId) requestUse.set(bp.requestId, [...(requestUse.get(bp.requestId) ?? []), bp.id]);
    if (bp.status === 'paired' || bp.status === 'credited') {
      if (!bp.clientId || !getClient(s, bp.clientId)) out.push([bp.id, `${what} – chybí klient`]);
      if (bp.requestId) {
        const r = requests.get(bp.requestId);
        if (!r) out.push([bp.id, `${what} – výzva neexistuje`]);
        else if (r.status !== 'paid') out.push([bp.id, `${what} – výzva je ${r.status}`]);
        else if (r.clientId !== bp.clientId) out.push([bp.id, `${what} – výzva patří klientovi ${r.clientId}`]);
      }
      if (bp.status === 'credited' && Math.round(total) !== Math.round(bp.amount)) out.push([bp.id, `${what} – na kredit připsáno ${total} Kč`]);
      if (bp.status === 'paired' && !bp.requestId && !recs.length) out.push([bp.id, `${what} – spárovaná bez výzvy i bez záznamu o platbě`]);
      if (total > bp.amount + 0.5) out.push([bp.id, `${what} – zapsáno víc peněz (${total} Kč), než přišlo`]);
    } else if (recs.length) out.push([bp.id, `${what} – nevyřízená platba už má záznamy o platbě (${total} Kč)`]);
  }
  for (const [rid, bps] of requestUse) if (bps.length > 1) out.push([rid, `výzva ${rid} je spárovaná s více platbami z účtu: ${bps.join(', ')}`]);
  return out;
}

function checkCapacity(s: ClinicState, now: LocalDateTime): Finding[] {
  const out: Finding[] = [];
  for (let k = -7; k <= 10; k++) {
    for (const ses of sessionsOnDate(s, addDays(dateOf(now), k))) {
      const n = sessionParticipants(s, ses.id).length;
      if (n > ses.capacity) out.push([ses.id, `lekce ${ses.id}: ${n} účastníků, kapacita ${ses.capacity}`]);
    }
  }
  return out;
}

function checkMakeups(s: ClinicState): Finding[] {
  const out: Finding[] = [];
  const bookings = new Map(s.bookings.map((b) => [b.id, b]));
  for (const m of s.makeups) {
    const src = bookings.get(m.sourceBookingId);
    if (!src || src.status !== 'excused') out.push([m.id, `náhrada ${m.id}: zdrojový termín ${m.sourceBookingId} je ${src?.status ?? 'smazaný'}`]);
    if (m.status === 'used') {
      const used = m.usedBookingId ? bookings.get(m.usedBookingId) : undefined;
      if (!used || used.payment.makeupId !== m.id) out.push([m.id, `náhrada ${m.id} je využitá termínem ${m.usedBookingId}, ten ji ale neuvádí`]);
    }
  }
  for (const b of s.bookings) {
    if (b.payment.method !== 'makeup' || !isOccupying(b.status)) continue;
    const m = s.makeups.find((x) => x.id === b.payment.makeupId);
    if (!m || m.status !== 'used' || m.usedBookingId !== b.id) out.push([b.id, `náhradní termín ${b.id}: náhrada ${b.payment.makeupId} je ${m?.status ?? 'smazaná'}, využitá termínem ${m?.usedBookingId ?? '-'}`]);
  }
  return out;
}

function checkWaitlist(s: ClinicState): Finding[] {
  const out: Finding[] = [];
  const bookings = new Map(s.bookings.map((b) => [b.id, b]));
  for (const e of s.waitlist) {
    if (e.status === 'offered' && !e.offer) out.push([e.id, `čekající ${e.id} má nabídku bez termínu`]);
    if (e.status !== 'offered' && e.offer) out.push([e.id, `čekající ${e.id} (${e.status}) má pořád nabídku`]);
    if (e.status === 'booked') {
      const b = e.bookingId ? bookings.get(e.bookingId) : undefined;
      if (!b || b.clientId !== e.clientId) out.push([e.id, `čekající ${e.id} je „rezervováno“, rezervace ${e.bookingId} ale neexistuje / patří jinému klientovi`]);
    }
  }
  return out;
}

/** Stejný údaj na různých obrazovkách (zkrácená sada z consistency.test.ts – po každém kroku). */
function checkScreens(s: ClinicState, now: LocalDateTime): Finding[] {
  const out: Finding[] = [];
  const day = dateOf(now);
  const rows = buildClientRows(s, now);
  const balances = creditBalances(s);
  let feeTotal = 0;
  let pendingTotal = 0;
  for (const r of rows) {
    const id = r.client.id;
    const card = clientSummary(s, id, now);
    const items = debtItems(s, id);
    feeTotal += items.filter((i) => i.kind === 'fee').reduce((a, i) => a + i.amount, 0);
    const credits = [card.credit, r.credit, balances.get(id) ?? 0, clientCredit(s, id)];
    if (new Set(credits).size > 1) out.push([id, `kredit klienta ${id}: karta ${credits[0]}, seznam ${credits[1]}, přehled ${credits[2]}, portál ${credits[3]}`]);
    const debts = [card.debt, r.debt, Math.round(items.reduce((a, i) => a + i.amount, 0))];
    if (new Set(debts).size > 1) out.push([id, `dluh klienta ${id}: karta ${debts[0]}, seznam ${debts[1]}, položky ${debts[2]}`]);
    const upcoming = upcomingBookingsOfClient(s, id, now);
    if (card.upcoming !== upcoming.length || (card.nextBooking?.start ?? null) !== (r.next?.start ?? null))
      out.push([id, `nadcházející klienta ${id}: karta ${card.upcoming} (${card.nextBooking?.start}), portál ${upcoming.length}, seznam ${r.next?.start}`]);
    const portal = clientPendingRequests(s, id);
    pendingTotal += portal.reduce((a, q) => a + q.amount, 0);
    if (portal.map((q) => q.id).join() !== pendingPaymentRequests(s, id).map((q) => q.id).join()) out.push([id, `čekající QR klienta ${id}: karta a portál se liší`]);
  }
  const fees = dueFees(s);
  if (fees.total !== feeTotal) out.push(['fees', `neuhrazené poplatky: Přehled ${fees.total}, karty klientů ${feeTotal}`]);
  // neuhrazený poplatek (Přehled, karta klienta) je ve Vstupech a platbách „Nezaplaceno“
  for (const { booking } of fees.items) {
    const info = visitPaymentInfo(s, booking, day, now);
    if (info.payState !== 'unpaid')
      out.push([booking.id, `poplatek ${booking.fee?.amount} Kč k termínu ${booking.id} (${booking.status}, ${booking.payment.method}) je na Přehledu neuhrazený, ve Vstupech a platbách „${info.payState}“ („${info.detail}“)`]);
  }
  const allPending = pendingPaymentRequests(s).reduce((a, q) => a + q.amount, 0);
  if (allPending !== pendingTotal) out.push(['pending', `čekající QR: Přehled ${allPending}, portály klientů ${pendingTotal}`]);
  // pořadí vstupu z permanentky
  const index = packageEntryIndex(s);
  for (const b of s.bookings) {
    if (!b.payment.packageId) continue;
    const cal = packageEntry(s, b, day)?.index || null;
    const card = packageEntryNumber(s, b)?.n ?? null;
    const visits = index.get(b.id) ?? null;
    if (cal !== card || card !== visits) out.push([b.id, `vstup ${b.id} permanentky ${b.payment.packageId}: kalendář ${cal}, karta klienta ${card}, Vstupy a platby ${visits}`]);
  }
  // volná místa ve skupinách
  for (const r of groupSessionsOverview(s, day, addDays(day, 7), {}, now)) {
    if (r.free !== sessionFreeSpots(s, r.session)) out.push([r.session.id, `lekce ${r.session.id}: Přehled ${r.free} volných, rezervace ${sessionFreeSpots(s, r.session)}`]);
  }
  // dnešní den: Přehled / kalendář (všichni) / kalendář s výběrem terapeutů
  const ds = daySummary(s, day, now);
  const ss = scheduleSummary(s, s.therapists.filter((t) => t.active).map((t) => t.id), [day], now);
  if (ds.bookings !== ss.bookings || ds.occupancy !== ss.occupancy || ds.groupParticipants !== ss.groupParticipants)
    out.push([`den ${day}`, `den ${day}: kalendář ${JSON.stringify([ds.bookings, ds.occupancy, ds.groupParticipants])}, výběr terapeutů ${JSON.stringify([ss.bookings, ss.occupancy, ss.groupParticipants])}`]);
  return out;
}

/** Výpočty, které volají obrazovky – nesmí spadnout na žádném stavu. */
function exerciseSelectors(w: World): void {
  const { s, now } = w;
  const day = dateOf(now);
  const week = { from: startOfWeek(day), to: addDays(startOfWeek(day), 7) };
  daySchedule(s, day, now);
  dayLists(s, day, now, null);
  activeOffers(s, now);
  makeupsDue(s, now, 14);
  packagesExpiring(s, day, 14);
  paymentsOn(s, day);
  hourlyOccupancy(s, day, null);
  capacityModel(s, week, { therapistId: null, categoryId: null });
  soldPackageRows(s, day);
  const ov = visitsOverview(s, { ...week, therapistId: null, serviceId: null, kinds: null, status: 'all', unpaidOnly: false }, day, now);
  for (const b of w.hot.flatMap((id) => bookingsOfClient(s, id))) {
    bookingMoneyNote(s, b);
    visitPaymentInfo(s, b, day, now);
    paymentHint(s, b, day);
    bookingPaymentInfo(s, b, now);
    if (b.status === 'confirmed' && b.end > now) {
      cancelState(s, b, now);
      stornoChip(s, b, now);
    }
    if (b.start <= now && (b.status === 'confirmed' || b.status === 'completed')) noShowConsequence(s, b, now);
  }
  const svc = w.rng.pick(s.services.filter((x) => x.active))!;
  paymentOptions(s, { clientId: w.hot[0], serviceId: svc.id, start: combine(addDays(day, 1), '09:00'), now });
  if (w.step % 10 === 0) computeStats(s, { from: startOfMonth(day), to: addDays(day, 1) }, now);
  // tržba jednorázových vstupů (Vstupy a platby) = peníze přijaté za tyto termíny
  const net = new Map<Id, number>();
  for (const p of s.payments) if (p.bookingId) net.set(p.bookingId, (net.get(p.bookingId) ?? 0) + p.amount);
  for (const e of s.ledger) if (e.bookingId) net.set(e.bookingId, (net.get(e.bookingId) ?? 0) - e.amount);
  const single = ov.rows.filter((r) => r.info.kind === 'single' && r.info.payState === 'paid');
  const received = Math.round(single.reduce((a, r) => a + (net.get(r.booking.id) ?? 0), 0));
  if (received !== ov.totals.singleRevenue) {
    for (const r of single) {
      const got = Math.round(net.get(r.booking.id) ?? 0);
      if (got !== Math.round(r.info.amount))
        report(w, RULES.screens, r.booking.id, `Vstupy a platby: vstup ${r.booking.id} (${r.booking.status}, ${r.booking.payment.method}) má tržbu ${r.info.amount} Kč („${r.info.detail}“), za termín přijato ${got} Kč`);
    }
  }
}

function checkAll(w: World): void {
  const { s, now } = w;
  const run = (rule: string, findings: () => Finding[]): void => {
    try {
      for (const [entity, detail] of findings()) report(w, rule, entity, detail);
    } catch (e) {
      report(w, RULES.selectors, `${rule}#${w.step}`, `${rule}: ${e instanceof Error ? e.stack?.split('\n').slice(0, 3).join(' ') : String(e)}`);
    }
  };
  const ov = checkOverlaps(s);
  run(RULES.therapistOverlap, () => ov.therapist);
  run(RULES.clientOverlap, () => ov.client);
  run(RULES.creditNonNegative, () => checkCredit(s));
  run(RULES.packageEntries, () => checkPackages(s, now));
  const req = checkRequests(s);
  run(RULES.paidRequest, () => req.paid);
  run(RULES.pendingRequest, () => req.pending);
  run(RULES.bookingMoney, () => checkBookingMoney(s));
  run(RULES.bank, () => checkBank(s));
  run(RULES.capacity, () => checkCapacity(s, now));
  run(RULES.makeups, () => checkMakeups(s));
  run(RULES.waitlist, () => checkWaitlist(s));
  run(RULES.screens, () => checkScreens(s, now));
  try {
    exerciseSelectors(w);
  } catch (e) {
    report(w, RULES.selectors, `selektory#${w.step}`, `${e instanceof Error ? e.stack?.split('\n').slice(0, 4).join(' ') : String(e)}`);
  }
}

function walk(seed: number): World {
  const restore = withIdGenerator(sequentialIds(`s${seed}`));
  try {
    const s = generateDemoState(START, { clients: 40, weeksBack: 1, daysAhead: 10, seed });
    const rng = new Rng(seed);
    const martin = s.clients.find((c) => c.firstName === 'Martin' && c.lastName === 'Dvořák');
    const hot = [...new Set([martin?.id, ...Array.from({ length: 12 }, () => rng.pick(s.clients)!.id)].filter((x): x is Id => !!x))].slice(0, 10);
    const w: World = { seed, s, now: START, rng, step: 0, hot, trace: [], touched: new Map(), sentBank: [], bankSeq: 0 };
    // jedna procházka s ruční docházkou (bez automatického „proběhlo“ a předpokládané platby kartou)
    if (seed === SEEDS[2]) exec(w, 'updateSettings autoCompletePast', updateSettings, { bookingRules: { autoCompletePast: false } }, OWNER);
    checkAll(w);
    for (w.step = 1; w.step <= STEPS; w.step++) {
      step(w);
      checkAll(w);
    }
    return w;
  } finally {
    restore();
  }
}

/* ------------------------------------------------------------------ */
/* Testy                                                               */
/* ------------------------------------------------------------------ */

const formatViolations = (list: Violation[] | undefined): string[] =>
  (list ?? []).slice(0, 6).map((v) => [`semínko ${v.seed}, krok ${v.step}: ${v.detail}`, ...v.history.map((h) => `    ${h}`)].join('\n'));

describe('náhodné procházky – invarianty enginu', () => {
  beforeAll(() => {
    for (const seed of SEEDS) walk(seed);
  }, 120_000);

  for (const rule of Object.values(RULES)) {
    it(rule, () => {
      expect(formatViolations(violations.get(rule))).toEqual([]);
    });
  }

  it('procházky opravdu zkoušejí všechny akce (každá aspoň jednou úspěšně)', () => {
    const expected = [
      'createBooking',
      'cancelBooking',
      'rescheduleBooking',
      'markCompleted',
      'markNoShow',
      'settleBooking',
      'payFee',
      'waiveFee',
      'topUpCredit',
      'adjustCredit',
      'sellPackage',
      'withdrawFromPackage',
      'cancelPackage',
      'createPaymentRequest',
      'confirmPaymentRequest',
      'cancelPaymentRequest',
      'receiveQrPayment',
      'notifyPaymentSent',
      'importBankPayments',
      'assignBankPayment',
      'joinWaitlist',
      'acceptWaitlistOffer',
      'runProcesses',
      'updateSettings',
      'bank:spárováno',
      'bank:podle VS',
      'bank:podle jména',
      'bank:na kredit',
      'bank:k přiřazení',
      'bank:duplicita',
    ];
    const missing = expected.filter((k) => !(coverage.get(k)?.ok ?? 0));
    expect(missing, JSON.stringify(Object.fromEntries(coverage))).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Malé deterministické scénáře k porušeným pravidlům                  */
/* ------------------------------------------------------------------ */

/**
 * Stejná pravidla jako v procházkách, ale na nejkratší posloupnosti kroků, která je poruší – aby šla chyba snadno
 * zopakovat. Prázdná klinika s výchozím nastavením (createBaseState) a QR účtem, jedna klientka.
 */
describe('nejkratší cesty k porušení pravidel', () => {
  const at = (now: LocalDateTime, actor: Actor = RECEPTION): Ctx => ({ now, actor });

  function attempt<I, R>(s: ClinicState, command: Command<I, R>, input: I, ctx: Ctx): { s: ClinicState; ok: boolean; value?: R } {
    let result: CommandResult<R> | undefined;
    const next = produce(s, (d) => {
      result = command(d as ClinicState, input, ctx);
    });
    return result?.ok ? { s: next, ok: true, value: result.value } : { s, ok: false };
  }

  function must<I, R>(s: ClinicState, command: Command<I, R>, input: I, ctx: Ctx): { s: ClinicState; value: R } {
    const r = attempt(s, command, input, ctx);
    if (!r.ok) throw new Error(`příkaz odmítnut: ${JSON.stringify(input)}`);
    return { s: r.s, value: r.value as R };
  }

  function clinic(): { s: ClinicState; eva: Id; petr: Id } {
    let s = must(createBaseState('2026-01-01'), updateSettings, { payments: { accountNumber: '19-2000145399/0800' } }, at('2026-11-01T08:00', OWNER)).s;
    const consents = { gdpr: true, health: false, marketingEmail: false, sms: false };
    const eva = must(s, createClient, { firstName: 'Eva', lastName: 'Testová', email: 'eva@example.cz', phone: '', consents }, at('2026-11-01T09:00'));
    s = eva.s;
    const petr = must(s, createClient, { firstName: 'Petr', lastName: 'Zkušební', email: 'petr@example.cz', phone: '', consents }, at('2026-11-01T09:05'));
    return { s: petr.s, eva: eva.value, petr: petr.value };
  }

  /** Platby k termínu minus pohyby kreditu k termínu = co klient za termín opravdu zaplatil. */
  const netPaid = (s: ClinicState, bookingId: Id): number =>
    s.payments.filter((p) => p.bookingId === bookingId).reduce((a, p) => a + p.amount, 0) - s.ledger.filter((e) => e.bookingId === bookingId).reduce((a, e) => a + e.amount, 0);

  const fyzio = (clientId: Id, start: LocalDateTime, payment: CreateBookingInput['payment'], therapistId = 't_mala'): CreateBookingInput => ({ clientId, serviceId: 's_fyzio45', therapistId, start, payment });

  it(`${RULES.packageEntries}: omluvený vstup se vrátí na permanentku a ještě z něj vznikne náhrada`, () => {
    let { s, eva } = clinic();
    const pk = must(s, sellPackage, { clientId: eva, templateId: 'pt_fyzio5', paidBy: 'cash' }, at('2026-11-02T09:00'));
    s = pk.s;
    const ids: Id[] = [];
    for (const day of ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16']) {
      const b = must(s, createBooking, fyzio(eva, `${day}T09:00`, { method: 'package', packageId: pk.value }), at('2026-11-02T10:00'));
      s = b.s;
      ids.push(b.value);
    }
    // klientka první termín 10 h předem omluví (nemoc) – dostane náhradu a vstup se „vrátí“
    s = must(s, cancelBooking, { bookingId: ids[0], option: 'excuse', reason: 'nemoc' }, at('2026-11-09T23:00', clientActor(eva))).s;
    // recepce jí na „vrácený“ vstup objedná další termín a pak i náhradní termín za omluvený
    s = attempt(s, createBooking, fyzio(eva, '2026-11-17T09:00', { method: 'package', packageId: pk.value }), at('2026-11-09T23:30')).s;
    s = attempt(s, createBooking, fyzio(eva, '2026-11-18T09:00', { method: 'makeup', makeupId: s.makeups[0].id }), at('2026-11-09T23:40')).s;
    const u = packageUsage(s, s.packages[0], '2026-11-10');
    expect(u.used + u.forfeited + u.reserved, `čerpání permanentky ${JSON.stringify(u)}`).toBeLessThanOrEqual(u.total);
  });

  it(`${RULES.pendingRequest}: oprava nedostavení na „proběhlo“ nechá čekat QR výzvu k už neexistujícímu poplatku`, () => {
    let { s, eva } = clinic();
    const b = must(s, createBooking, { clientId: eva, serviceId: 's_sport60', therapistId: 't_vavrova', start: '2026-11-20T10:00', payment: { method: 'onsite' } }, at('2026-11-10T10:00'));
    s = must(b.s, markNoShow, { bookingId: b.value }, at('2026-11-20T10:20')).s; // poplatek 1 090 Kč k úhradě
    s = must(s, createPaymentRequest, { clientId: eva, purpose: 'storno_fee', bookingId: b.value, sendEmail: true }, at('2026-11-20T10:25')).s;
    s = must(s, markCompleted, { bookingId: b.value, settleWith: null }, at('2026-11-20T11:00')).s; // omyl – klientka přišla
    expect(s.bookings.find((x) => x.id === b.value)?.fee).toBeUndefined();
    // karta klienta: dluh je jen neuhrazený termín; portál a Přehled by neměly chtít zaplatit poplatek
    expect(debtItems(s, eva).map((i) => i.kind)).toEqual(['visit']);
    expect(clientPendingRequests(s, eva, 'storno_fee').map((r) => `${r.label} ${r.amount} Kč`)).toEqual([]);
  });

  it(`${RULES.clientOverlap}: skupinovou lekci jde rezervovat přes jiný termín klienta (opačně ne)`, () => {
    let { s, eva, petr } = clinic();
    // Eva: fyzioterapie v pondělí 16. 11. 17:00–17:45, potom lekce Funkční trénink 17:00–18:00 téhož dne
    s = must(s, createBooking, fyzio(eva, '2026-11-16T17:00', { method: 'onsite' }, 't_riha'), at('2026-11-10T10:00')).s;
    const group = { serviceId: 's_g_funkcni', therapistId: 't_kos', start: '2026-11-16T17:00', sessionId: 'g_funkcni_po@2026-11-16', payment: { method: 'onsite' as const } };
    const evaGroup = attempt(s, createBooking, { clientId: eva, ...group }, at('2026-11-10T10:05'));
    // Petr opačně: nejdřív lekce, potom fyzioterapie ve stejný čas – to engine odmítne („Klient má v tomto čase jinou rezervaci.“)
    s = must(s, createBooking, { clientId: petr, ...group }, at('2026-11-10T10:10')).s;
    const petrSolo = attempt(s, createBooking, fyzio(petr, '2026-11-16T17:00', { method: 'onsite' }, 't_riha'), at('2026-11-10T10:15'));
    expect({ evaLekcePresFyzio: evaGroup.ok, petrFyzioPresLekci: petrSolo.ok }).toEqual({ evaLekcePresFyzio: false, petrFyzioPresLekci: false });
  });

  it(`${RULES.bookingMoney}: oprava nedostavení u předplaceného termínu vrátí klientovi celou cenu`, () => {
    let { s, eva } = clinic();
    const b = must(s, createBooking, fyzio(eva, '2026-11-16T09:00', { method: 'online' }), at('2026-11-10T10:00', clientActor(eva)));
    s = must(b.s, markNoShow, { bookingId: b.value }, at('2026-11-16T09:20')).s; // poplatek 100 % = zaplacená cena propadá
    s = must(s, markCompleted, { bookingId: b.value, settleWith: null }, at('2026-11-16T10:00')).s; // klientka ve skutečnosti přišla
    const booking = s.bookings.find((x) => x.id === b.value)!;
    expect(booking.payment).toMatchObject({ paid: true, paidAmount: 1190 });
    expect({ zaplatilaZaTermin: netPaid(s, b.value), kredit: clientCredit(s, eva) }).toEqual({ zaplatilaZaTermin: 1190, kredit: 0 });
  });

  it(`${RULES.bookingMoney}: oprava nedostavení po zaplacení poplatku – klient platí dvakrát`, () => {
    let { s, eva } = clinic();
    const b = must(s, createBooking, fyzio(eva, '2026-11-17T09:00', { method: 'onsite' }), at('2026-11-10T10:00'));
    s = must(b.s, markNoShow, { bookingId: b.value }, at('2026-11-17T09:20')).s; // poplatek 1 190 Kč k úhradě
    s = must(s, payFee, { bookingId: b.value, method: 'card' }, at('2026-11-17T09:25')).s;
    s = must(s, markCompleted, { bookingId: b.value, settleWith: 'card' }, at('2026-11-17T10:00')).s; // přišla, platí termín kartou
    expect({ zaplatilaZaTermin: netPaid(s, b.value), cena: 1190 }).toEqual({ zaplatilaZaTermin: 1190, cena: 1190 });
  });

  it(`${RULES.screens}: poplatek k úhradě u permanentky (storno podmínka „účtovat poplatek“) je ve Vstupech a platbách jako zaplacený`, () => {
    let { s, eva } = clinic();
    s = must(s, updateSettings, { policy: { packageLateHandling: 'charge_fee' } }, at('2026-11-01T08:30', OWNER)).s;
    const pk = must(s, sellPackage, { clientId: eva, templateId: 'pt_fyzio5', paidBy: 'cash' }, at('2026-11-02T09:00'));
    const b = must(pk.s, createBooking, fyzio(eva, '2026-11-10T09:00', { method: 'package', packageId: pk.value }), at('2026-11-02T10:00'));
    s = must(b.s, cancelBooking, { bookingId: b.value, option: 'fee', reason: '' }, at('2026-11-09T23:00', clientActor(eva))).s;
    const fees = dueFees(s);
    expect(fees.total).toBe(1130); // Přehled i karta klienta: neuhrazený storno poplatek 1 130 Kč
    const ov = visitsOverview(s, { from: '2026-11-09', to: '2026-11-16', therapistId: null, serviceId: null, kinds: null, status: 'all', unpaidOnly: false }, '2026-11-12', '2026-11-12T10:00');
    expect({ nezaplaceno: ov.totals.unpaid, kUhrade: rowStats(ov.rows).unpaidAmount }).toEqual({ nezaplaceno: 1, kUhrade: 1130 });
  });
});
