import type {
  BankPayment,
  Booking,
  BookingPayment,
  Campaign,
  CancellationPolicy,
  Category,
  Channel,
  Client,
  ClientPackage,
  ClientConsents,
  ClinicState,
  Command,
  CommandResult,
  Ctx,
  GroupTemplate,
  Id,
  LedgerEntry,
  LocalDate,
  LocalDateTime,
  MakeupRight,
  MessageTemplate,
  MoneyMethod,
  PackageTemplate,
  PaymentMethod,
  PaymentPurpose,
  PaymentRecord,
  PaymentRequest,
  PaymentSettings,
  Service,
  Settings,
  TemplateKey,
  Therapist,
  TimeOff,
  WaitlistEntry,
  BrandingSettings,
  BusinessProfile,
  LegalSettings,
  ModuleSettings,
  NounForms,
  PostalAddress,
  TermsSettings,
} from '../domain/types';
import { checkBookingSlot } from './availability';
import { bankPaymentKey, identifyPayer, nameIndex, sameAmount, vsKey, type IncomingPayment, type NameIndex } from './bank';
import { businessErrors, emptyBusinessProfile, isBusinessShape, normalizeBusiness } from './business';
import { channelEnabled, SMS_ENABLED, SMS_OFF_REASON } from './channels';
import { formatDate, formatDateTimeShort, formatDayShort, formatMoney, formatPercent, formatTime, countLabel } from './format';
import { newId } from './ids';
import { launchMissing, onlineClosedMessage, onlineOpen } from './launch';
import { addManualMessage, bookingVars, noAutoLink, outgoingStatus, queueTemplateMessage, type TemplateVars } from './messages';
import { MODULE_OFF, moduleOn } from './modules';
import { bookingPolicy, evaluateCancellation, isGroupBooking, type CancelOptionKind } from './policy';
import { formatIban, isVsFree, nextVs, parseAccount, paymentMessage, qrReady } from './qr';
import { evaluateSegment, campaignPlainText } from './segments';
import { termsOf } from './terms';
import {
  bookingsOfClient,
  clientCredit,
  clientName,
  eligibleMakeups,
  eligiblePackages,
  getBooking,
  getClient,
  getMakeup,
  getPackage,
  getPackageTemplate,
  getService,
  getSession,
  getTherapist,
  packageEntryOf,
  packageUsage,
  therapistName,
} from './selectors';
import { addDays, addHours, addMinutes, dateOf, daysBetween, diffMinutes, isValidLocalDate, isValidLocalDateTime, minStr } from './time';

/* ------------------------------------------------------------------ */
/* Pomocné funkce                                                      */
/* ------------------------------------------------------------------ */

export const ok = <R>(value: R, notices: string[] = []): CommandResult<R> => ({ ok: true, value, notices });
export const fail = (error: string): CommandResult<never> => ({ ok: false, error });

const isStaff = (ctx: Ctx): boolean => ctx.actor.role !== 'client';
const ANONYMIZED = 'Klient je anonymizovaný (výmaz osobních údajů) – akci nelze provést.';

/** Platba kartou online (v testovací verzi simulace; v ostrém provozu jen s platební bránou). */
export const cardPaymentsOn = (s: ClinicState): boolean => s.settings.features?.cardPayments !== false;

function audit(d: ClinicState, ctx: Ctx, action: string, detail: string, refs: { bookingId?: Id; clientId?: Id } = {}): void {
  d.audit.push({ id: newId('a'), at: ctx.now, actor: ctx.actor.name, action, detail, ...refs });
  if (d.audit.length > 2500) d.audit.splice(0, d.audit.length - 2500);
}

function addLedger(d: ClinicState, ctx: Ctx, e: Omit<LedgerEntry, 'id' | 'at'> & { at?: LocalDateTime }): LedgerEntry {
  const entry: LedgerEntry = { id: newId('l'), at: e.at ?? ctx.now, ...e };
  d.ledger.push(entry);
  return entry;
}

function addPayment(d: ClinicState, ctx: Ctx, p: Omit<PaymentRecord, 'id' | 'at'> & { at?: LocalDateTime }): PaymentRecord {
  const rec: PaymentRecord = { id: newId('p'), at: p.at ?? ctx.now, ...p };
  d.payments.push(rec);
  return rec;
}

interface NewRequest {
  clientId: Id;
  purpose: PaymentPurpose;
  amount: number;
  label: string;
  bookingId?: Id;
  packageTemplateId?: Id;
  dueAt?: LocalDateTime;
  vs?: string;
}

function addPaymentRequest(d: ClinicState, ctx: Ctx, r: NewRequest): PaymentRequest {
  const vs = r.vs && /^\d{1,10}$/.test(r.vs) && isVsFree(d, r.vs) ? r.vs : nextVs(d, ctx.now);
  const req: PaymentRequest = {
    id: newId('pr'),
    clientId: r.clientId,
    at: ctx.now,
    createdBy: isStaff(ctx) ? 'staff' : 'client',
    amount: Math.round(r.amount),
    vs,
    label: r.label,
    purpose: r.purpose,
    bookingId: r.bookingId,
    packageTemplateId: r.packageTemplateId,
    status: 'pending',
    dueAt: r.dueAt ?? addHours(ctx.now, d.settings.payments.qrDueHours),
  };
  d.paymentRequests.push(req);
  return req;
}

/** Uzavře čekající výzvy k termínu (zaplacením nebo zrušením). */
function closeRequests(d: ClinicState, ctx: Ctx, bookingId: Id, purpose: PaymentPurpose, status: 'paid' | 'cancelled', payment?: PaymentRecord): void {
  for (const r of d.paymentRequests) {
    if (r.status !== 'pending' || r.bookingId !== bookingId || r.purpose !== purpose) continue;
    r.status = status;
    r.resolvedAt = ctx.now;
    r.resolvedBy = ctx.actor.name;
    if (payment) {
      r.paymentId = payment.id;
      payment.vs = payment.vs ?? r.vs;
    }
  }
}

function findBooking(d: ClinicState, id: Id): Booking | undefined {
  return d.bookings.find((b) => b.id === id);
}

function ensureOwnBooking(ctx: Ctx, b: Booking): string | null {
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== b.clientId) return 'Tuto rezervaci nemůžete upravit.';
  return null;
}

const MONEY_LABEL: Record<MoneyMethod | 'credit', string> = {
  cash: 'hotově',
  card: 'kartou',
  online: 'online',
  transfer: 'převodem',
  qr: 'QR platbou',
  credit: 'z kreditu',
};

/* ------------------------------------------------------------------ */
/* Klienti                                                             */
/* ------------------------------------------------------------------ */

export interface CreateClientInput {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  birthDate?: LocalDate | null;
  tags?: string[];
  source?: Client['source'];
  /** `sms` se zapíše jen se zapnutými SMS (engine/channels.ts) – jinak nový souhlas se SMS nevzniká. */
  consents: { gdpr: boolean; health: boolean; marketingEmail: boolean; sms: boolean };
  internalNote?: string;
  demo?: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const createClient: Command<CreateClientInput, Id> = (d, input, ctx) => {
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  if (!firstName || !lastName) return fail('Vyplňte jméno i příjmení.');
  const email = input.email.trim().toLowerCase();
  if (email && !EMAIL_RE.test(email)) return fail('E-mail nemá platný tvar.');
  if (!email && !input.phone.trim()) return fail('Vyplňte e-mail nebo telefon.');
  if (!input.consents.gdpr) return fail('Bez souhlasu se zpracováním osobních údajů nelze klienta založit.');
  const notices: string[] = [];
  if (email && d.clients.some((c) => c.email === email)) notices.push('Klient se stejným e-mailem už existuje.');
  const source = input.source ?? (ctx.actor.role === 'client' ? 'online' : 'recepce');
  const rec = (v: boolean) => (v ? { at: ctx.now, source: source === 'online' ? 'online formulář' : 'recepce' } : null);
  const client: Client = {
    id: newId('c'),
    firstName,
    lastName,
    email,
    phone: input.phone.trim(),
    birthDate: input.birthDate ?? null,
    tags: input.tags ?? [],
    createdAt: ctx.now,
    source,
    consents: {
      gdpr: rec(input.consents.gdpr),
      health: rec(input.consents.health),
      marketingEmail: rec(input.consents.marketingEmail),
      sms: SMS_ENABLED ? rec(input.consents.sms) : null,
    },
    notes: [],
    internalNote: input.internalNote ?? '',
    blocked: false,
    demo: input.demo,
  };
  d.clients.push(client);
  audit(d, ctx, 'Nový klient', `${firstName} ${lastName}`, { clientId: client.id });
  return ok(client.id, notices);
};

export interface UpdateClientInput {
  clientId: Id;
  patch: Partial<Pick<Client, 'firstName' | 'lastName' | 'email' | 'phone' | 'birthDate' | 'tags' | 'internalNote' | 'blocked'>>;
}

export const updateClient: Command<UpdateClientInput> = (d, input, ctx) => {
  const c = d.clients.find((x) => x.id === input.clientId);
  if (!c) return fail('Klient neexistuje.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== c.id) return fail('Nemáte oprávnění.');
  if (c.anonymizedAt) return fail(ANONYMIZED);
  // klient smí měnit jen své kontaktní údaje – ne štítky, interní poznámku ani blokaci
  if (ctx.actor.role === 'client' && (input.patch.blocked !== undefined || input.patch.internalNote !== undefined || input.patch.tags !== undefined))
    return fail('Nemáte oprávnění.');
  // e-mail karty (kam chodí zprávy, podle něj se propojuje přihlášení) mění jen personál – klient by jinak
  // mohl nechat posílat e-maily z adresy platformy na cizí adresu
  if (ctx.actor.role === 'client' && input.patch.email !== undefined && input.patch.email.trim().toLowerCase() !== c.email.toLowerCase())
    return fail(`E-mail změníme na požádání – napište nebo zavolejte prosím ${termsOf(d).business.dat}.`);
  const p = input.patch;
  if (p.email !== undefined) {
    const email = p.email.trim().toLowerCase();
    if (email && !EMAIL_RE.test(email)) return fail('E-mail nemá platný tvar.');
    c.email = email;
  }
  if (p.firstName !== undefined) {
    if (!p.firstName.trim()) return fail('Jméno nesmí být prázdné.');
    c.firstName = p.firstName.trim();
  }
  if (p.lastName !== undefined) {
    if (!p.lastName.trim()) return fail('Příjmení nesmí být prázdné.');
    c.lastName = p.lastName.trim();
  }
  if (p.phone !== undefined) c.phone = p.phone.trim();
  if (p.birthDate !== undefined) c.birthDate = p.birthDate;
  if (p.tags !== undefined) c.tags = p.tags.map((t) => t.trim()).filter(Boolean);
  if (p.internalNote !== undefined) c.internalNote = p.internalNote;
  if (p.blocked !== undefined) c.blocked = p.blocked;
  audit(d, ctx, 'Úprava klienta', `${c.firstName} ${c.lastName}`, { clientId: c.id });
  return ok(undefined);
};

export const setConsent: Command<{ clientId: Id; key: keyof ClientConsents; value: boolean }> = (d, input, ctx) => {
  const c = d.clients.find((x) => x.id === input.clientId);
  if (!c) return fail('Klient neexistuje.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== c.id) return fail('Nemáte oprávnění.');
  if (c.anonymizedAt) return fail(ANONYMIZED);
  if (input.key === 'gdpr' && !input.value) return fail(`Souhlas se zpracováním údajů nutných pro rezervace nelze odebrat. Pro výmaz účtu kontaktujte ${termsOf(d).business.acc}.`);
  // nový souhlas se SMS nevzniká; starší jde odvolat
  if (input.key === 'sms' && input.value && !SMS_ENABLED) return fail(SMS_OFF_REASON);
  c.consents[input.key] = input.value
    ? { at: ctx.now, source: ctx.actor.role === 'client' ? 'klientský účet' : 'recepce' }
    : null;
  const labels: Record<keyof ClientConsents, string> = {
    gdpr: 'zpracování osobních údajů',
    health: 'zdravotní dokumentace',
    marketingEmail: 'obchodní sdělení e-mailem',
    sms: 'SMS zprávy',
  };
  audit(d, ctx, input.value ? 'Souhlas udělen' : 'Souhlas odvolán', `${labels[input.key]} – ${c.firstName} ${c.lastName}`, { clientId: c.id });
  return ok(undefined);
};

export const addClinicalNote: Command<{ clientId: Id; text: string }, Id> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Poznámky může psát jen personál.');
  if (d.settings.features && !d.settings.features.clinicalNotes) return fail('Klinické poznámky jsou v nastavení vypnuté.');
  const c = d.clients.find((x) => x.id === input.clientId);
  if (!c) return fail('Klient neexistuje.');
  const text = input.text.trim();
  if (!text) return fail('Poznámka je prázdná.');
  const therapistId = ctx.actor.therapistId ?? d.therapists[0]?.id ?? '';
  const id = newId('n');
  c.notes.unshift({ id, at: ctx.now, therapistId, text });
  audit(d, ctx, 'Klinická poznámka', `${c.firstName} ${c.lastName}`, { clientId: c.id });
  return ok(id);
};

/* ------------------------------------------------------------------ */
/* Rezervace                                                           */
/* ------------------------------------------------------------------ */

export interface CreateBookingInput {
  clientId: Id;
  serviceId: Id;
  therapistId: Id;
  start: LocalDateTime;
  sessionId?: Id;
  payment: { method: PaymentMethod; packageId?: Id; makeupId?: Id };
  channel?: Booking['channel'];
  note?: string;
  /** Personál vědomě přechází upozornění (mimo pracovní dobu apod.). */
  override?: boolean;
  fromWaitlist?: boolean;
}

export const createBooking: Command<CreateBookingInput, Id> = (d, input, ctx) => {
  const mode = ctx.actor.role === 'client' ? 'client' : 'staff';
  if (mode === 'client' && ctx.actor.clientId !== input.clientId) return fail('Rezervovat lze jen za sebe.');
  // před spuštěním online rezervací (a při jejich pozastavení) rezervuje jen personál
  if (mode === 'client' && !onlineOpen(d)) return fail(onlineClosedMessage(d));
  const service = getService(d, input.serviceId);
  if (!service) return fail('Služba neexistuje.');
  const client = getClient(d, input.clientId);
  if (!client) return fail('Klient neexistuje.');
  if (client.anonymizedAt) return fail(ANONYMIZED);
  // vypnuté moduly (Nastavení → Moduly)
  if (service.kind === 'group' && !moduleOn(d, 'groups')) return fail(MODULE_OFF.groups);
  if (input.payment.method === 'package' && !moduleOn(d, 'packages')) return fail(MODULE_OFF.packages);
  if (input.payment.method === 'credit' && !moduleOn(d, 'credit')) return fail(MODULE_OFF.credit);

  let start = input.start;
  let therapistId = input.therapistId;
  let roomId = getTherapist(d, therapistId)?.roomId ?? '';
  let end: LocalDateTime;
  if (service.kind === 'group') {
    const ses = input.sessionId ? getSession(d, input.sessionId) : undefined;
    // termín musí patřit téže službě (jinak by šlo zaplatit levnou lekci a přijít na drahou)
    if (!ses || ses.serviceId !== service.id) return fail('Vyberte termín lekce.');
    start = ses.start;
    end = ses.end;
    therapistId = ses.therapistId;
    roomId = ses.roomId;
  } else {
    if (!isValidLocalDateTime(start)) return fail('Neplatný čas začátku.');
    end = addMinutes(start, service.durationMin);
  }

  const check = checkBookingSlot(d, {
    serviceId: service.id,
    therapistId,
    start,
    clientId: client.id,
    now: ctx.now,
    mode,
    sessionId: input.sessionId,
  });
  if (!check.ok) return fail(check.errors[0]);
  if (check.warnings.length && !(input.override && mode === 'staff')) return fail(check.warnings[0] + ' Potvrďte prosím vytvoření i přesto.');

  const price = service.priceCzk;
  const payment: BookingPayment = { method: input.payment.method, paid: false, paidAmount: 0 };
  const notices: string[] = [...check.warnings];
  let makeupForBookingId: Id | undefined;
  const id = newId('b');

  switch (input.payment.method) {
    case 'package': {
      const eligible = eligiblePackages(d, client.id, service.id, dateOf(start), dateOf(ctx.now));
      const pkg = input.payment.packageId ? eligible.find((p) => p.id === input.payment.packageId) : eligible[0];
      if (!pkg) return fail('Klient nemá platnou permanentku s volným vstupem pro tuto službu.');
      payment.packageId = pkg.id;
      payment.paid = true;
      break;
    }
    case 'credit': {
      const balance = clientCredit(d, client.id);
      if (balance < price) return fail(`Na kreditu je ${formatMoney(balance)}, termín stojí ${formatMoney(price)}.`);
      addLedger(d, ctx, { clientId: client.id, amount: -price, kind: 'booking_payment', bookingId: id, note: `${service.name} ${formatDayShort(start)}` });
      payment.paid = true;
      payment.paidAmount = price;
      payment.paidAt = ctx.now;
      break;
    }
    case 'online': {
      if (!cardPaymentsOn(d)) return fail('Platba kartou online teď není k dispozici.');
      addPayment(d, ctx, { clientId: client.id, amount: price, method: 'online', purpose: 'booking', bookingId: id, note: 'Platba kartou online (simulace platební brány)' });
      payment.paid = true;
      payment.paidAmount = price;
      payment.paidAt = ctx.now;
      payment.settledBy = 'online';
      break;
    }
    case 'makeup': {
      const options = eligibleMakeups(d, client.id, service.id, start, ctx.now);
      const mk = input.payment.makeupId ? options.find((m) => m.id === input.payment.makeupId) : options[0];
      if (!mk) return fail('Klient nemá platnou náhradu pro tuto službu a termín.');
      const right = d.makeups.find((m) => m.id === mk.id);
      if (!right) return fail('Náhrada neexistuje.');
      right.status = 'used';
      right.usedBookingId = id;
      payment.makeupId = right.id;
      payment.paid = true;
      if (right.packageId) payment.packageId = right.packageId;
      payment.paidAmount = right.value;
      if (right.value > 0 && right.value < price) notices.push(`Náhrada kryje ${formatMoney(right.value)}, zbytek ${formatMoney(price - right.value)} se doplatí na místě.`);
      makeupForBookingId = right.sourceBookingId;
      break;
    }
    case 'free': {
      if (mode === 'client') return fail('Tento způsob platby není dostupný.');
      // peníze (i termín zdarma) řeší jen recepce a majitel
      if (!canHandleMoney(ctx)) return fail('Termín zdarma zapisuje recepce nebo majitel.');
      payment.paid = true;
      break;
    }
    case 'qr': {
      if (!qrReady(d.settings.payments)) return fail('Platba QR kódem teď není k dispozici.');
      if (price <= 0) return fail('Termín zdarma nelze platit QR kódem.');
      break;
    }
    case 'onsite':
    default:
      break;
  }

  const booking: Booking = {
    id,
    clientId: client.id,
    serviceId: service.id,
    therapistId,
    roomId,
    start,
    end,
    sessionId: service.kind === 'group' ? input.sessionId : undefined,
    status: 'confirmed',
    createdAt: ctx.now,
    createdBy: mode === 'client' ? 'client' : 'staff',
    channel: mode === 'client' ? 'online' : input.channel ?? 'recepce',
    price,
    payment,
    note: input.note?.trim() ?? '',
    makeupForBookingId,
    fromWaitlist: input.fromWaitlist,
  };
  d.bookings.push(booking);
  if (payment.method === 'package' && payment.packageId) {
    // pořadí vstupu stejně jako kalendář, karta klienta a Vstupy a platby (podle data termínu)
    const pkg = getPackage(d, payment.packageId);
    const n = packageEntryOf(d, booking);
    if (pkg && n) notices.push(`Vstup ${n}/${pkg.entriesTotal} z permanentky ${pkg.name}.`);
  }
  if (payment.method === 'qr') {
    const req = addPaymentRequest(d, ctx, {
      clientId: client.id,
      purpose: 'booking',
      amount: price,
      label: `${service.name} ${formatDayShort(start)} ${formatTime(start)}`,
      bookingId: id,
      dueAt: minStr(addHours(ctx.now, d.settings.payments.qrDueHours), start),
    });
    notices.push(`QR platba ${formatMoney(price)} čeká na připsání (VS ${req.vs}).`);
  }

  // Zrušit případné čekání na tentýž den / lekci
  for (const w of d.waitlist) {
    if (w.clientId !== client.id || (w.status !== 'waiting' && w.status !== 'offered')) continue;
    const sameSession = !!booking.sessionId && w.sessionId === booking.sessionId;
    const sameDay = w.serviceId === service.id && w.dateFrom <= dateOf(start) && dateOf(start) <= w.dateTo && !w.sessionId;
    if (sameSession || sameDay) {
      w.status = 'booked';
      w.bookingId = id;
      w.offer = undefined;
    }
  }

  queueTemplateMessage(d, {
    key: 'booking_confirmation',
    clientId: client.id,
    now: ctx.now,
    bookingId: id,
    vars: { ...bookingVars(d, booking), storno_do: freeUntilLabel(d, booking) },
  });
  audit(d, ctx, 'Nová rezervace', `${client.firstName} ${client.lastName} · ${service.name} · ${formatDayShort(start)} ${formatTime(start)}`, {
    bookingId: id,
    clientId: client.id,
  });
  return ok(id, notices);
};

function freeUntilLabel(d: ClinicState, b: Booking): string {
  const pol = bookingPolicy(d, b);
  const hours = isGroupBooking(d, b) ? pol.groupCancelHours : pol.freeCancelHours;
  const t = addHours(b.start, -hours);
  return `${formatDayShort(t)} ${formatTime(t)}`;
}

/** Vrátí platbu termínu (kredit / online → na kredit, náhrada se znovu otevře). */
function refundPayment(d: ClinicState, ctx: Ctx, b: Booking, amount: number, note: string): string {
  if (b.payment.method === 'makeup' && b.payment.makeupId) {
    const right = d.makeups.find((m) => m.id === b.payment.makeupId);
    if (right && right.validUntil > ctx.now) {
      right.status = 'open';
      right.usedBookingId = undefined;
      return 'Náhrada je znovu k dispozici.';
    }
    return 'Lhůta náhrady už uplynula.';
  }
  if (b.payment.method === 'package') return 'Vstup se vrátil na permanentku.';
  if (b.payment.paid && b.payment.paidAmount > 0 && amount > 0) {
    // zůstatek u klienta: s kreditem ho klient použije, bez kreditu ho recepce vrátí (payOutCredit)
    addLedger(d, ctx, { clientId: b.clientId, amount, kind: 'refund', bookingId: b.id, note });
    return moduleOn(d, 'credit') ? `${formatMoney(amount)} vráceno na kredit.` : `Zaplacených ${formatMoney(amount)} vám vrátíme.`;
  }
  return '';
}

/** Strhne poplatek z kreditu, pokud stačí; jinak ho nechá k úhradě. */
function chargeFee(d: ClinicState, ctx: Ctx, b: Booking, amount: number, pct: number, reason: 'late_cancel' | 'no_show'): string {
  if (amount <= 0) {
    b.fee = { amount: 0, pct, status: 'waived', reason, waivedReason: 'Nulový poplatek' };
    return 'Bez poplatku.';
  }
  const balance = clientCredit(d, b.clientId);
  // s vypnutým kreditem se poplatek ze zůstatku nestrhává – zůstane k úhradě
  if (balance >= amount && moduleOn(d, 'credit')) {
    addLedger(d, ctx, { clientId: b.clientId, amount: -amount, kind: 'storno_fee', bookingId: b.id, note: reason === 'no_show' ? 'Poplatek za nedostavení' : 'Storno poplatek' });
    b.fee = { amount, pct, status: 'paid', reason, settledBy: 'credit' };
    return `Poplatek ${formatMoney(amount)} (${formatPercent(pct)}) uhrazen z kreditu.`;
  }
  b.fee = { amount, pct, status: 'due', reason };
  return `Poplatek ${formatMoney(amount)} (${formatPercent(pct)}) čeká na úhradu.`;
}

/** Nabídne uvolněný termín lidem z čekací listiny. */
export function offerFreedSlot(d: ClinicState, ctx: Ctx, freed: { serviceId: Id; therapistId: Id; start: LocalDateTime; end: LocalDateTime; sessionId?: Id; excludeClientId?: Id }): number {
  const ws = d.settings.waitlist;
  // nabídku potvrzuje klient v portálu – bez spuštěných online rezervací by ji nemohl přijmout
  if (!ws.enabled || !onlineOpen(d) || freed.start <= ctx.now) return 0;
  const date = dateOf(freed.start);
  const candidates = d.waitlist
    .filter((w) => w.status === 'waiting' && w.clientId !== freed.excludeClientId && !w.offeredStarts.includes(freed.start))
    .filter((w) =>
      freed.sessionId
        ? w.sessionId === freed.sessionId
        : !w.sessionId && w.serviceId === freed.serviceId && (!w.therapistId || w.therapistId === freed.therapistId) && w.dateFrom <= date && date <= w.dateTo,
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  let offered = 0;
  for (const w of candidates) {
    if (offered >= Math.max(1, ws.offerTo)) break;
    if (!freed.sessionId) {
      const check = checkBookingSlot(d, { serviceId: freed.serviceId, therapistId: freed.therapistId, start: freed.start, clientId: w.clientId, now: ctx.now, mode: 'staff' });
      if (!check.ok) continue;
    }
    const expiresAt = minStr(addMinutes(ctx.now, ws.offerMinutes), addMinutes(freed.start, -15));
    if (expiresAt <= ctx.now) break;
    w.status = 'offered';
    w.offer = { start: freed.start, therapistId: freed.therapistId, sessionId: freed.sessionId, offeredAt: ctx.now, expiresAt };
    w.offeredStarts.push(freed.start);
    const svc = getService(d, w.serviceId);
    queueTemplateMessage(d, {
      key: 'waitlist_offer',
      clientId: w.clientId,
      now: ctx.now,
      vars: {
        služba: svc?.name ?? '',
        datum: formatDayShort(freed.start),
        čas: formatTime(freed.start),
        terapeut: therapistName(getTherapist(d, freed.therapistId)),
        nabídka_do: `${formatDayShort(expiresAt)} ${formatTime(expiresAt)}`,
      },
    });
    offered++;
  }
  if (offered) audit(d, ctx, 'Čekací listina', `Uvolněný termín ${formatDayShort(freed.start)} ${formatTime(freed.start)} nabídnut ${offered}× `);
  return offered;
}

export interface CancelBookingInput {
  bookingId: Id;
  option: CancelOptionKind;
  reason?: string;
}

export const cancelBooking: Command<CancelBookingInput, { message: string }> = (d, input, ctx) => {
  const b = findBooking(d, input.bookingId);
  if (!b) return fail('Rezervace neexistuje.');
  const denied = ensureOwnBooking(ctx, b);
  if (denied) return fail(denied);
  if (b.status !== 'confirmed') return fail('Zrušit lze jen potvrzenou rezervaci.');
  const role = isStaff(ctx) ? 'staff' : 'client';
  const ev = evaluateCancellation(d, b, ctx.now, role);
  const option = ev.options.find((o) => o.kind === input.option);
  if (!option) return fail(ev.phase === 'started' || ev.phase === 'past' ? 'Termín už začal – zrušit ho nelze.' : 'Tato možnost zrušení teď není k dispozici.');
  const service = getService(d, b.serviceId);
  const client = getClient(d, b.clientId);
  const vars = bookingVars(d, b);
  const by: 'client' | 'staff' = role;
  const reason = input.reason?.trim() ?? '';
  let message = '';

  switch (input.option) {
    case 'free': {
      b.status = 'cancelled';
      b.cancel = { at: ctx.now, by, phase: ev.phase === 'free' ? 'free' : 'late', excuse: false, reason, grace: false };
      message = refundPayment(d, ctx, b, b.payment.paidAmount, 'Vrácení platby za zrušený termín') || 'Rezervace zrušena bez poplatku.';
      queueTemplateMessage(d, { key: 'cancellation', clientId: b.clientId, now: ctx.now, bookingId: b.id, vars: { ...vars, platba_vratka: message } });
      break;
    }
    case 'clinic': {
      b.status = 'clinic_cancelled';
      b.cancel = { at: ctx.now, by: 'staff', phase: 'clinic', excuse: false, reason, grace: false };
      message = refundPayment(d, ctx, b, b.payment.paidAmount, `Vrácení platby – termín ${termsOf(d).business.past('zrušil')} ${termsOf(d).business.nom}`) || `Termín zrušen ${termsOf(d).business.ins}.`;
      queueTemplateMessage(d, { key: 'clinic_cancel', clientId: b.clientId, now: ctx.now, bookingId: b.id, vars: { ...vars, platba_vratka: message } });
      break;
    }
    case 'grace': {
      b.status = 'late_cancelled';
      b.cancel = { at: ctx.now, by, phase: 'late', excuse: false, reason, grace: true };
      b.fee = { amount: 0, pct: ev.feePct, status: 'waived', reason: 'late_cancel', waivedReason: 'První pozdní storno zdarma' };
      message = refundPayment(d, ctx, b, b.payment.paidAmount, 'Vrácení platby – první pozdní storno zdarma') || 'První pozdní storno bez poplatku.';
      queueTemplateMessage(d, { key: 'late_cancel', clientId: b.clientId, now: ctx.now, bookingId: b.id, vars: { ...vars, poplatek: 'první pozdní zrušení je bez poplatku' } });
      break;
    }
    case 'excuse': {
      b.status = 'excused';
      b.cancel = { at: ctx.now, by, phase: 'late', excuse: true, reason, grace: false };
      const prepaid = b.payment.method === 'package' || (b.payment.paid && b.payment.paidAmount > 0);
      if (prepaid && ev.excuse.makeupUntil) {
        const sameCategory = d.services.filter((x) => x.active && x.categoryId === service?.categoryId).map((x) => x.id);
        let serviceIds = sameCategory.length ? sameCategory : [b.serviceId];
        if (b.payment.packageId) {
          const pkg = getPackage(d, b.payment.packageId);
          if (pkg) serviceIds = serviceIds.filter((id) => pkg.serviceIds.includes(id));
          if (!serviceIds.length) serviceIds = [b.serviceId];
        }
        const right: MakeupRight = {
          id: newId('mk'),
          clientId: b.clientId,
          sourceBookingId: b.id,
          createdAt: ctx.now,
          validUntil: ev.excuse.makeupUntil,
          packageId: b.payment.packageId,
          value: b.payment.packageId ? 0 : b.payment.paidAmount,
          serviceIds,
          status: 'open',
        };
        d.makeups.push(right);
        message = `Omluvenka uplatněna. Náhradní termín vyberte nejpozději do ${formatDayShort(right.validUntil)}`;
        queueTemplateMessage(d, {
          key: 'excuse',
          clientId: b.clientId,
          now: ctx.now,
          bookingId: b.id,
          vars: { ...vars, náhrada_do: formatDayShort(right.validUntil), náhrada_text: `Náhradní termín si vyberte nejpozději do ${formatDayShort(right.validUntil)}` },
        });
      } else {
        message = 'Omluvenka uplatněna, termín je zrušen bez poplatku.';
        queueTemplateMessage(d, { key: 'excuse', clientId: b.clientId, now: ctx.now, bookingId: b.id, vars: { ...vars, náhrada_text: 'Nový termín si můžete kdykoli zarezervovat.' } });
      }
      break;
    }
    case 'fee': {
      b.status = 'late_cancelled';
      b.cancel = { at: ctx.now, by, phase: 'late', excuse: false, reason, grace: false };
      const pct = ev.feePct;
      if (b.payment.method === 'package' && (ev.isGroup || bookingPolicy(d, b).packageLateHandling === 'forfeit_entry')) {
        b.fee = { amount: ev.feeBase, pct: 100, status: 'paid', reason: 'late_cancel', settledBy: 'package_entry' };
        message = 'Vstup z permanentky propadl.';
      } else if (b.payment.method === 'package') {
        message = 'Vstup se vrátil na permanentku. ' + chargeFee(d, ctx, b, ev.feeAmount, pct, 'late_cancel');
      } else if (b.payment.method === 'makeup') {
        b.fee = { amount: b.payment.paidAmount, pct: 100, status: 'paid', reason: 'late_cancel', settledBy: b.payment.packageId ? 'package_entry' : 'credit' };
        message = 'Náhradní termín propadl.';
      } else if (b.payment.paid && b.payment.paidAmount > 0) {
        const fee = Math.min(b.payment.paidAmount, ev.feeAmount);
        b.fee = { amount: fee, pct, status: 'paid', reason: 'late_cancel', settledBy: 'credit' };
        const back = b.payment.paidAmount - fee;
        message = `Storno poplatek ${formatMoney(fee)} (${formatPercent(pct)}).` + (back > 0 ? ' ' + refundPayment(d, ctx, b, back, 'Vrácení platby po odečtení storno poplatku') : '');
      } else {
        message = chargeFee(d, ctx, b, ev.feeAmount, pct, 'late_cancel');
      }
      queueTemplateMessage(d, { key: 'late_cancel', clientId: b.clientId, now: ctx.now, bookingId: b.id, vars: { ...vars, poplatek: message } });
      break;
    }
    default:
      return fail('Neznámá volba.');
  }

  closeRequests(d, ctx, b.id, 'booking', 'cancelled');
  audit(d, ctx, 'Zrušení rezervace', `${client?.firstName ?? ''} ${client?.lastName ?? ''} · ${service?.name ?? ''} · ${formatDayShort(b.start)} ${formatTime(b.start)} · ${option.title}`, {
    bookingId: b.id,
    clientId: b.clientId,
  });
  const offered = offerFreedSlot(d, ctx, { serviceId: b.serviceId, therapistId: b.therapistId, start: b.start, end: b.end, sessionId: b.sessionId, excludeClientId: b.clientId });
  const notices = offered ? [`Uvolněný termín nabídnut ${countLabel(offered, ['čekajícímu', 'čekajícím', 'čekajícím'])} z čekací listiny.`] : [];
  return ok({ message }, notices);
};

export interface RescheduleInput {
  bookingId: Id;
  start: LocalDateTime;
  therapistId?: Id;
  sessionId?: Id;
  override?: boolean;
  /** Klient přesouvá po bezplatné lhůtě – uplatní omluvenku. */
  useExcuse?: boolean;
}

export const rescheduleBooking: Command<RescheduleInput, Id> = (d, input, ctx) => {
  const b = findBooking(d, input.bookingId);
  if (!b) return fail('Rezervace neexistuje.');
  const denied = ensureOwnBooking(ctx, b);
  if (denied) return fail(denied);
  if (b.status !== 'confirmed') return fail('Přesunout lze jen potvrzenou rezervaci.');
  const service = getService(d, b.serviceId);
  if (!service) return fail('Služba neexistuje.');
  if (service.kind === 'group' && !moduleOn(d, 'groups')) return fail(MODULE_OFF.groups);
  // skupinová lekce se přesouvá jen na jiný termín téže lekce: čas, lektor i místnost jsou z termínu
  // (dřív šlo přesunout jen čas a místo na lekci si nechat – termín pak „neproběhl“ a šel zrušit zdarma)
  const ses = service.kind === 'group' && input.sessionId ? getSession(d, input.sessionId) : undefined;
  if (service.kind === 'group' && (!ses || ses.serviceId !== service.id)) return fail('Vyberte termín lekce.');
  const start = ses ? ses.start : input.start;
  const role = isStaff(ctx) ? 'staff' : 'client';
  const therapistId = ses ? ses.therapistId : (input.therapistId ?? b.therapistId);
  if (role === 'client' && !onlineOpen(d)) return fail(onlineClosedMessage(d));

  if (role === 'client') {
    const ev = evaluateCancellation(d, b, ctx.now, 'client');
    if (ev.phase !== 'free') {
      if (!input.useExcuse) return fail('Bezplatná lhůta pro přesun uplynula. Přesun je možný jen s omluvenkou.');
      if (!ev.excuse.allowed) return fail(ev.excuse.reason || 'Omluvenku nelze uplatnit.');
      const cancelled = cancelBooking(d, { bookingId: b.id, option: 'excuse', reason: 'Přesun termínu' }, ctx);
      if (!cancelled.ok) return cancelled;
      const right = d.makeups.find((m) => m.sourceBookingId === b.id && m.status === 'open');
      const created = createBooking(
        d,
        {
          clientId: b.clientId,
          serviceId: b.serviceId,
          therapistId,
          start,
          sessionId: ses?.id,
          payment: right ? { method: 'makeup', makeupId: right.id } : { method: b.payment.method === 'package' ? 'package' : 'onsite', packageId: b.payment.packageId },
        },
        ctx,
      );
      if (!created.ok) return created;
      return ok(created.value, ['Přesun po lhůtě: uplatněna omluvenka.']);
    }
  }

  const check = checkBookingSlot(d, {
    serviceId: b.serviceId,
    therapistId,
    start,
    clientId: b.clientId,
    now: ctx.now,
    mode: role,
    sessionId: ses?.id,
    ignoreBookingId: b.id,
  });
  if (!check.ok) return fail(check.errors[0]);
  if (check.warnings.length && !(input.override && isStaff(ctx))) return fail(check.warnings[0] + ' Potvrďte prosím přesun i přesto.');
  const old = { start: b.start, end: b.end, therapistId: b.therapistId, sessionId: b.sessionId };
  if (ses) {
    b.sessionId = ses.id;
    b.start = ses.start;
    b.end = ses.end;
    b.therapistId = ses.therapistId;
    b.roomId = ses.roomId;
  } else {
    b.start = input.start;
    b.end = addMinutes(input.start, service.durationMin);
    b.therapistId = therapistId;
    b.roomId = getTherapist(d, therapistId)?.roomId ?? b.roomId;
  }
  b.rescheduledFrom = old.start;
  b.reminderSentAt = undefined;
  // čekající QR platba: nový popis a splatnost nejpozději do začátku nového termínu (VS zůstává)
  for (const r of d.paymentRequests) {
    if (r.status !== 'pending' || r.bookingId !== b.id || r.purpose !== 'booking') continue;
    r.label = `${service.name} ${formatDayShort(b.start)} ${formatTime(b.start)}`;
    if (r.dueAt > b.start) r.dueAt = b.start;
  }
  queueTemplateMessage(d, { key: 'reschedule', clientId: b.clientId, now: ctx.now, bookingId: b.id, vars: bookingVars(d, b) });
  audit(d, ctx, 'Přesun rezervace', `${formatDayShort(old.start)} ${formatTime(old.start)} → ${formatDayShort(b.start)} ${formatTime(b.start)}`, { bookingId: b.id, clientId: b.clientId });
  const offered = offerFreedSlot(d, ctx, { serviceId: b.serviceId, therapistId: old.therapistId, start: old.start, end: old.end, sessionId: old.sessionId, excludeClientId: b.clientId });
  return ok(b.id, [...check.warnings, ...(offered ? ['Původní termín nabídnut čekající listině.'] : [])]);
};

/** Úhrada ceny termínu na místě / z kreditu. */
function settle(d: ClinicState, ctx: Ctx, b: Booking, method: MoneyMethod | 'credit'): CommandResult<undefined> {
  if (b.payment.paid) return ok(undefined);
  const due = Math.max(0, b.price - b.payment.paidAmount);
  if (method === 'credit') {
    if (!moduleOn(d, 'credit')) return fail(MODULE_OFF.credit);
    const balance = clientCredit(d, b.clientId);
    if (balance < due) return fail(`Na kreditu je jen ${formatMoney(balance)}.`);
    addLedger(d, ctx, { clientId: b.clientId, amount: -due, kind: 'booking_payment', bookingId: b.id, note: 'Úhrada termínu z kreditu' });
    b.payment.method = 'credit';
  } else {
    const rec = addPayment(d, ctx, { clientId: b.clientId, amount: due, method, purpose: 'booking', bookingId: b.id, note: `Úhrada termínu ${MONEY_LABEL[method]}` });
    b.payment.settledBy = method;
    if (method === 'qr') closeRequests(d, ctx, b.id, 'booking', 'paid', rec);
  }
  closeRequests(d, ctx, b.id, 'booking', 'cancelled');
  if (b.payment.method === 'qr' && method !== 'qr') b.payment.method = 'onsite';
  b.payment.paid = true;
  b.payment.paidAmount = b.price;
  b.payment.paidAt = ctx.now;
  return ok(undefined);
}

/**
 * Oprava omylem zapsaného nedostavení: poplatek zmizí a s ním i to, co nedostavení udělalo s penězi.
 * - Předplacený termín: poplatek se ponechal z platby, zbytek šel klientovi zpět. Termín proběhl, platba za něj
 *   tedy platí celá – vrácená část se vezme zpět z kreditu (co tam už není, zůstane k úhradě na místě).
 * - Poplatek zaplacený penězi (karta, hotově, QR, převod) se započte na cenu termínu, klient neplatí dvakrát.
 * - Poplatek stržený z kreditu se vrátí na kredit; nezaplacený poplatek se zruší i s QR výzvou.
 * - Vstup z permanentky a náhradní termín se termínem spotřebují, není co vracet.
 */
function undoNoShowFee(d: ClinicState, ctx: Ctx, b: Booking): void {
  const fee = b.fee;
  closeRequests(d, ctx, b.id, 'storno_fee', 'cancelled');
  b.fee = undefined;
  if (!fee || fee.status !== 'paid' || fee.amount <= 0 || fee.settledBy === 'package_entry') return;
  if (b.payment.method === 'makeup') return;
  if (b.payment.paid && b.payment.paidAmount > 0) {
    // poplatek se ponechal z předplacené ceny; vrácený zbytek (refundPayment při nedostavení) patří zpět termínu
    const back = Math.max(0, b.payment.paidAmount - fee.amount);
    if (back <= 0) return;
    const take = Math.min(back, Math.max(0, clientCredit(d, b.clientId)));
    if (take > 0) addLedger(d, ctx, { clientId: b.clientId, amount: -take, kind: 'booking_payment', bookingId: b.id, note: 'Oprava docházky – termín proběhl, vrácená část platby zpět na termín' });
    const missing = back - take;
    if (missing > 0) {
      // zbytek už klient dostal (vyplacený kredit) – doplatí ho na místě
      b.payment.paidAmount -= missing;
      b.payment.paid = false;
      if (b.payment.method !== 'onsite' && b.payment.method !== 'qr') b.payment.method = 'onsite';
    }
    return;
  }
  if (fee.settledBy === 'credit') {
    addLedger(d, ctx, { clientId: b.clientId, amount: fee.amount, kind: 'refund', bookingId: b.id, note: 'Zrušení poplatku za nedostavení' });
    return;
  }
  // zaplaceno penězi: platba poplatku se přeúčtuje na cenu termínu
  const rec = d.payments.find((p) => p.bookingId === b.id && p.purpose === 'storno_fee' && p.amount === fee.amount);
  if (rec) {
    rec.purpose = 'booking';
    rec.note = `${rec.note} – přeúčtováno na termín (proběhl)`;
  }
  const applied = Math.min(fee.amount, Math.max(0, b.price - b.payment.paidAmount));
  b.payment.paidAmount += applied;
  if (b.payment.paidAmount >= b.price) {
    b.payment.paid = true;
    b.payment.paidAt = ctx.now;
    b.payment.settledBy = fee.settledBy;
    closeRequests(d, ctx, b.id, 'booking', 'cancelled');
  }
  if (fee.amount > applied)
    addLedger(d, ctx, { clientId: b.clientId, amount: fee.amount - applied, kind: 'refund', bookingId: b.id, note: 'Přeplatek poplatku po opravě docházky' });
}

export const markCompleted: Command<{ bookingId: Id; settleWith?: MoneyMethod | 'credit' | null }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Docházku zapisuje personál.');
  // platby přijímá recepce nebo majitel (finanční akce jsou v registry.ts jen pro ně); terapeut zapíše jen docházku
  if (input.settleWith && ctx.actor.role === 'therapist') return fail('Platbu zapisuje recepce nebo majitel – zapište jen, že termín proběhl.');
  const b = findBooking(d, input.bookingId);
  if (!b) return fail('Rezervace neexistuje.');
  if (b.status !== 'confirmed' && b.status !== 'no_show') return fail('Termín nelze označit jako proběhlý.');
  if (b.status === 'no_show') undoNoShowFee(d, ctx, b);
  b.status = 'completed';
  if (input.settleWith && (b.payment.method === 'onsite' || b.payment.method === 'qr') && !b.payment.paid) {
    const r = settle(d, ctx, b, input.settleWith);
    if (!r.ok) return r;
  }
  audit(d, ctx, 'Proběhlo', `${formatDayShort(b.start)} ${formatTime(b.start)}`, { bookingId: b.id, clientId: b.clientId });
  return ok(undefined);
};

export const settleBooking: Command<{ bookingId: Id; method: MoneyMethod | 'credit' }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Platby přijímá personál.');
  const b = findBooking(d, input.bookingId);
  if (!b) return fail('Rezervace neexistuje.');
  if (b.payment.paid) return fail('Termín je už zaplacený.');
  const r = settle(d, ctx, b, input.method);
  if (!r.ok) return r;
  audit(d, ctx, 'Úhrada termínu', `${formatMoney(b.price)} ${MONEY_LABEL[input.method]}`, { bookingId: b.id, clientId: b.clientId });
  return ok(undefined);
};

/** Poznámka u platby, kterou zapsala automatická docházka (předpoklad platby na místě kartou). */
export const AUTO_PAYMENT_NOTE = 'Úhrada na recepci (automaticky)';

/** Zaplaceno jen předpokladem automatické docházky? (i starší data bez příznaku – podle poznámky u platby) */
export function isAutoSettled(d: Pick<ClinicState, 'payments'>, b: Booking): boolean {
  if (!b.payment.paid || b.payment.method !== 'onsite') return false;
  if (b.payment.autoSettled) return true;
  return b.payment.settledBy === 'card' && d.payments.some((p) => p.bookingId === b.id && p.note === AUTO_PAYMENT_NOTE && p.method === 'card');
}

/**
 * Automatická docházka předpokládala, že klient zaplatil na místě kartou. Když nepřišel, platba neproběhla –
 * nesmí zůstat v tržbách ani se z ní nesmí „platit“ poplatek nebo vracet kredit. Vrátí true, když platbu zrušila.
 */
function revertAutoSettlement(d: ClinicState, b: Booking): boolean {
  if (!isAutoSettled(d, b)) return false;
  const i = d.payments.findIndex((p) => p.bookingId === b.id && (p.auto || p.note === AUTO_PAYMENT_NOTE) && p.method === 'card');
  if (i >= 0) d.payments.splice(i, 1);
  b.payment.paid = false;
  b.payment.paidAmount = 0;
  delete b.payment.paidAt;
  delete b.payment.settledBy;
  delete b.payment.autoSettled;
  return true;
}

export const markNoShow: Command<{ bookingId: Id }, { message: string }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Docházku zapisuje personál.');
  const b = findBooking(d, input.bookingId);
  if (!b) return fail('Rezervace neexistuje.');
  if (b.status !== 'confirmed' && b.status !== 'completed') return fail('Nedostavení lze zapsat jen u potvrzeného termínu.');
  if (b.start > ctx.now) return fail('Termín ještě nezačal.');
  const pct = bookingPolicy(d, b).noShowFeePct;
  // termín už prošel automatickou docházkou: předpokládaná platba kartou neproběhla
  const reverted = b.status === 'completed' && revertAutoSettlement(d, b);
  b.status = 'no_show';
  let message: string;
  if (b.payment.method === 'package') {
    const pkg = b.payment.packageId ? getPackage(d, b.payment.packageId) : undefined;
    const unit = pkg ? packageUsage(d, pkg, dateOf(ctx.now)).unitValue : 0;
    b.fee = { amount: unit, pct: 100, status: 'paid', reason: 'no_show', settledBy: 'package_entry' };
    message = 'Vstup z permanentky propadl.';
  } else if (b.payment.method === 'makeup') {
    b.fee = { amount: b.payment.paidAmount, pct: 100, status: 'paid', reason: 'no_show', settledBy: b.payment.packageId ? 'package_entry' : 'credit' };
    message = 'Náhradní termín propadl.';
  } else if (b.payment.paid && b.payment.paidAmount > 0) {
    const fee = Math.round((b.payment.paidAmount * pct) / 100);
    b.fee = { amount: fee, pct, status: 'paid', reason: 'no_show', settledBy: 'credit' };
    const back = b.payment.paidAmount - fee;
    message = `Poplatek ${formatMoney(fee)} (${formatPercent(pct)}).` + (back > 0 ? ' ' + refundPayment(d, ctx, b, back, 'Vrácení části platby') : '');
  } else {
    message = chargeFee(d, ctx, b, Math.round((b.price * pct) / 100), pct, 'no_show');
  }
  closeRequests(d, ctx, b.id, 'booking', 'cancelled');
  queueTemplateMessage(d, { key: 'no_show', clientId: b.clientId, now: ctx.now, bookingId: b.id, vars: { ...bookingVars(d, b), poplatek: message } });
  const notices: string[] = reverted ? ['Platba kartou zapsaná automatickou docházkou je zrušená – klient nepřišel, nic nezaplatil.'] : [];
  const limit = d.settings.policy.blockAfterNoShows;
  if (limit > 0) {
    const since = addDays(ctx.now, -90);
    const count = bookingsOfClient(d, b.clientId).filter((x) => x.status === 'no_show' && x.start >= since).length;
    const c = d.clients.find((x) => x.id === b.clientId);
    if (c && count >= limit && !c.blocked) {
      c.blocked = true;
      notices.push(`Klient má ${count} nedostavení za 90 dní – online rezervace byly pozastaveny.`);
    }
  }
  audit(d, ctx, 'Nedostavení', `${formatDayShort(b.start)} ${formatTime(b.start)} · ${message}`, { bookingId: b.id, clientId: b.clientId });
  return ok({ message }, notices);
};

export const waiveFee: Command<{ bookingId: Id; reason: string }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Poplatky upravuje personál.');
  const b = findBooking(d, input.bookingId);
  if (!b || !b.fee) return fail('Rezervace nemá poplatek.');
  if (b.fee.status === 'waived') return fail('Poplatek už byl odpuštěn.');
  if (b.fee.status === 'paid' && b.fee.settledBy === 'credit' && b.fee.amount > 0)
    addLedger(d, ctx, { clientId: b.clientId, amount: b.fee.amount, kind: 'refund', bookingId: b.id, note: 'Odpuštění poplatku' });
  if (b.fee.status === 'paid' && b.fee.settledBy !== 'credit' && b.fee.settledBy !== 'package_entry' && b.fee.amount > 0)
    addLedger(d, ctx, { clientId: b.clientId, amount: b.fee.amount, kind: 'refund', bookingId: b.id, note: moduleOn(d, 'credit') ? 'Odpuštění poplatku (vráceno na kredit)' : 'Odpuštění poplatku (k vrácení klientovi)' });
  closeRequests(d, ctx, b.id, 'storno_fee', 'cancelled');
  b.fee.status = 'waived';
  b.fee.settledBy = undefined;
  b.fee.waivedReason = input.reason.trim() || 'Odpuštěno personálem';
  audit(d, ctx, 'Odpuštění poplatku', b.fee.waivedReason, { bookingId: b.id, clientId: b.clientId });
  return ok(undefined, ['Poplatek odpuštěn.']);
};

export const payFee: Command<{ bookingId: Id; method: MoneyMethod | 'credit' }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Platby přijímá personál.');
  const b = findBooking(d, input.bookingId);
  if (!b || !b.fee || b.fee.status !== 'due') return fail('Rezervace nemá neuhrazený poplatek.');
  if (input.method === 'credit') {
    if (!moduleOn(d, 'credit')) return fail(MODULE_OFF.credit);
    const balance = clientCredit(d, b.clientId);
    if (balance < b.fee.amount) return fail(`Na kreditu je jen ${formatMoney(balance)}.`);
    addLedger(d, ctx, { clientId: b.clientId, amount: -b.fee.amount, kind: 'storno_fee', bookingId: b.id, note: 'Úhrada storno poplatku' });
  } else {
    const rec = addPayment(d, ctx, { clientId: b.clientId, amount: b.fee.amount, method: input.method, purpose: 'storno_fee', bookingId: b.id, note: 'Úhrada storno poplatku' });
    if (input.method === 'qr') closeRequests(d, ctx, b.id, 'storno_fee', 'paid', rec);
  }
  closeRequests(d, ctx, b.id, 'storno_fee', 'cancelled');
  b.fee.status = 'paid';
  b.fee.settledBy = input.method;
  audit(d, ctx, 'Úhrada poplatku', formatMoney(b.fee.amount), { bookingId: b.id, clientId: b.clientId });
  return ok(undefined);
};

export const updateBookingNote: Command<{ bookingId: Id; note: string }> = (d, input, ctx) => {
  const b = findBooking(d, input.bookingId);
  if (!b) return fail('Rezervace neexistuje.');
  const denied = ensureOwnBooking(ctx, b);
  if (denied) return fail(denied);
  b.note = input.note.trim();
  return ok(undefined);
};

/* ------------------------------------------------------------------ */
/* QR platby (platební výzvy)                                          */
/* ------------------------------------------------------------------ */

export interface PaymentRequestInput {
  clientId: Id;
  purpose: PaymentPurpose;
  /** Úhrada termínu nebo storno poplatku. */
  bookingId?: Id;
  /** Nákup permanentky – vznikne až po zaplacení. */
  packageTemplateId?: Id;
  /** Dobití kreditu. */
  amount?: number;
  /** Poslat klientovi platební údaje e-mailem (u výzev z recepce). */
  sendEmail?: boolean;
  /** Variabilní symbol, který už klient viděl v QR (recepce). */
  vs?: string;
}

/** Klient smí mít najednou nejvýš tolik nezaplacených QR výzev k nákupu permanentky a dobití kreditu… */
export const MAX_CLIENT_PENDING_REQUESTS = 3;
/** …a za 24 hodin jich založit nejvýš tolik (i když je mezitím zruší). */
export const MAX_CLIENT_REQUESTS_PER_DAY = 10;

/**
 * Výzva k nákupu permanentky nebo dobití kreditu z portálu: stejná čekající výzva (účel, částka, permanentka)
 * se použije znovu, jinak nejvýš 3 čekající a 10 za den. Bez limitu šlo zakládat výzvy dokola – každá
 * s vlastním VS a e-mailem (zahlcení fronty e-mailů, vyčerpání VS v měsíci).
 */
function limitClientRequest(d: ClinicState, ctx: Ctx, req: NewRequest): CommandResult<NewRequest | PaymentRequest> {
  if (isStaff(ctx)) return ok(req);
  const own = d.paymentRequests.filter((r) => r.clientId === req.clientId && r.createdBy === 'client' && (r.purpose === 'package' || r.purpose === 'credit_topup'));
  const pending = own.filter((r) => r.status === 'pending');
  const same = pending.find((r) => r.purpose === req.purpose && r.amount === Math.round(req.amount) && (r.packageTemplateId ?? null) === (req.packageTemplateId ?? null));
  if (same) return ok(same);
  if (pending.length >= MAX_CLIENT_PENDING_REQUESTS)
    return fail(`Máte ${countLabel(pending.length, ['nezaplacenou QR platbu', 'nezaplacené QR platby', 'nezaplacených QR plateb'])}. Zaplaťte nebo zrušte některou z nich a pak založte novou.`);
  const dayAgo = addHours(ctx.now, -24);
  if (own.filter((r) => r.at > dayAgo).length >= MAX_CLIENT_REQUESTS_PER_DAY) return fail('Za poslední den jste založili příliš mnoho QR plateb. Zkuste to prosím zítra.');
  return ok(req);
}

/** Ověří vstup výzvy; vrátí existující čekající výzvu ke stejnému termínu/poplatku, pokud je. */
function prepareRequest(d: ClinicState, input: PaymentRequestInput, ctx: Ctx): CommandResult<NewRequest | PaymentRequest> {
  // klient v portálu platí QR až po spuštění online rezervací (do té doby platby zakládá jen personál)
  if (ctx.actor.role === 'client' && !onlineOpen(d)) return fail(onlineClosedMessage(d));
  if (input.purpose === 'package' && !moduleOn(d, 'packages')) return fail(MODULE_OFF.packages);
  if (input.purpose === 'credit_topup' && !moduleOn(d, 'credit')) return fail(MODULE_OFF.credit);
  if (!qrReady(d.settings.payments)) return fail('QR platba není nastavená – doplňte číslo účtu v Nastavení → Platby.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== input.clientId) return fail('Nemáte oprávnění.');
  const client = getClient(d, input.clientId);
  if (!client) return fail('Klient neexistuje.');
  const due = addHours(ctx.now, d.settings.payments.qrDueHours);
  switch (input.purpose) {
    case 'booking':
    case 'storno_fee': {
      const b = input.bookingId ? findBooking(d, input.bookingId) : undefined;
      if (!b || b.clientId !== client.id) return fail('Rezervace neexistuje.');
      const existing = d.paymentRequests.find((r) => r.status === 'pending' && r.bookingId === b.id && r.purpose === input.purpose);
      if (existing) return ok(existing);
      const svc = getService(d, b.serviceId);
      const when = `${formatDayShort(b.start)} ${formatTime(b.start)}`;
      if (input.purpose === 'storno_fee') {
        if (!b.fee || b.fee.status !== 'due') return fail('Rezervace nemá neuhrazený poplatek.');
        return ok({ clientId: client.id, purpose: 'storno_fee', amount: b.fee.amount, label: `${b.fee.reason === 'no_show' ? 'Poplatek za nedostavení' : 'Storno poplatek'} ${when}`, bookingId: b.id, dueAt: due, vs: input.vs });
      }
      if (b.payment.paid) return fail('Termín je už zaplacený.');
      if (b.status !== 'confirmed' && !(b.status === 'completed' && isStaff(ctx))) return fail('Platit lze jen potvrzený termín.');
      if (b.payment.method !== 'onsite' && b.payment.method !== 'qr' && b.payment.method !== 'makeup') return fail('Termín se platí jinak.');
      const amount = b.price - b.payment.paidAmount;
      if (amount <= 0) return fail('Termín je už zaplacený.');
      return ok({ clientId: client.id, purpose: 'booking', amount, label: `${svc?.name ?? 'Termín'} ${when}`, bookingId: b.id, dueAt: b.start > ctx.now ? minStr(due, b.start) : due, vs: input.vs });
    }
    case 'package': {
      const tpl = input.packageTemplateId ? getPackageTemplate(d, input.packageTemplateId) : undefined;
      if (!tpl || !tpl.active) return fail('Permanentka není v nabídce.');
      return limitClientRequest(d, ctx, { clientId: client.id, purpose: 'package', amount: tpl.priceCzk, label: `Permanentka ${tpl.name}`, packageTemplateId: tpl.id, dueAt: due, vs: input.vs });
    }
    case 'credit_topup': {
      const amount = Math.round(input.amount ?? 0);
      if (!Number.isFinite(amount) || amount < 100) return fail('Minimální dobití je 100 Kč.');
      if (amount > 100000) return fail('Maximální jednorázové dobití je 100 000 Kč.');
      return limitClientRequest(d, ctx, { clientId: client.id, purpose: 'credit_topup', amount, label: 'Dobití kreditu', dueAt: due, vs: input.vs });
    }
    default:
      return fail('Neznámý účel platby.');
  }
}

const isRequest = (x: NewRequest | PaymentRequest): x is PaymentRequest => 'id' in x;

function paymentDetailsText(d: ClinicState, r: PaymentRequest): string {
  const p = d.settings.payments;
  const message = paymentMessage(d, r);
  return [
    `Částka: ${formatMoney(r.amount)}`,
    `Číslo účtu: ${p.accountNumber || formatIban(p.iban)}`,
    `IBAN: ${formatIban(p.iban)}`,
    `Variabilní symbol: ${r.vs}`,
    ...(message ? [`Zpráva pro příjemce: ${noAutoLink(message)}`] : []),
    `Splatnost: ${formatDateTimeShort(r.dueAt)}`,
  ].join('\n');
}

/** Vytvoří platební výzvu (QR Platbu). Klient ji zadá v portálu, recepce ji může poslat e-mailem. */
export const createPaymentRequest: Command<PaymentRequestInput, { requestId: Id; vs: string }> = (d, input, ctx) => {
  const prepared = prepareRequest(d, input, ctx);
  if (!prepared.ok) return prepared;
  if (isRequest(prepared.value)) return ok({ requestId: prepared.value.id, vs: prepared.value.vs }, ['Platební výzva už existuje.']);
  const req = addPaymentRequest(d, ctx, prepared.value);
  if (req.purpose === 'booking') {
    const b = findBooking(d, req.bookingId ?? '');
    if (b && b.payment.method === 'onsite') b.payment.method = 'qr';
  }
  const client = getClient(d, req.clientId);
  const notices: string[] = [];
  if (client?.email && (input.sendEmail || !isStaff(ctx))) {
    addManualMessage(d, {
      clientId: client.id,
      channel: 'email',
      subject: `Platební údaje – ${req.label}`,
      body: `Dobrý den, ${noAutoLink(client.firstName)},\n\nposíláme platební údaje k platbě „${req.label}“. Nejrychleji zaplatíte naskenováním QR kódu v bankovní aplikaci.\n\n${paymentDetailsText(d, req)}\n\n${d.settings.senderName}`,
      now: ctx.now,
    });
    if (isStaff(ctx)) notices.push(outgoingStatus(d) === 'queued' ? 'Platební údaje odcházejí klientovi e-mailem.' : 'Platební údaje odeslány e-mailem (simulace).');
  }
  audit(d, ctx, 'Platební výzva QR', `${req.label} · ${formatMoney(req.amount)} · VS ${req.vs}`, { clientId: req.clientId, bookingId: req.bookingId });
  return ok({ requestId: req.id, vs: req.vs }, notices);
};

/**
 * Peníze dorazily: zapíše platbu a provede, za co klient platil. `received` = skutečně přijatá částka
 * (platba z účtu): dobití kreditu připíše celou, u ostatních se zapíše částka výzvy a přeplatek řeší volající
 * (`extra` doplní do potvrzení pro klienta).
 */
function applyRequestPayment(d: ClinicState, ctx: Ctx, r: PaymentRequest, opts: { received?: number; extra?: string } = {}): string {
  const note = `QR platba · ${r.label}`;
  // platba za něco, co už k úhradě není: peníze zůstanou klientovi (bez bonusu – nejde o dobití kreditu)
  const toCredit = (why: string): string => {
    const payment = addPayment(d, ctx, { clientId: r.clientId, amount: r.amount, method: 'qr', purpose: 'credit_topup', vs: r.vs, note: `${note} · ${why}` });
    addLedger(d, ctx, { clientId: r.clientId, amount: r.amount, kind: 'refund', method: 'qr', note: why });
    r.paymentId = payment.id;
    return moduleOn(d, 'credit')
      ? `${why} Částka ${formatMoney(r.amount)} je připsaná na kredit.`
      : `${why} Částku ${formatMoney(r.amount)} vám vrátíme.`;
  };
  let message: string;
  switch (r.purpose) {
    case 'booking': {
      const b = findBooking(d, r.bookingId ?? '');
      if (!b || b.payment.paid || (b.status !== 'confirmed' && b.status !== 'completed')) {
        message = toCredit('Termín už na platbu nečeká.');
        break;
      }
      const rec = addPayment(d, ctx, { clientId: r.clientId, amount: r.amount, method: 'qr', purpose: 'booking', bookingId: b.id, vs: r.vs, note });
      r.paymentId = rec.id;
      if (b.payment.method === 'onsite') b.payment.method = 'qr';
      b.payment.paid = true;
      b.payment.paidAmount = b.payment.paidAmount + r.amount;
      b.payment.paidAt = ctx.now;
      b.payment.settledBy = 'qr';
      message = 'Termín je zaplacený.';
      break;
    }
    case 'storno_fee': {
      const b = findBooking(d, r.bookingId ?? '');
      if (!b || !b.fee || b.fee.status !== 'due') {
        message = toCredit('Poplatek už není k úhradě.');
        break;
      }
      const rec = addPayment(d, ctx, { clientId: r.clientId, amount: r.amount, method: 'qr', purpose: 'storno_fee', bookingId: b.id, vs: r.vs, note });
      r.paymentId = rec.id;
      b.fee.status = 'paid';
      b.fee.settledBy = 'qr';
      message = 'Poplatek je uhrazený.';
      break;
    }
    case 'package': {
      const tpl = r.packageTemplateId ? getPackageTemplate(d, r.packageTemplateId) : undefined;
      if (!tpl) {
        message = toCredit('Permanentka už v nabídce není.');
        break;
      }
      const id = newId('pk');
      const rec = addPayment(d, ctx, { clientId: r.clientId, amount: r.amount, method: 'qr', purpose: 'package', packageId: id, vs: r.vs, note });
      issuePackage(d, ctx, r.clientId, { ...tpl, priceCzk: r.amount }, 'qr', id, undefined, r.createdBy === 'client');
      r.paymentId = rec.id;
      r.packageId = id;
      message = `Permanentka ${tpl.name} je aktivní.`;
      break;
    }
    case 'credit_topup':
    default: {
      const amount = Math.round(opts.received ?? r.amount);
      const { bonus, payment } = applyTopUp(d, ctx, r.clientId, amount, 'qr', r.vs);
      r.paymentId = payment.id;
      message = `Kredit ${formatMoney(amount)} připsán${bonus ? ` (+ bonus ${formatMoney(bonus)})` : ''}.`;
    }
  }
  r.status = 'paid';
  r.resolvedAt = ctx.now;
  r.resolvedBy = ctx.actor.name;
  queueTemplateMessage(d, {
    key: 'payment_received',
    clientId: r.clientId,
    now: ctx.now,
    bookingId: r.bookingId,
    vars: { částka: formatMoney(opts.received ?? r.amount), vs: r.vs, co_zaplaceno: opts.extra ? `${message} ${opts.extra}` : message },
  });
  return message;
}

/** Recepce: peníze z QR platby dorazily (podle VS na výpisu). */
export const confirmPaymentRequest: Command<{ requestId: Id }, { message: string }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Přijetí platby potvrzuje personál.');
  const r = d.paymentRequests.find((x) => x.id === input.requestId);
  if (!r) return fail('Platební výzva neexistuje.');
  if (r.status !== 'pending') return fail(r.status === 'paid' ? 'Výzva je už zaplacená.' : 'Výzva byla zrušena.');
  const message = applyRequestPayment(d, ctx, r);
  audit(d, ctx, 'Přijatá QR platba', `${r.label} · ${formatMoney(r.amount)} · VS ${r.vs}`, { clientId: r.clientId, bookingId: r.bookingId });
  return ok({ message });
};

/** Recepce: klient naskenoval QR u pultu a hned zaplatil. */
export const receiveQrPayment: Command<PaymentRequestInput, { requestId: Id; message: string }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Platby přijímá personál.');
  const prepared = prepareRequest(d, input, ctx);
  if (!prepared.ok) return prepared;
  const r = isRequest(prepared.value) ? prepared.value : addPaymentRequest(d, ctx, prepared.value);
  const message = applyRequestPayment(d, ctx, r);
  audit(d, ctx, 'Přijatá QR platba', `${r.label} · ${formatMoney(r.amount)} · VS ${r.vs}`, { clientId: r.clientId, bookingId: r.bookingId });
  return ok({ requestId: r.id, message });
};

/** Zruší čekající výzvu. Termín pak zůstane k úhradě na místě. */
export const cancelPaymentRequest: Command<{ requestId: Id }> = (d, input, ctx) => {
  const r = d.paymentRequests.find((x) => x.id === input.requestId);
  if (!r) return fail('Platební výzva neexistuje.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== r.clientId) return fail('Nemáte oprávnění.');
  if (r.status !== 'pending') return fail('Výzva už není aktivní.');
  r.status = 'cancelled';
  r.resolvedAt = ctx.now;
  r.resolvedBy = ctx.actor.name;
  if (r.purpose === 'booking') {
    const b = findBooking(d, r.bookingId ?? '');
    if (b && !b.payment.paid && b.payment.method === 'qr') b.payment.method = 'onsite';
  }
  audit(d, ctx, 'Zrušená platební výzva', `${r.label} · VS ${r.vs}`, { clientId: r.clientId, bookingId: r.bookingId });
  return ok(undefined, r.purpose === 'booking' ? ['Termín zůstává k úhradě na místě.'] : []);
};

/** Klient v portálu oznámí, že platbu odeslal (personál ji pak hledá na výpisu). */
export const notifyPaymentSent: Command<{ requestId: Id }> = (d, input, ctx) => {
  const r = d.paymentRequests.find((x) => x.id === input.requestId);
  if (!r) return fail('Platební výzva neexistuje.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== r.clientId) return fail('Nemáte oprávnění.');
  if (r.status !== 'pending') return fail('Výzva už není aktivní.');
  r.clientNotifiedAt = ctx.now;
  return ok(undefined);
};

/* ------------------------------------------------------------------ */
/* Platby z účtu: Fio automaticky, ostatní banky nahraným výpisem      */
/* ------------------------------------------------------------------ */

/** Kolik plateb nejvýš zpracovat jedním příkazem (delší výpis posílá aplikace po částech). */
export const MAX_BANK_IMPORT = 500;

export interface BankImportInput {
  source: BankPayment['source'];
  payments: IncomingPayment[];
}

export interface BankImportReport {
  /** Nově načtené platby. */
  imported: number;
  /** Uhradily platební výzvu (termín, permanentku, dobití kreditu, poplatek). */
  paired: number;
  /** Připsané na kredit klienta. */
  credited: number;
  /** Čekají, až je recepce přiřadí. */
  unassigned: number;
  /** Už načtené dřív (stejný pohyb z banky nebo z výpisu). */
  duplicates: number;
  /** Odchozí, v cizí měně nebo neúplné. */
  skipped: number;
}

const canHandleMoney = (ctx: Ctx): boolean => ctx.actor.role === 'owner' || ctx.actor.role === 'reception';
const MONEY_STAFF_ONLY = 'Platby z účtu vyřizuje majitel nebo recepce.';

const bankText = (v: unknown, max = 200): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : undefined;
};

const byRequestAge = (a: PaymentRequest, b: PaymentRequest): number => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1);

/**
 * Peníze, které recepce už zapsala ručně a které banka ještě nepřiřadila k žádnému pohybu na účtu: potvrzená
 * výzva nebo platba převodem stejného klienta na stejnou částku do týdne od data platby. Pohyb na účtu
 * jsou pak ty samé peníze – nesmí se připsat podruhé.
 */
function recordedByStaff(d: ClinicState, clientId: Id, amount: number, date: LocalDate): { request?: PaymentRequest; payment?: PaymentRecord } | null {
  const near = (at: LocalDateTime | undefined): boolean => !!at && Math.abs(daysBetween(dateOf(at), date)) <= 7;
  const request = d.paymentRequests.find(
    (r) => r.clientId === clientId && r.status === 'paid' && sameAmount(r.amount, amount) && near(r.resolvedAt) && !d.bankPayments.some((b) => b.requestId === r.id),
  );
  if (request) return { request };
  const payment = d.payments.find((p) => p.clientId === clientId && p.method === 'transfer' && !p.bankPaymentId && sameAmount(p.amount, amount) && near(p.at));
  return payment ? { payment } : null;
}

/** Záznam o přijetí peněz patří k platbě z účtu (podruhé se k jinému pohybu nepřiřadí). */
function linkRecord(d: ClinicState, bp: BankPayment, paymentId: Id | undefined): void {
  const rec = paymentId ? d.payments.find((p) => p.id === paymentId) : undefined;
  if (rec) rec.bankPaymentId = bp.id;
}

/**
 * Připíše platbu z účtu na kredit klienta a pošle mu potvrzení. Bez modulu kreditu ji nechá recepci.
 * Automatika (ne ruční přiřazení) napřed zkontroluje, jestli stejné peníze už nezapsala recepce.
 */
function creditFromBank(d: ClinicState, ctx: Ctx, bp: BankPayment, clientId: Id, why: string, auto = true): void {
  bp.clientId = clientId;
  const recorded = auto ? recordedByStaff(d, clientId, bp.amount, dateOf(bp.at)) : null;
  if (recorded) {
    bp.status = 'paired';
    if (recorded.request) {
      bp.requestId = recorded.request.id;
      bp.note = `${why} Platbu „${recorded.request.label}“ už potvrdila recepce – nic dalšího se nepřipisuje.`;
    } else if (recorded.payment) {
      recorded.payment.bankPaymentId = bp.id;
      bp.note = `${why} Platbu převodem už ${formatDate(recorded.payment.at)} zapsala recepce – nic dalšího se nepřipisuje.`;
    }
    return;
  }
  if (!moduleOn(d, 'credit')) {
    bp.status = 'unassigned';
    bp.note = `${why} Kredit je vypnutý – platbu vyřiďte ručně (úhrada na recepci nebo vrácení).`;
    return;
  }
  const amount = Math.round(bp.amount);
  const { bonus, payment } = applyTopUp(d, ctx, clientId, amount, 'transfer', bp.vs);
  payment.bankPaymentId = bp.id;
  const bonusText = bonus ? ` (+ bonus ${formatMoney(bonus)})` : '';
  bp.status = 'credited';
  bp.note = `${why} Připsáno na kredit${bonusText}.`;
  queueTemplateMessage(d, {
    key: 'payment_received',
    clientId,
    now: ctx.now,
    vars: { částka: formatMoney(amount), vs: bp.vs || 'neuveden', co_zaplaceno: `Částka je připsaná na váš kredit${bonusText}.` },
  });
  audit(d, ctx, 'Platba z účtu na kredit', `${formatMoney(amount)} · ${why}`, { clientId });
}

/** Platba z účtu uhradí výzvu; přeplatek jde na kredit, nižší částka celá na kredit (výzva zůstane otevřená). */
function payRequestFromBank(d: ClinicState, ctx: Ctx, bp: BankPayment, r: PaymentRequest, by: string): void {
  bp.clientId = r.clientId;
  if (r.purpose !== 'credit_topup' && bp.amount < r.amount - 0.5) {
    creditFromBank(d, ctx, bp, r.clientId, `${by}: částka je nižší než výzva „${r.label}“ (${formatMoney(r.amount)}), výzva zůstává otevřená.`);
    return;
  }
  const surplus = r.purpose === 'credit_topup' ? 0 : Math.round(bp.amount - r.amount);
  let extra = '';
  if (surplus >= 1) {
    if (moduleOn(d, 'credit')) {
      const { bonus, payment } = applyTopUp(d, ctx, r.clientId, surplus, 'transfer', r.vs);
      payment.bankPaymentId = bp.id;
      extra = `Přeplatek ${formatMoney(surplus)} je připsaný na kredit${bonus ? ` (+ bonus ${formatMoney(bonus)})` : ''}.`;
    } else extra = `Přeplatek ${formatMoney(surplus)} – kredit je vypnutý, vraťte ho klientovi nebo ho zapište ručně.`;
  }
  const message = applyRequestPayment(d, ctx, r, { received: bp.amount, extra: surplus >= 1 && moduleOn(d, 'credit') ? extra : undefined });
  linkRecord(d, bp, r.paymentId);
  bp.status = 'paired';
  bp.requestId = r.id;
  bp.note = [`${by}: ${r.label} – ${message}`, extra].filter(Boolean).join(' ');
  audit(d, ctx, 'Přijatá QR platba', `${r.label} · ${formatMoney(bp.amount)} · ${by}`, { clientId: r.clientId, bookingId: r.bookingId });
}

/**
 * Komu platba patří: 1) variabilní symbol otevřené výzvy, 2) jméno klienta ve zprávě pro příjemce
 * (nebo jméno majitele účtu) a otevřená výzva na stejnou částku, 3) jinak kredit poznaného klienta.
 * Co se poznat nedá (cizí platba, víc klientů stejného jména), čeká na recepci.
 */
function settleBankPayment(d: ClinicState, ctx: Ctx, bp: BankPayment, index: NameIndex): void {
  const date = dateOf(bp.at);
  const vs = vsKey(bp.vs);
  let vsNote = '';
  if (vs) {
    // platba odeslaná před vznikem výzvy k ní nepatří (náhodná shoda VS)
    const withVs = d.paymentRequests.filter((r) => vsKey(r.vs) === vs && dateOf(r.at) <= date);
    const open = withVs.filter((r) => r.status === 'pending');
    if (open.length === 1) return payRequestFromBank(d, ctx, bp, open[0], `VS ${vs}`);
    const owners = new Set(withVs.map((r) => r.clientId));
    if (!open.length && owners.size === 1) {
      const clientId = withVs[0].clientId;
      // výzvu už potvrdila recepce (nebo klient zaplatil u pultu) – tohle jsou ty peníze, nic dalšího se nepřipisuje
      const confirmed = withVs.find((r) => r.status === 'paid' && !d.bankPayments.some((b) => b.requestId === r.id));
      if (confirmed) {
        bp.status = 'paired';
        bp.clientId = clientId;
        bp.requestId = confirmed.id;
        bp.note = `VS ${vs}: ${confirmed.label} – platbu už dřív potvrdila recepce.`;
        const surplus = Math.round(bp.amount - confirmed.amount);
        linkRecord(d, bp, confirmed.paymentId);
        if (surplus >= 1 && moduleOn(d, 'credit')) {
          const { bonus, payment } = applyTopUp(d, ctx, clientId, surplus, 'transfer', bp.vs);
          payment.bankPaymentId = bp.id;
          bp.note += ` Přeplatek ${formatMoney(surplus)} je připsaný na kredit${bonus ? ` (+ bonus ${formatMoney(bonus)})` : ''}.`;
          audit(d, ctx, 'Platba z účtu na kredit', `Přeplatek ${formatMoney(surplus)} · VS ${vs}`, { clientId });
        } else if (surplus >= 1) bp.note += ` Přeplatek ${formatMoney(surplus)} – vraťte ho klientovi nebo ho zapište ručně.`;
        return;
      }
      return creditFromBank(d, ctx, bp, clientId, `VS ${vs} patří k už vyřízené výzvě „${withVs[0].label}“.`);
    }
    vsNote = open.length > 1 ? `VS ${vs} má víc otevřených výzev. ` : `VS ${vs} nepatří žádné výzvě. `;
  }
  const payer = identifyPayer(d, bp, index);
  if (payer.client) {
    const client = payer.client;
    const by = payer.by === 'account' ? 'Majitel účtu' : 'Jméno ve zprávě';
    const open = d.paymentRequests.filter((r) => r.status === 'pending' && r.clientId === client.id && dateOf(r.at) <= date).sort(byRequestAge);
    const exact = open.find((r) => sameAmount(r.amount, bp.amount));
    if (exact) return payRequestFromBank(d, ctx, bp, exact, by);
    // jiná částka bez VS: záměr neznáme (dobití kreditu, záloha…) – připíše se celá na kredit
    return creditFromBank(d, ctx, bp, client.id, `${vsNote}${by}: ${clientName(client)}${open.length ? ', žádná otevřená výzva na tuto částku' : ''}.`);
  }
  bp.status = 'unassigned';
  bp.note = payer.ambiguous
    ? `${vsNote}Stejné jméno má víc klientů (${payer.ambiguous.length}) – vyberte, komu platba patří.`
    : `${vsNote}Ve zprávě pro příjemce není jméno klienta z kartotéky.`;
}

/**
 * Načte příchozí platby z účtu provozovny (Fio automaticky, ostatní banky z nahraného výpisu) a spáruje je.
 * Stejná platba se nenačte dvakrát; platby se zpracují od nejstarší (první uhradí výzvu, opakovaná jde na kredit).
 */
export const importBankPayments: Command<BankImportInput, BankImportReport> = (d, input, ctx) => {
  if (!canHandleMoney(ctx)) return fail(MONEY_STAFF_ONLY);
  if (input.source !== 'fio' && input.source !== 'statement') return fail('Neznámý zdroj plateb.');
  if (!Array.isArray(input.payments)) return fail('Chybí seznam plateb.');
  if (input.payments.length > MAX_BANK_IMPORT) return fail(`Najednou lze zpracovat nejvýš ${MAX_BANK_IMPORT} plateb.`);
  const report: BankImportReport = { imported: 0, paired: 0, credited: 0, unassigned: 0, duplicates: 0, skipped: 0 };
  const known = new Set(d.bankPayments.map((b) => b.id));
  const valid: { p: IncomingPayment; id: Id; amount: number }[] = [];
  for (const p of input.payments) {
    const rawId = bankText(p?.id, 300);
    const amount = typeof p?.amount === 'number' && Number.isFinite(p.amount) ? Math.round(p.amount * 100) / 100 : NaN;
    const currency = bankText(p?.currency)?.toUpperCase();
    if (!rawId || !isValidLocalDate(p.date) || !(amount > 0) || amount > 10_000_000 || (currency && currency !== 'CZK')) {
      report.skipped++;
      continue;
    }
    const id = bankPaymentKey(input.source, rawId);
    if (known.has(id)) {
      report.duplicates++;
      continue;
    }
    known.add(id);
    valid.push({ p, id, amount });
  }
  valid.sort((a, b) => (a.p.date < b.p.date ? -1 : a.p.date > b.p.date ? 1 : 0));
  const index = nameIndex(d.clients);
  for (const { p, id, amount } of valid) {
    const bp: BankPayment = {
      id,
      at: `${p.date}T00:00`,
      amount,
      vs: vsKey(bankText(p.vs, 20)).slice(0, 10) || undefined,
      message: bankText(p.message),
      counterName: bankText(p.counterName, 120),
      counterAccount: bankText(p.counterAccount, 60),
      source: input.source,
      status: 'unassigned',
      note: '',
      importedAt: ctx.now,
    };
    settleBankPayment(d, ctx, bp, index);
    if (bp.status !== 'unassigned') {
      bp.resolvedAt = ctx.now;
      bp.resolvedBy = ctx.actor.name;
    }
    d.bankPayments.push(bp);
    report.imported++;
    if (bp.status === 'paired') report.paired++;
    else if (bp.status === 'credited') report.credited++;
    else report.unassigned++;
  }
  if (report.imported) {
    const from = input.source === 'fio' ? 'z Fio' : 'z výpisu';
    audit(d, ctx, 'Platby z účtu', `${report.imported} ${from}: spárováno ${report.paired}, na kredit ${report.credited}, k přiřazení ${report.unassigned}`);
  }
  return ok(report, report.imported ? [bankImportSummary(report)] : []);
};

/** „Spárováno 3, na kredit 1, k přiřazení 2.“ */
export function bankImportSummary(r: BankImportReport): string {
  if (!r.imported) return r.duplicates ? 'Všechny platby z výpisu už systém zná.' : 'Ve výpisu nejsou žádné příchozí platby v Kč.';
  const parts = [r.paired && `spárováno ${r.paired}`, r.credited && `na kredit ${r.credited}`, r.unassigned && `k přiřazení ${r.unassigned}`].filter(Boolean);
  const head = `Načteno ${countLabel(r.imported, ['platba', 'platby', 'plateb'])}`;
  return `${head}: ${parts.join(', ')}.${r.duplicates ? ` ${countLabel(r.duplicates, ['platba', 'platby', 'plateb'])} už systém znal.` : ''}`;
}

/** Recepce přiřadí platbu klientovi: uhradí jeho otevřenou výzvu, nebo ji připíše na kredit. */
export const assignBankPayment: Command<{ bankPaymentId: Id; clientId: Id; requestId?: Id }, { message: string }> = (d, input, ctx) => {
  if (!canHandleMoney(ctx)) return fail(MONEY_STAFF_ONLY);
  const bp = d.bankPayments.find((b) => b.id === input.bankPaymentId);
  if (!bp) return fail('Platba neexistuje.');
  if (bp.status !== 'unassigned' && bp.status !== 'ignored') return fail('Platba je už vyřízená.');
  const client = getClient(d, input.clientId);
  if (!client) return fail('Klient neexistuje.');
  if (client.anonymizedAt) return fail(ANONYMIZED);
  const by = `Přiřadil(a) ${ctx.actor.name}`;
  if (input.requestId) {
    const r = d.paymentRequests.find((x) => x.id === input.requestId);
    if (!r || r.clientId !== client.id) return fail('Výzva k platbě nepatří tomuto klientovi.');
    if (r.status !== 'pending') return fail('Výzva už není otevřená.');
    if (r.purpose !== 'credit_topup' && bp.amount < r.amount - 0.5) return fail(`Částka ${formatMoney(bp.amount)} nestačí na výzvu (${formatMoney(r.amount)}). Připište ji na kredit.`);
    payRequestFromBank(d, ctx, bp, r, by);
  } else {
    if (!moduleOn(d, 'credit')) return fail('Kredit je vypnutý – vyberte výzvu, kterou platba hradí.');
    creditFromBank(d, ctx, bp, client.id, `${by}.`, false);
  }
  bp.resolvedAt = ctx.now;
  bp.resolvedBy = ctx.actor.name;
  return ok({ message: bp.note }, [bp.note]);
};

/** Platba nepatří klientovi (nájem, pojišťovna, vrácení od dodavatele…) – zmizí ze seznamu k přiřazení. */
export const ignoreBankPayment: Command<{ bankPaymentId: Id; reason?: string }> = (d, input, ctx) => {
  if (!canHandleMoney(ctx)) return fail(MONEY_STAFF_ONLY);
  const bp = d.bankPayments.find((b) => b.id === input.bankPaymentId);
  if (!bp) return fail('Platba neexistuje.');
  if (bp.status !== 'unassigned') return fail('Platba je už vyřízená.');
  bp.status = 'ignored';
  bp.note = bankText(input.reason) ?? 'Nepatří klientovi.';
  bp.resolvedAt = ctx.now;
  bp.resolvedBy = ctx.actor.name;
  return ok(undefined);
};

/* ------------------------------------------------------------------ */
/* Permanentky a kredit                                                */
/* ------------------------------------------------------------------ */

/** Vydá klientovi permanentku podle šablony (platbu řeší volající). */
function issuePackage(
  d: ClinicState,
  ctx: Ctx,
  clientId: Id,
  tpl: PackageTemplate,
  paidBy: MoneyMethod | 'credit',
  id: Id = newId('pk'),
  startDate?: LocalDate,
  onlinePurchase = false,
): Id {
  const start = startDate ?? dateOf(ctx.now);
  d.packages.push({
    id,
    clientId,
    templateId: tpl.id,
    name: tpl.name,
    serviceIds: [...tpl.serviceIds],
    entriesTotal: tpl.entries,
    priceCzk: tpl.priceCzk,
    excusesAllowed: tpl.excusesAllowed,
    purchasedAt: ctx.now,
    validUntil: addDays(start, tpl.validityDays),
    paidBy,
    cancelled: false,
    extendedDays: 0,
    ...(onlinePurchase ? { onlinePurchase: true } : {}),
  });
  return id;
}

export const sellPackage: Command<{ clientId: Id; templateId: Id; paidBy: MoneyMethod | 'credit'; startDate?: LocalDate }, Id> = (d, input, ctx) => {
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== input.clientId) return fail('Nemáte oprávnění.');
  if (ctx.actor.role === 'client' && input.paidBy !== 'online' && input.paidBy !== 'credit') return fail('Online lze platit kartou, kreditem nebo QR platbou.');
  if (!moduleOn(d, 'packages')) return fail(MODULE_OFF.packages);
  if (input.paidBy === 'credit' && !moduleOn(d, 'credit')) return fail(MODULE_OFF.credit);
  if (input.paidBy === 'online' && !cardPaymentsOn(d)) return fail('Platba kartou online teď není k dispozici.');
  const tpl = getPackageTemplate(d, input.templateId);
  if (!tpl || !tpl.active) return fail('Permanentka není v nabídce.');
  const client = getClient(d, input.clientId);
  if (!client) return fail('Klient neexistuje.');
  if (client.anonymizedAt) return fail(ANONYMIZED);
  const id = newId('pk');
  if (input.paidBy === 'credit') {
    const balance = clientCredit(d, client.id);
    if (balance < tpl.priceCzk) return fail(`Na kreditu je ${formatMoney(balance)}, permanentka stojí ${formatMoney(tpl.priceCzk)}.`);
    addLedger(d, ctx, { clientId: client.id, amount: -tpl.priceCzk, kind: 'package_purchase', packageId: id, note: `Permanentka ${tpl.name}` });
  } else {
    addPayment(d, ctx, { clientId: client.id, amount: tpl.priceCzk, method: input.paidBy, purpose: 'package', packageId: id, note: `Permanentka ${tpl.name}` });
  }
  issuePackage(d, ctx, client.id, tpl, input.paidBy, id, input.startDate, ctx.actor.role === 'client');
  audit(d, ctx, 'Prodej permanentky', `${tpl.name} · ${client.firstName} ${client.lastName} · ${formatMoney(tpl.priceCzk)} ${MONEY_LABEL[input.paidBy]}`, { clientId: client.id });
  return ok(id);
};

/* ------------------------------------------------------------------ */
/* Odstoupení od smlouvy (permanentka koupená online)                  */
/* ------------------------------------------------------------------ */

/** Lhůta pro odstoupení od smlouvy uzavřené na dálku (§ 1829 OZ). */
export const WITHDRAWAL_DAYS = 14;
/** Peníze je nutné vrátit do 14 dnů od odstoupení (§ 1831 OZ). */
export const WITHDRAWAL_REFUND_DAYS = 14;

export interface WithdrawalInfo {
  allowed: boolean;
  /** Proč odstoupit nejde (pro vysvětlení v portálu). */
  reason?: string;
  /** Do kdy lze odstoupit. */
  until: LocalDateTime;
  /** Spotřebované vstupy (proběhlé, propadlé) – za ně klient platí poměrnou částku. */
  usedEntries: number;
  /** Rezervované budoucí termíny z permanentky – odstoupením se zruší. */
  reservedEntries: number;
  refundAmount: number;
}

export function withdrawalInfo(s: ClinicState, p: ClientPackage, now: LocalDateTime): WithdrawalInfo {
  const until = addDays(p.purchasedAt, WITHDRAWAL_DAYS);
  const u = packageUsage(s, p, dateOf(now));
  const usedEntries = u.used + u.forfeited;
  const unit = p.entriesTotal > 0 ? p.priceCzk / p.entriesTotal : 0;
  const refundAmount = Math.max(0, Math.round(p.priceCzk - usedEntries * unit));
  const base = { until, usedEntries, reservedEntries: u.reserved, refundAmount };
  const tpl = getPackageTemplate(s, p.templateId);
  if (!p.onlinePurchase) return { ...base, allowed: false, reason: 'Permanentka nebyla koupena online.' };
  if (p.withdrawal) return { ...base, allowed: false, reason: 'Od smlouvy jste už odstoupili.' };
  if (p.cancelled) return { ...base, allowed: false, reason: 'Permanentka je zrušená.' };
  if (tpl?.withdrawalAllowed === false) return { ...base, allowed: false, reason: 'U zdravotních služeb zákon odstoupení neumožňuje.' };
  if (now >= until) return { ...base, allowed: false, reason: 'Lhůta 14 dnů od nákupu uplynula.' };
  return { ...base, allowed: true };
}

/**
 * Odstoupení od smlouvy do 14 dnů od nákupu permanentky online. Budoucí termíny z permanentky se zruší
 * bez poplatku, permanentka skončí a klinika vrátí cenu snížených o spotřebované vstupy (§ 1834 OZ).
 * Klient dostane potvrzení e-mailem (§ 1830a OZ).
 */
export const withdrawFromPackage: Command<{ packageId: Id }, { refundAmount: number }> = (d, input, ctx) => {
  const p = d.packages.find((x) => x.id === input.packageId);
  if (!p) return fail('Permanentka neexistuje.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== p.clientId) return fail('Nemáte oprávnění.');
  const info = withdrawalInfo(d, p, ctx.now);
  if (!info.allowed) return fail(info.reason ?? 'Od smlouvy už nelze odstoupit.');
  let cancelledBookings = 0;
  for (const b of d.bookings) {
    if (b.payment.packageId !== p.id || b.status !== 'confirmed' || b.start <= ctx.now) continue;
    b.status = 'cancelled';
    b.cancel = { at: ctx.now, by: isStaff(ctx) ? 'staff' : 'client', phase: 'free', excuse: false, reason: 'Odstoupení od smlouvy', grace: false };
    cancelledBookings++;
    offerFreedSlot(d, ctx, { serviceId: b.serviceId, therapistId: b.therapistId, start: b.start, end: b.end, sessionId: b.sessionId, excludeClientId: b.clientId });
  }
  // otevřené náhrady z permanentky zanikají s ní (jejich vstupy jsou ve vrácené částce)
  for (const m of d.makeups) if (m.packageId === p.id && m.status === 'open') m.status = 'cancelled';
  const toCredit = p.paidBy === 'credit';
  const refundDue = toCredit ? dateOf(ctx.now) : addDays(dateOf(ctx.now), WITHDRAWAL_REFUND_DAYS);
  p.cancelled = true;
  p.withdrawal = { at: ctx.now, by: ctx.actor.name, usedEntries: info.usedEntries, refundAmount: info.refundAmount, refundDue };
  // placeno kreditem: vrací se stejným způsobem, na kredit, hned – bonus za dobití se nesmí proměnit v peníze
  if (toCredit) {
    if (info.refundAmount > 0) addLedger(d, ctx, { clientId: p.clientId, amount: info.refundAmount, kind: 'refund', packageId: p.id, note: `Odstoupení od smlouvy (${p.name}) – vráceno na kredit` });
    p.withdrawal.refundedAt = ctx.now;
  }
  const vars: TemplateVars = {
    permanentka: p.name,
    částka: formatMoney(info.refundAmount),
    vrátit_do: formatDayShort(refundDue),
    zrušené_termíny: cancelledBookings ? `Zrušili jsme ${countLabel(cancelledBookings, ['rezervovaný termín', 'rezervované termíny', 'rezervovaných termínů'])}.` : '',
  };
  queueTemplateMessage(d, { key: 'withdrawal_received', clientId: p.clientId, now: ctx.now, vars });
  audit(d, ctx, 'Odstoupení od smlouvy', `${p.name} · ${toCredit ? `${formatMoney(info.refundAmount)} vráceno na kredit` : `vrátit ${formatMoney(info.refundAmount)} do ${formatDayShort(refundDue)}`}`, { clientId: p.clientId });
  const notices = [toCredit ? `${formatMoney(info.refundAmount)} vráceno na kredit.` : `Vrátit ${formatMoney(info.refundAmount)} do ${formatDayShort(refundDue)}.`];
  if (cancelledBookings) notices.push(`Zrušeno ${countLabel(cancelledBookings, ['rezervovaný termín', 'rezervované termíny', 'rezervovaných termínů'])}.`);
  return ok({ refundAmount: info.refundAmount }, notices);
};

/** Recepce: peníze za odstoupení od smlouvy jsou vrácené (převodem nebo hotově). */
export const markWithdrawalRefunded: Command<{ packageId: Id; method: MoneyMethod }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Vrácení peněz zapisuje personál.');
  const p = d.packages.find((x) => x.id === input.packageId);
  if (!p?.withdrawal) return fail('U permanentky není odstoupení od smlouvy.');
  if (p.withdrawal.refundedAt) return fail('Vrácení je už zapsané.');
  p.withdrawal.refundedAt = ctx.now;
  if (p.withdrawal.refundAmount > 0) {
    addPayment(d, ctx, { clientId: p.clientId, amount: -p.withdrawal.refundAmount, method: input.method, purpose: 'package', packageId: p.id, note: `Vrácení platby – odstoupení od smlouvy (${p.name})` });
  }
  audit(d, ctx, 'Vrácení platby po odstoupení', `${p.name} · ${formatMoney(p.withdrawal.refundAmount)}`, { clientId: p.clientId });
  return ok(undefined);
};

export const extendPackage: Command<{ packageId: Id; days: number; reason: string }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Platnost prodlužuje personál.');
  const p = d.packages.find((x) => x.id === input.packageId);
  if (!p) return fail('Permanentka neexistuje.');
  if (!Number.isFinite(input.days) || input.days <= 0 || input.days > 365) return fail('Zadejte počet dní 1–365.');
  p.extendedDays += Math.round(input.days);
  audit(d, ctx, 'Prodloužení permanentky', `${p.name} +${input.days} dní · ${input.reason}`, { clientId: p.clientId });
  return ok(undefined);
};

export const cancelPackage: Command<{ packageId: Id; refundToCredit: boolean }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Permanentky ruší personál.');
  const p = d.packages.find((x) => x.id === input.packageId);
  if (!p || p.cancelled) return fail('Permanentka neexistuje nebo je už zrušená.');
  const u = packageUsage(d, p, dateOf(ctx.now));
  if (u.reserved - u.makeupsOpen > 0) return fail('Na permanentku jsou rezervované termíny – nejdřív je zrušte nebo přepište.');
  p.cancelled = true;
  // vstupy držené otevřenými náhradami se vrací spolu s volnými; náhrady zanikají
  for (const m of d.makeups) if (m.packageId === p.id && m.status === 'open') m.status = 'cancelled';
  const back = u.free + u.makeupsOpen;
  if (input.refundToCredit && back > 0) {
    addLedger(d, ctx, { clientId: p.clientId, amount: back * u.unitValue, kind: 'refund', packageId: p.id, note: `Vrácení ${back} nevyčerpaných vstupů` });
  }
  audit(d, ctx, 'Zrušení permanentky', p.name, { clientId: p.clientId });
  return ok(undefined);
};

export function creditBonusFor(s: ClinicState, amount: number): number {
  let pct = 0;
  for (const r of s.settings.creditBonus) if (amount >= r.minTopup && r.pct > pct) pct = r.pct;
  return Math.round((amount * pct) / 100);
}

/** Připíše dobití kreditu včetně bonusu; vrací bonus. */
function applyTopUp(d: ClinicState, ctx: Ctx, clientId: Id, amount: number, method: MoneyMethod, vs?: string): { bonus: number; payment: PaymentRecord } {
  const payment = addPayment(d, ctx, { clientId, amount, method, purpose: 'credit_topup', vs, note: 'Dobití kreditu' });
  addLedger(d, ctx, { clientId, amount, kind: 'topup', method, note: `Dobití ${MONEY_LABEL[method]}` });
  const bonus = creditBonusFor(d, amount);
  if (bonus > 0) addLedger(d, ctx, { clientId, amount: bonus, kind: 'bonus', note: 'Bonus za dobití' });
  return { bonus, payment };
}

export const topUpCredit: Command<{ clientId: Id; amount: number; method: MoneyMethod }, { bonus: number }> = (d, input, ctx) => {
  if (!moduleOn(d, 'credit')) return fail(MODULE_OFF.credit);
  if (ctx.actor.role === 'client' && (ctx.actor.clientId !== input.clientId || input.method !== 'online')) return fail('Kredit lze online dobít kartou nebo QR platbou.');
  if (input.method === 'online' && !cardPaymentsOn(d)) return fail('Platba kartou online teď není k dispozici.');
  const client = getClient(d, input.clientId);
  if (!client) return fail('Klient neexistuje.');
  if (client.anonymizedAt) return fail(ANONYMIZED);
  const amount = Math.round(input.amount);
  if (!Number.isFinite(amount) || amount < 100) return fail('Minimální dobití je 100 Kč.');
  if (amount > 100000) return fail('Maximální jednorázové dobití je 100 000 Kč.');
  const { bonus } = applyTopUp(d, ctx, client.id, amount, input.method);
  audit(d, ctx, 'Dobití kreditu', `${formatMoney(amount)}${bonus ? ` + bonus ${formatMoney(bonus)}` : ''}`, { clientId: client.id });
  return ok({ bonus }, bonus ? [`Připsán bonus ${formatMoney(bonus)}.`] : []);
};

export const adjustCredit: Command<{ clientId: Id; amount: number; note: string }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Kredit upravuje personál.');
  if (!moduleOn(d, 'credit')) return fail(MODULE_OFF.credit);
  if (!input.amount || !Number.isFinite(input.amount)) return fail('Zadejte částku.');
  if (!input.note.trim()) return fail('Uveďte důvod úpravy.');
  const balance = clientCredit(d, input.clientId);
  if (balance + input.amount < 0) return fail('Zůstatek kreditu nesmí být záporný.');
  addLedger(d, ctx, { clientId: input.clientId, amount: Math.round(input.amount), kind: 'adjustment', note: input.note.trim() });
  audit(d, ctx, 'Úprava kreditu', `${formatMoney(input.amount)} · ${input.note}`, { clientId: input.clientId });
  return ok(undefined);
};

/** Kolik ze zůstatku vrátit penězi: zůstatek snížený o připsané bonusy (obchodní podmínky – bonus je sleva, ne peníze). */
export function creditPayoutSuggestion(s: ClinicState, clientId: Id): { balance: number; bonuses: number; suggested: number } {
  const balance = clientCredit(s, clientId);
  let bonuses = 0;
  for (const e of s.ledger) if (e.clientId === clientId && e.kind === 'bonus') bonuses += e.amount;
  bonuses = Math.max(0, Math.round(bonuses));
  return { balance, bonuses, suggested: Math.max(0, balance - bonuses) };
}

/**
 * Recepce vrátí klientovi zůstatek penězi (na žádost, při zrušení účtu, nebo když je kredit vypnutý a klientovi
 * zůstaly peníze za zrušený termín). Sníží zůstatek a v tržbách zapíše vrácenou platbu.
 */
export const payOutCredit: Command<{ clientId: Id; amount: number; method: MoneyMethod; note?: string }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Peníze klientům vrací personál.');
  const client = getClient(d, input.clientId);
  if (!client) return fail('Klient neexistuje.');
  if (input.method === 'online') return fail('Vyberte, jak jste peníze vrátili.');
  const amount = Math.round(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return fail('Zadejte částku.');
  const balance = clientCredit(d, input.clientId);
  if (amount > balance) return fail(`Vrátit lze nejvýše zůstatek ${formatMoney(Math.max(0, balance))}.`);
  const why = input.note?.trim() || 'Vrácení zůstatku klientovi';
  addLedger(d, ctx, { clientId: client.id, amount: -amount, kind: 'payout', method: input.method, note: why });
  addPayment(d, ctx, { clientId: client.id, amount: -amount, method: input.method, purpose: 'credit_topup', note: `${why} (${MONEY_LABEL[input.method]})` });
  audit(d, ctx, 'Vrácení zůstatku', `${formatMoney(amount)} ${MONEY_LABEL[input.method]} · ${why}`, { clientId: client.id });
  return ok(undefined);
};

/* ------------------------------------------------------------------ */
/* Čekací listina                                                      */
/* ------------------------------------------------------------------ */

/** Kolik aktivních přihlášek na čekací listinu smí mít klient z portálu najednou. */
export const MAX_CLIENT_WAITLIST = 10;

export const joinWaitlist: Command<
  { clientId: Id; serviceId: Id; therapistId: Id | null; dateFrom: LocalDate; dateTo?: LocalDate; sessionId?: Id; note?: string },
  Id
> = (d, input, ctx) => {
  if (!d.settings.waitlist.enabled) return fail('Čekací listina je vypnutá.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== input.clientId) return fail('Nemáte oprávnění.');
  if (ctx.actor.role === 'client' && !onlineOpen(d)) return fail(onlineClosedMessage(d));
  const waitService = getService(d, input.serviceId);
  if (!waitService) return fail('Služba neexistuje.');
  if ((waitService.kind === 'group' || input.sessionId) && !moduleOn(d, 'groups')) return fail(MODULE_OFF.groups);
  const dateTo = input.dateTo ?? input.dateFrom;
  if (dateTo < input.dateFrom) return fail('Konec období je před začátkem.');
  if (dateTo < dateOf(ctx.now)) return fail('Období už proběhlo.');
  if (ctx.actor.role === 'client') {
    // z portálu jen v horizontu online rezervací a s rozumným počtem přihlášek (dřív bez omezení – i na roky dopředu)
    const horizon = d.settings.bookingRules.horizonDays;
    if (input.dateFrom > addDays(dateOf(ctx.now), horizon)) return fail(`Hlídat uvolnění lze nejvýše ${countLabel(horizon, ['den', 'dny', 'dní'])} dopředu.`);
    const active = d.waitlist.filter((w) => w.clientId === input.clientId && (w.status === 'waiting' || w.status === 'offered')).length;
    if (active >= MAX_CLIENT_WAITLIST)
      return fail(`Na čekací listině můžete mít najednou nejvýše ${MAX_CLIENT_WAITLIST} přihlášek. Některou nejdřív zrušte.`);
  }
  const dup = d.waitlist.find(
    (w) =>
      w.clientId === input.clientId &&
      (w.status === 'waiting' || w.status === 'offered') &&
      (input.sessionId ? w.sessionId === input.sessionId : w.serviceId === input.serviceId && w.dateFrom === input.dateFrom && w.dateTo === dateTo),
  );
  if (dup) return fail('Na tento termín už čekáte.');
  const entry: WaitlistEntry = {
    id: newId('w'),
    clientId: input.clientId,
    serviceId: input.serviceId,
    therapistId: input.therapistId,
    dateFrom: input.dateFrom,
    dateTo,
    sessionId: input.sessionId,
    createdAt: ctx.now,
    status: 'waiting',
    offeredStarts: [],
    note: input.note?.trim() ?? '',
  };
  d.waitlist.push(entry);
  audit(d, ctx, 'Čekací listina', `Přihlášení · ${getService(d, input.serviceId)?.name ?? ''} · ${formatDayShort(input.dateFrom)}`, { clientId: input.clientId });
  return ok(entry.id);
};

export const leaveWaitlist: Command<{ entryId: Id }> = (d, input, ctx) => {
  const w = d.waitlist.find((x) => x.id === input.entryId);
  if (!w) return fail('Záznam neexistuje.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== w.clientId) return fail('Nemáte oprávnění.');
  w.status = 'cancelled';
  w.offer = undefined;
  return ok(undefined);
};

export const acceptWaitlistOffer: Command<{ entryId: Id; payment: CreateBookingInput['payment'] }, Id> = (d, input, ctx) => {
  const w = d.waitlist.find((x) => x.id === input.entryId);
  if (!w || w.status !== 'offered' || !w.offer) return fail('Nabídka už neplatí.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== w.clientId) return fail('Nemáte oprávnění.');
  if (w.offer.expiresAt <= ctx.now) return fail('Nabídka vypršela.');
  const offer = w.offer;
  const created = createBooking(
    d,
    { clientId: w.clientId, serviceId: w.serviceId, therapistId: offer.therapistId, start: offer.start, sessionId: offer.sessionId, payment: input.payment, fromWaitlist: true, channel: 'online' },
    ctx,
  );
  if (!created.ok) return fail(created.error.includes('jinou rezervaci') || created.error.includes('obsazená') ? 'Termín mezitím potvrdil jiný klient.' : created.error);
  w.status = 'booked';
  w.bookingId = created.value;
  w.offer = undefined;
  // ostatním stejná nabídka propadá
  for (const other of d.waitlist) {
    if (other.id !== w.id && other.status === 'offered' && other.offer?.start === offer.start && other.offer.therapistId === offer.therapistId) {
      other.status = 'waiting';
      other.offer = undefined;
    }
  }
  return ok(created.value, created.notices);
};

export const declineWaitlistOffer: Command<{ entryId: Id }> = (d, input, ctx) => {
  const w = d.waitlist.find((x) => x.id === input.entryId);
  if (!w || w.status !== 'offered' || !w.offer) return fail('Nabídka už neplatí.');
  if (ctx.actor.role === 'client' && ctx.actor.clientId !== w.clientId) return fail('Nemáte oprávnění.');
  const offer = w.offer;
  w.status = 'waiting';
  w.offer = undefined;
  const svc = getService(d, w.serviceId);
  if (svc) offerFreedSlot(d, ctx, { serviceId: svc.id, therapistId: offer.therapistId, start: offer.start, end: addMinutes(offer.start, svc.durationMin), sessionId: offer.sessionId, excludeClientId: w.clientId });
  return ok(undefined);
};

/* ------------------------------------------------------------------ */
/* Katalog a nastavení                                                 */
/* ------------------------------------------------------------------ */

function requireStaff(ctx: Ctx): string | null {
  return isStaff(ctx) ? null : 'Nastavení může měnit jen personál.';
}

export const upsertService: Command<Service, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!input.name.trim()) return fail('Zadejte název služby.');
  if (input.durationMin <= 0 || input.durationMin % 15 !== 0) return fail('Délka služby musí být násobkem 15 minut.');
  if (input.durationMin > 480) return fail('Délka služby může být nejvýše 8 hodin.');
  if (input.priceCzk < 0) return fail('Cena nesmí být záporná.');
  if (input.bufferMin < 0 || input.bufferMin > 60) return fail('Rezerva po službě musí být 0–60 minut.');
  if (input.kind === 'group' && input.capacity < 2) return fail('Skupinová lekce musí mít kapacitu alespoň 2.');
  // novou skupinovou službu jen se zapnutými skupinovými lekcemi (stávající lze dál upravovat)
  if (input.kind === 'group' && !moduleOn(d, 'groups') && d.services.find((x) => x.id === input.id)?.kind !== 'group') return fail(MODULE_OFF.groups);
  if (!d.categories.some((c) => c.id === input.categoryId)) return fail('Vyberte kategorii.');
  const svc: Service = { ...input, name: input.name.trim(), capacity: input.kind === 'group' ? input.capacity : 1 };
  const i = d.services.findIndex((x) => x.id === input.id);
  if (i >= 0) d.services[i] = svc;
  else d.services.push({ ...svc, id: input.id || newId('s'), order: d.services.length });
  audit(d, ctx, i >= 0 ? 'Úprava služby' : 'Nová služba', svc.name);
  return ok(i >= 0 ? svc.id : d.services[d.services.length - 1].id);
};

export const upsertCategory: Command<Category, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!input.name.trim()) return fail('Zadejte název kategorie.');
  const i = d.categories.findIndex((x) => x.id === input.id);
  if (i >= 0) d.categories[i] = { ...input, name: input.name.trim() };
  else d.categories.push({ ...input, id: input.id || newId('cat'), name: input.name.trim(), order: d.categories.length });
  return ok(i >= 0 ? input.id : d.categories[d.categories.length - 1].id);
};

export const upsertTherapist: Command<Therapist, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!input.firstName.trim() || !input.lastName.trim()) return fail('Zadejte jméno a příjmení.');
  for (const ranges of Object.values(input.workingHours)) {
    for (const r of ranges) if (!(r.start < r.end)) return fail('Pracovní doba: začátek musí být před koncem.');
  }
  const i = d.therapists.findIndex((x) => x.id === input.id);
  if (i >= 0) d.therapists[i] = input;
  else d.therapists.push({ ...input, id: input.id || newId('t'), order: d.therapists.length });
  audit(d, ctx, i >= 0 ? `Úprava ${termsOf(d).staff.gen}` : `${termsOf(d).staff.adj('Nový')} ${termsOf(d).staff.nom}`, `${input.firstName} ${input.lastName}`);
  return ok(i >= 0 ? input.id : d.therapists[d.therapists.length - 1].id);
};

export const setServiceTherapists: Command<{ serviceId: Id; therapistIds: Id[] }> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  const svc = d.services.find((s) => s.id === input.serviceId);
  if (!svc) return fail('Služba neexistuje.');
  svc.therapistIds = [...new Set(input.therapistIds)];
  return ok(undefined);
};

export const upsertPackageTemplate: Command<PackageTemplate, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!moduleOn(d, 'packages')) return fail(MODULE_OFF.packages);
  if (!input.name.trim()) return fail('Zadejte název permanentky.');
  if (input.entries < 1 || input.entries > 100) return fail('Počet vstupů musí být 1–100.');
  if (input.validityDays < 7 || input.validityDays > 730) return fail('Platnost musí být 7–730 dní.');
  if (input.priceCzk <= 0) return fail('Zadejte cenu.');
  if (!input.serviceIds.length) return fail('Vyberte alespoň jednu službu, na kterou permanentka platí.');
  if (input.excusesAllowed < 0 || input.excusesAllowed > input.entries) return fail('Počet omluvenek musí být 0 až počet vstupů.');
  const i = d.packageTemplates.findIndex((x) => x.id === input.id);
  if (i >= 0) d.packageTemplates[i] = { ...input, name: input.name.trim() };
  else d.packageTemplates.push({ ...input, id: input.id || newId('pt'), name: input.name.trim(), order: d.packageTemplates.length });
  audit(d, ctx, i >= 0 ? 'Úprava permanentky' : 'Nová permanentka', input.name);
  return ok(i >= 0 ? input.id : d.packageTemplates[d.packageTemplates.length - 1].id);
};

export const upsertGroupTemplate: Command<GroupTemplate, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!moduleOn(d, 'groups')) return fail(MODULE_OFF.groups);
  const svc = getService(d, input.serviceId);
  if (!svc || svc.kind !== 'group') return fail('Vyberte skupinovou službu.');
  if (input.capacity < 1) return fail('Kapacita musí být alespoň 1.');
  const i = d.groupTemplates.findIndex((x) => x.id === input.id);
  if (i >= 0) d.groupTemplates[i] = input;
  else d.groupTemplates.push({ ...input, id: input.id || newId('g') });
  return ok(i >= 0 ? input.id : d.groupTemplates[d.groupTemplates.length - 1].id);
};

export const cancelSession: Command<{ sessionId: Id; reason: string }, number> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!moduleOn(d, 'groups')) return fail(MODULE_OFF.groups);
  const ses = getSession(d, input.sessionId);
  if (!ses) return fail('Lekce neexistuje.');
  if (d.cancelledSessions.includes(ses.id)) return fail('Lekce je už zrušená.');
  let count = 0;
  for (const b of d.bookings) {
    if (b.sessionId !== ses.id || b.status !== 'confirmed') continue;
    const r = cancelBooking(d, { bookingId: b.id, option: 'clinic', reason: input.reason }, ctx);
    if (r.ok) count++;
  }
  d.cancelledSessions.push(ses.id);
  audit(d, ctx, 'Zrušení lekce', `${ses.title} ${formatDayShort(ses.start)} ${formatTime(ses.start)} · ${count} přihlášených`);
  return ok(count);
};

export const addTimeOff: Command<Omit<TimeOff, 'id'>, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!(input.start < input.end)) return fail('Začátek musí být před koncem.');
  const id = newId('off');
  d.timeOff.push({ ...input, id });
  const affected = d.bookings.filter(
    (b) => b.status === 'confirmed' && (input.therapistId === null || b.therapistId === input.therapistId) && b.start < input.end && input.start < b.end,
  ).length;
  return ok(id, affected ? [`V tomto čase je ${affected} potvrzených rezervací – zkontrolujte je.`] : []);
};

export const removeTimeOff: Command<{ id: Id }> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  const i = d.timeOff.findIndex((x) => x.id === input.id);
  if (i < 0) return fail('Záznam neexistuje.');
  d.timeOff.splice(i, 1);
  return ok(undefined);
};

type SettingsPatch = Partial<
  Omit<Settings, 'bookingRules' | 'policy' | 'waitlist' | 'reminders' | 'payments' | 'features' | 'messaging' | 'terms' | 'modules' | 'branding' | 'legal' | 'policyHistory' | 'business'>
> & {
  payments?: Partial<Omit<PaymentSettings, 'iban' | 'demoAccount'>>;
  /** Fakturační údaje (jen majitel); adresy se doplňují po polích. */
  business?: Partial<Omit<BusinessProfile, 'registeredAddress' | 'placeAddress'>> & { registeredAddress?: Partial<PostalAddress>; placeAddress?: Partial<PostalAddress> };
  bookingRules?: Partial<Settings['bookingRules']>;
  policy?: Partial<Omit<Settings['policy'], 'excuses'>> & { excuses?: Partial<Settings['policy']['excuses']> };
  waitlist?: Partial<Settings['waitlist']>;
  reminders?: Partial<Settings['reminders']>;
  features?: Partial<Settings['features']>;
  messaging?: Partial<Settings['messaging']>;
  terms?: Partial<TermsSettings>;
  modules?: Partial<ModuleSettings>;
  branding?: Partial<BrandingSettings>;
  legal?: Partial<Pick<LegalSettings, 'terms' | 'privacy'>>;
};

const ACCENT_RE = /^#[0-9a-f]{6}$/i;
const LOGO_RE = /^data:image\/(png|svg\+xml|webp|jpeg);base64,[A-Za-z0-9+/=]+$/;
/** Logo v nastavení (data URL) – do cca 200 kB obrázku. */
export const MAX_LOGO_LENGTH = 280_000;
export const MAX_LEGAL_LENGTH = 120_000;

function validNoun(n: unknown): n is NounForms {
  const forms = (x: unknown): boolean => Array.isArray(x) && x.length === 6 && x.every((f) => typeof f === 'string' && f.trim().length > 0 && f.length <= 40);
  const v = n as NounForms | undefined;
  return !!v && forms(v.sg) && forms(v.pl) && ['m', 'i', 'f', 'n'].includes(v.gender);
}

export const updateSettings: Command<SettingsPatch> = (d, patch, ctx) => {
  const denied = requireStaff(ctx);
  if (denied && Object.keys(patch).some((k) => k !== 'simulatedNow')) return fail(denied);
  const s = d.settings;
  const { bookingRules, policy, waitlist, reminders, payments, features, messaging, terms, modules, branding, legal, business, ...rest } = patch;
  // fakturační údaje a spuštění online rezervací jsou na majiteli (server pouští updateSettings jen majiteli, engine to hlídá i v testovací verzi)
  if (business !== undefined && ctx.actor.role !== 'owner') return fail('Fakturační údaje může měnit jen majitel.');
  const wasOpen = onlineOpen(d);
  const open = bookingRules?.onlineOpen;
  if (open !== undefined && typeof open !== 'boolean') return fail('Neplatné nastavení online rezervací.');
  if (open !== undefined && open !== wasOpen && ctx.actor.role !== 'owner') return fail('Spustit nebo pozastavit online rezervace může jen majitel.');
  Object.assign(s, rest);
  if (features) s.features = { ...s.features, ...features };
  if (messaging) s.messaging = { ...s.messaging, ...messaging };
  if (modules) {
    const next = { ...s.modules, ...modules };
    if (Object.values(next).some((v) => typeof v !== 'boolean')) return fail('Neplatné nastavení modulů.');
    s.modules = next;
  }
  if (terms) {
    const next = { ...s.terms, ...terms };
    if (!validNoun(next.business) || !validNoun(next.staff)) return fail('Názvosloví musí mít vyplněné všechny tvary (nejvýše 40 znaků).');
    s.terms = { business: { ...next.business, sg: [...next.business.sg], pl: [...next.business.pl] }, staff: { ...next.staff, sg: [...next.staff.sg], pl: [...next.staff.pl] } };
  }
  if (branding) {
    const next = { ...s.branding, ...branding };
    if (next.accent !== null && !ACCENT_RE.test(next.accent)) return fail('Barva musí být ve tvaru #RRGGBB.');
    if (next.logo !== null && (next.logo.length > MAX_LOGO_LENGTH || !LOGO_RE.test(next.logo))) return fail('Logo musí být obrázek PNG, SVG, WebP nebo JPEG do 200 kB.');
    s.branding = next;
  }
  if (legal) {
    const next = { ...s.legal, ...legal };
    if (next.terms.length > MAX_LEGAL_LENGTH || next.privacy.length > MAX_LEGAL_LENGTH) return fail('Text je příliš dlouhý.');
    s.legal = { terms: next.terms, privacy: next.privacy, updatedAt: ctx.now };
  }
  if (business) {
    const current = s.business ?? emptyBusinessProfile();
    const next = {
      ...current,
      ...business,
      registeredAddress: { ...current.registeredAddress, ...business.registeredAddress },
      placeAddress: { ...current.placeAddress, ...business.placeAddress },
    };
    if (!isBusinessShape(next)) return fail('Neplatné fakturační údaje.');
    const problem = Object.values(businessErrors(next))[0];
    if (problem) return fail(problem);
    s.business = normalizeBusiness(next);
    // jméno příjemce QR platby se předvyplní obchodní firmou, pokud je prázdné
    if (s.business.legalName && !s.payments.recipientName.trim()) s.payments = { ...s.payments, recipientName: s.business.legalName.slice(0, 35) };
  }
  if (payments) {
    const next: PaymentSettings = { ...s.payments, ...payments };
    if (payments.accountNumber !== undefined) {
      const account = payments.accountNumber.trim();
      if (account) {
        const parsed = parseAccount(account);
        if (!parsed.ok) return fail(parsed.error);
        next.iban = parsed.iban;
      } else next.iban = '';
      next.accountNumber = account;
      next.demoAccount = false;
    }
    if (payments.recipientName !== undefined) next.recipientName = payments.recipientName.trim().slice(0, 35);
    if (!Number.isFinite(next.qrDueHours) || next.qrDueHours < 1 || next.qrDueHours > 720) return fail('Splatnost QR platby musí být 1–720 hodin.');
    next.qrDueHours = Math.round(next.qrDueHours);
    s.payments = next;
  }
  if (bookingRules) {
    const other: Partial<Settings['bookingRules']> = { ...bookingRules };
    delete other.onlineOpen;
    Object.assign(s.bookingRules, other);
    if (open !== undefined) s.bookingRules.onlineOpen = open;
  }
  if (waitlist) Object.assign(s.waitlist, waitlist);
  if (reminders) Object.assign(s.reminders, reminders);
  if (policy) {
    const before = JSON.parse(JSON.stringify(s.policy)) as CancellationPolicy;
    const { excuses, ...p } = policy;
    Object.assign(s.policy, p);
    if (excuses) Object.assign(s.policy.excuses, excuses);
    // dosavadní znění zůstává platné pro rezervace vzniklé do této chvíle
    if (JSON.stringify(before) !== JSON.stringify(s.policy)) s.policyHistory = [...(s.policyHistory ?? []), { until: ctx.now, policy: before }];
  }
  // validace
  const pol = s.policy;
  if (pol.freeCancelHours < 0 || pol.freeCancelHours > 168) return fail('Bezplatná lhůta musí být 0–168 hodin.');
  for (const t of pol.lateTiers) {
    if (t.feePct < 0 || t.feePct > 100) return fail('Storno poplatek musí být 0–100 %.');
    if (t.hoursBefore < 0 || t.hoursBefore > pol.freeCancelHours) return fail('Stupeň poplatku musí ležet uvnitř bezplatné lhůty.');
  }
  pol.lateTiers.sort((a, b) => b.hoursBefore - a.hoursBefore);
  if (pol.noShowFeePct < 0 || pol.noShowFeePct > 100) return fail('Poplatek za nedostavení musí být 0–100 %.');
  if (pol.excuses.makeupDays < 1 || pol.excuses.makeupDays > 180) return fail('Lhůta pro náhradu musí být 1–180 dní.');
  if (s.bookingRules.minNoticeMin < 0) return fail('Minimální předstih nesmí být záporný.');
  if (s.bookingRules.horizonDays < 1 || s.bookingRules.horizonDays > 365) return fail('Horizont rezervací musí být 1–365 dní.');
  if (patch.simulatedNow !== undefined && patch.simulatedNow !== null && !isValidLocalDateTime(patch.simulatedNow)) return fail('Neplatný testovací čas.');
  // spuštění online rezervací: všechny povinné kroky kontrolního seznamu (launch.ts)
  const nowOpen = onlineOpen(d);
  if (!wasOpen && nowOpen) {
    const missing = launchMissing(d);
    if (missing.length) return fail(`Online rezervace zatím nelze spustit – chybí: ${missing.map((x) => x.label).join(', ')}.`);
  }
  if (wasOpen !== nowOpen) audit(d, ctx, nowOpen ? 'Spuštění online rezervací' : 'Pozastavení online rezervací', 'Rezervace klientů v portálu');
  if (Object.keys(patch).some((k) => k !== 'simulatedNow')) audit(d, ctx, 'Nastavení', Object.keys(patch).join(', '));
  return ok(undefined);
};

/** Textová pole šablony a jejich nejvyšší délka. */
const TEMPLATE_TEXT_FIELDS: Readonly<Record<string, number>> = { name: 120, description: 500, subject: 300, body: 20_000, smsBody: 2_000 };
const TEMPLATE_CHANNELS: readonly Channel[] = ['email', 'sms'];

/** Chyba ve změně šablony, nebo null. Ze sítě může přijít cokoli – špatný tvar by rozbil odesílání všech zpráv. */
function templatePatchProblem(patch: unknown): string | null {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'Neplatná změna šablony.';
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'enabled') {
      if (typeof v !== 'boolean') return 'Neplatná změna šablony.';
    } else if (k === 'channels') {
      if (!Array.isArray(v) || v.some((c) => !TEMPLATE_CHANNELS.includes(c as Channel)) || new Set(v).size !== v.length) return 'Neplatné kanály šablony.';
    } else if (Object.prototype.hasOwnProperty.call(TEMPLATE_TEXT_FIELDS, k)) {
      if (typeof v !== 'string' || v.length > TEMPLATE_TEXT_FIELDS[k]) return 'Text šablony je příliš dlouhý nebo nemá platný tvar.';
    } else return 'Neplatná změna šablony.';
  }
  return null;
}

export const updateTemplate: Command<{ key: TemplateKey; patch: Partial<Omit<MessageTemplate, 'key'>> }> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  const t = d.templates.find((x) => x.key === input.key);
  if (!t) return fail('Šablona neexistuje.');
  const problem = templatePatchProblem(input.patch);
  if (problem) return fail(problem);
  Object.assign(t, input.patch);
  return ok(undefined);
};

/* ------------------------------------------------------------------ */
/* Komunikace                                                          */
/* ------------------------------------------------------------------ */

export const saveCampaign: Command<Campaign, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!moduleOn(d, 'marketing')) return fail(MODULE_OFF.marketing);
  if (!input.name.trim()) return fail('Zadejte název kampaně.');
  const i = d.campaigns.findIndex((c) => c.id === input.id);
  const next: Campaign = { ...input, updatedAt: ctx.now };
  if (i >= 0) {
    if (d.campaigns[i].status === 'sent') return fail('Odeslanou kampaň už nelze upravit.');
    d.campaigns[i] = next;
    return ok(next.id);
  }
  const id = input.id || newId('cmp');
  d.campaigns.push({ ...next, id, createdAt: ctx.now });
  return ok(id);
};

export const deleteCampaign: Command<{ campaignId: Id }> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  const i = d.campaigns.findIndex((c) => c.id === input.campaignId);
  if (i < 0) return fail('Kampaň neexistuje.');
  if (d.campaigns[i].status === 'sent') return fail('Odeslanou kampaň nelze smazat.');
  d.campaigns.splice(i, 1);
  return ok(undefined);
};

export function deliverCampaign(d: ClinicState, ctx: Ctx, campaign: Campaign): number {
  const ids = evaluateSegment(d, campaign.segment, ctx.now);
  let sent = 0;
  for (const clientId of ids) {
    const c = getClient(d, clientId);
    if (!c || !c.email || !c.consents.marketingEmail) continue;
    d.messages.push({
      id: newId('m'),
      clientId,
      channel: 'email',
      kind: 'campaign',
      subject: campaign.subject.replace(/\[jméno\]/g, noAutoLink(c.firstName)),
      body: campaignPlainText(campaign, { jméno: noAutoLink(c.firstName), klinika: d.settings.clinicName }, termsOf(d)),
      at: ctx.now,
      status: outgoingStatus(d),
      campaignId: campaign.id,
    });
    sent++;
  }
  campaign.status = 'sent';
  campaign.sentAt = ctx.now;
  campaign.recipients = sent;
  return sent;
}

export const sendCampaign: Command<{ campaignId: Id }, number> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  if (!moduleOn(d, 'marketing')) return fail(MODULE_OFF.marketing);
  const c = d.campaigns.find((x) => x.id === input.campaignId);
  if (!c) return fail('Kampaň neexistuje.');
  if (c.status === 'sent') return fail('Kampaň už byla odeslána.');
  if (!c.subject.trim()) return fail('Doplňte předmět e-mailu.');
  if (!c.blocks.length) return fail('E-mail nemá žádný obsah.');
  const sent = deliverCampaign(d, ctx, c);
  if (!sent) return fail('Segment neobsahuje žádného klienta se souhlasem s obchodními sděleními.');
  audit(d, ctx, 'Odeslání kampaně', `${c.name} · ${sent} příjemců`);
  return ok(sent, [
    outgoingStatus(d) === 'queued'
      ? `Zařazeno k odeslání ${countLabel(sent, ['příjemci', 'příjemcům', 'příjemcům'])} – e-maily odcházejí postupně během několika minut.`
      : `Odesláno ${countLabel(sent, ['příjemci', 'příjemcům', 'příjemcům'])} (simulace odeslání).`,
  ]);
};

export const scheduleCampaign: Command<{ campaignId: Id; at: LocalDateTime | null }> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  // zrušit naplánování jde i s vypnutým marketingem (po zapnutí by se kampaň jinak hned odeslala)
  if (input.at && !moduleOn(d, 'marketing')) return fail(MODULE_OFF.marketing);
  const c = d.campaigns.find((x) => x.id === input.campaignId);
  if (!c) return fail('Kampaň neexistuje.');
  if (c.status === 'sent') return fail('Kampaň už byla odeslána.');
  if (input.at && input.at <= ctx.now) return fail('Čas odeslání musí být v budoucnu.');
  c.scheduledAt = input.at;
  c.status = input.at ? 'scheduled' : 'draft';
  return ok(undefined);
};

export const sendManualMessage: Command<{ clientId: Id; channel: Channel; subject: string; body: string }, Id> = (d, input, ctx) => {
  const denied = requireStaff(ctx);
  if (denied) return fail(denied);
  const c = getClient(d, input.clientId);
  if (!c) return fail('Klient neexistuje.');
  if (c.anonymizedAt) return fail(ANONYMIZED);
  if (!input.body.trim()) return fail('Zpráva je prázdná.');
  if (!channelEnabled(input.channel)) return fail(SMS_OFF_REASON);
  if (input.channel === 'email' && !c.email) return fail('Klient nemá e-mail.');
  if (input.channel === 'sms' && !c.phone) return fail('Klient nemá telefon.');
  const msg = addManualMessage(d, { clientId: c.id, channel: input.channel, subject: input.subject.trim(), body: input.body.trim(), now: ctx.now });
  audit(d, ctx, 'Zpráva klientovi', input.subject || input.channel, { clientId: c.id });
  return ok(msg.id, [outgoingStatus(d) === 'queued' ? 'Zpráva se odesílá.' : 'Zpráva odeslána (simulace).']);
};

/* ------------------------------------------------------------------ */
/* Doručení zpráv (ostrý provoz – volá jen server)                     */
/* ------------------------------------------------------------------ */

export interface DeliveryResult {
  messageId: Id;
  ok: boolean;
  error?: string;
  /** Chyba, u které nemá smysl zkoušet znovu (neplatné číslo, odmítnutá adresa…). */
  permanent?: boolean;
  /** Server zprávu záměrně neodeslal (např. SMS ze starších dat) – zpráva se označí jako neodeslaná s tímto důvodem. */
  skipReason?: string;
}

/** Po třech neúspěšných pokusech se zpráva označí jako neodeslaná. */
export const MAX_DELIVERY_ATTEMPTS = 3;

/** Zapíše výsledek odeslání zpráv, které server převzal z fronty. */
export const recordDeliveries: Command<{ results: DeliveryResult[] }, { sent: number; failed: number; skipped: number }> = (d, input, ctx) => {
  if (!isStaff(ctx)) return fail('Doručení zpráv zapisuje server.');
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const r of input.results) {
    // jen zpráva, která na výsledek čeká: při shodě ID (např. obnovená data) se výsledek nesmí zapsat k už
    // odeslané zprávě – čekající by pak zůstala ve frontě a odcházela by při každém běhu automatiky znovu
    const m = d.messages.find((x) => x.id === r.messageId && x.status === 'queued') ?? d.messages.find((x) => x.id === r.messageId && x.status === 'failed');
    if (!m) continue;
    if (r.skipReason) {
      m.status = 'skipped';
      m.skipReason = r.skipReason;
      m.error = undefined;
      skipped++;
      continue;
    }
    m.attempts = (m.attempts ?? 0) + 1;
    if (r.ok) {
      m.status = 'sent';
      m.sentAt = ctx.now;
      m.error = undefined;
      sent++;
    } else {
      m.error = r.error ?? 'Odeslání se nepodařilo.';
      m.status = r.permanent || m.attempts >= MAX_DELIVERY_ATTEMPTS ? 'failed' : 'queued';
      if (m.status === 'failed') failed++;
    }
  }
  return ok({ sent, failed, skipped });
};

/** Zprávy čekající na odeslání (nejstarší první). */
export function queuedMessages(s: ClinicState, limit = 50): ClinicState['messages'] {
  return s.messages.filter((m) => m.status === 'queued').slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* Testovací hodiny                                                    */
/* ------------------------------------------------------------------ */

export const setSimulatedNow: Command<{ value: LocalDateTime | null }> = (d, input) => {
  if (input.value !== null && !isValidLocalDateTime(input.value)) return fail('Neplatný čas.');
  d.settings.simulatedNow = input.value;
  return ok(undefined);
};

/** Doplňkové dotazy pro UI */
export function bookingTitle(s: ClinicState, b: Booking): string {
  const svc = getService(s, b.serviceId);
  const client = getClient(s, b.clientId);
  return `${client ? client.firstName + ' ' + client.lastName : ''} · ${svc?.name ?? ''}`;
}

export function minutesToStart(b: Booking, now: LocalDateTime): number {
  return diffMinutes(b.start, now);
}

export { getBooking, getMakeup };
