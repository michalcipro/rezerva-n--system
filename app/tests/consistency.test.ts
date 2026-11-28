import { produce } from 'immer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Booking, ClinicState, Command, Ctx, Id, LocalDate, LocalDateTime } from '../src/domain/types';
import { availableSlots, checkBookingSlot, daySchedule, type TherapistDay } from '../src/engine/availability';
import { createBooking, createClient, markNoShow, sellPackage, topUpCredit, updateSettings } from '../src/engine/commands';
import { createBaseState } from '../src/engine/defaults';
import { runProcesses } from '../src/engine/processes';
import { formatMoney } from '../src/engine/format';
import { groupSessionsOverview, groupTotals, type GroupSessionOverview } from '../src/engine/groups';
import { sequentialIds, withIdGenerator } from '../src/engine/ids';
import { pendingPaymentRequests, pendingRequestFor } from '../src/engine/qr';
import { generateDemoState } from '../src/engine/seed';
import {
  activePackages,
  bookingsOfClient,
  bookingsOnDate,
  clientCredit,
  clientSummary,
  eligiblePackages,
  getPackage,
  getService,
  isOccupying,
  openMakeups,
  packagesOfClient,
  packageUsage,
  sessionFreeSpots,
  sessionParticipants,
  sessionsOnDate,
  upcomingBookingsOfClient,
} from '../src/engine/selectors';
import { computeStats, daySummary } from '../src/engine/stats';
import { addDays, addMinutes, combine, dateOf, eachDay, startOfMonth, startOfWeek } from '../src/engine/time';
import { packageEntryIndex, visitsOverview, type VisitFilters } from '../src/engine/visits';
import { bookableServices, clientExcuses as portalExcuses, clientOffers, clientPendingRequests, isOverdue, paymentOptions, upcomingCount } from '../src/portal/logic';
import { activeOfferGroups, packageEntry, scheduleSummary, waitingForSession } from '../src/screens/calendar/model';
import {
  buildClientRows,
  clientExcuses as cardExcuses,
  debtItems,
  ledgerWithBalance,
  matchesFilter,
  packageEntryNumber,
  type ClientRow,
} from '../src/screens/clients/model';
import { sessionOverview } from '../src/screens/groups/model';
import { creditBalances, soldPackageRows } from '../src/screens/settings/helpers';
import { capacityModel, dailySeries, hourlyOccupancy, trendSeries } from '../src/screens/stats/model';
import { activeOffers, blockedClients, dayLists, dueFees, makeupsDue, noShowConsequence, packagesExpiring, paymentsOn } from '../src/screens/stats/today';
import { rowStats } from '../src/screens/visits/model';

/**
 * Stejný údaj musí mít stejnou hodnotu na každé obrazovce, kde se ukazuje.
 *
 * Nad realistickými ukázkovými daty (150 klientů, 6 týdnů historie, 3 týdny dopředu) se pro každý údaj
 * zavolají přesně ty funkce, které používají jednotlivé obrazovky (u každého porovnání je v komentáři,
 * odkud funkce pochází), a výsledky se porovnají. Kde se dvě čísla liší záměrně (jiné období, jiný
 * rozsah), je to popsané v komentáři a místo rovnosti se testuje vztah, který platit musí.
 *
 * Nesrovnalosti se sbírají do seznamu (`problems`), aby selhání ukázalo všechny případy najednou.
 */

const NOW: LocalDateTime = '2026-12-02T10:24';
const TODAY: LocalDate = dateOf(NOW);
const TOMORROW: LocalDate = addDays(TODAY, 1);
const WEEKS_BACK = 6;
const DAYS_AHEAD = 21;
/** První den simulace (jako v generateDemoState). */
const SIM_START: LocalDate = addDays(startOfWeek(TODAY), -7 * WEEKS_BACK);
/** Den po posledním dni simulace. */
const SIM_END: LocalDate = addDays(TODAY, DAYS_AHEAD + 1);

let s: ClinicState;
let rows: ClientRow[];
let restoreIds: () => void = () => undefined;

beforeAll(() => {
  // deterministická ID – stejná data i hlášení při každém běhu
  restoreIds = withIdGenerator(sequentialIds('k'));
  s = generateDemoState(NOW, { clients: 150, weeksBack: WEEKS_BACK, daysAhead: DAYS_AHEAD });
  // seznam klientů (ClientsScreen → buildClientRows)
  rows = buildClientRows(s, NOW);
});

afterAll(() => restoreIds());

const reception = (now: LocalDateTime): Ctx => ({ now, actor: { role: 'reception', name: 'Recepce' } });
const owner = (now: LocalDateTime): Ctx => ({ now, actor: { role: 'owner', name: 'Majitelka', therapistId: 't_mala' } });

/** Provede příkaz nad kopií stavu (jako aplikace: při chybě zůstane původní stav). */
function run<I, R>(st: ClinicState, cmd: Command<I, R>, input: I, ctx: Ctx): { state: ClinicState; value: R; notices: string[] } {
  let result: ReturnType<Command<I, R>> | undefined;
  const next = produce(st, (d) => {
    result = cmd(d as ClinicState, input, ctx);
  });
  if (!result?.ok) throw new Error(result ? result.error : 'příkaz neproběhl');
  return { state: next, value: result.value, notices: result.notices };
}

/* ------------------------------------------------------------------ */
/* Pomocné funkce                                                      */
/* ------------------------------------------------------------------ */

const sum = (xs: readonly number[]): number => xs.reduce((a, x) => a + x, 0);
const sorted = <T>(xs: readonly T[]): T[] => [...xs].sort();

/** Zapíše nesrovnalost, když se hodnoty (porovnané jako JSON) liší. */
function same(problems: string[], label: string, values: Record<string, unknown>): void {
  const list = Object.entries(values).map(([k, v]) => [k, JSON.stringify(v)] as const);
  if (list.some(([, v]) => v !== list[0][1])) problems.push(`${label}: ${list.map(([k, v]) => `${k}=${v}`).join(' | ')}`);
}

/** Jméno klienta do hlášení. */
const who = (r: ClientRow): string => `${r.name} (${r.client.id})`;

/**
 * Peníze, které klient za termín skutečně dal: přijaté platby k termínu (úhrada i poplatek, PaymentRecord)
 * minus pohyby kreditu k termínu (stržení z kreditu je záporné, vrácení na kredit kladné).
 */
function netPaidIndex(st: ClinicState): (b: Booking) => number {
  const paid = new Map<Id, number>();
  const ledger = new Map<Id, number>();
  for (const p of st.payments) if (p.bookingId) paid.set(p.bookingId, (paid.get(p.bookingId) ?? 0) + p.amount);
  for (const e of st.ledger) if (e.bookingId) ledger.set(e.bookingId, (ledger.get(e.bookingId) ?? 0) + e.amount);
  return (b) => Math.round((paid.get(b.id) ?? 0) - (ledger.get(b.id) ?? 0));
}

/**
 * Kopie výpočtu dlaždic „Rezervace dnes“, „Skupinové lekce“, „Nedostavení“ a „Obsazenost“ z DashboardScreen
 * (useMemo `day`, který je přímo v komponentě) – rozsah recepce, tedy bez filtru terapeuta.
 */
function dashboardDay(st: ClinicState, today: LocalDate, now: LocalDateTime) {
  const summary = daySummary(st, today, now);
  const list = bookingsOnDate(st, today);
  const individual = list.filter((b) => !b.sessionId);
  const group = list.filter((b) => b.sessionId && isOccupying(b.status));
  return {
    bookings: individual.filter((b) => isOccupying(b.status)).length,
    completed: individual.filter((b) => b.status === 'completed').length,
    groupSessions: new Set(group.map((b) => b.sessionId)).size,
    groupParticipants: group.length,
    excused: list.filter((b) => b.status === 'excused').length,
    noShows: list.filter((b) => b.status === 'no_show').length,
    occupancy: summary.occupancy,
  };
}

/** Souhrnný řádek kalendáře v denním pohledu na všechny terapeuty (CalendarScreen: daySummary + volná okna sloupců). */
function calendarAllSummary(st: ClinicState, date: LocalDate, now: LocalDateTime, schedule: TherapistDay[]) {
  return { ...daySummary(st, date, now), freeWindows: schedule.reduce((n, d) => n + d.freeWindows.length, 0) };
}

const allVisits = (from: LocalDate, to: LocalDate): VisitFilters => ({ from, to, therapistId: null, serviceId: null, kinds: null, status: 'all', unpaidOnly: false });

/* ------------------------------------------------------------------ */
/* Kredit                                                              */
/* ------------------------------------------------------------------ */

describe('kredit klienta', () => {
  it('karta klienta = pohyby kreditu = seznam klientů = Permanentky a kredity = portál', () => {
    const problems: string[] = [];
    const balances = creditBalances(s); // PackagesScreen (záložka Kredity, KPI „Kredity klientů“)
    for (const r of rows) {
      const id = r.client.id;
      same(problems, `kredit ${who(r)}`, {
        karta: clientSummary(s, id, NOW).credit, // ClientDetailScreen → CreditCard
        pohyby: ledgerWithBalance(s, id)[0]?.balance ?? 0, // karta → Permanentky a kredit (zůstatek po posledním pohybu)
        seznam: r.credit, // ClientsScreen
        prehled: balances.get(id) ?? 0, // PackagesScreen
        portal: clientCredit(s, id), // portál: HomeScreen (dlaždice Kredit), AccountScreen
      });
    }
    // KPI „Kredity klientů … u N klientů“ = závazek v Statistikách = filtr „S kreditem“ v seznamu klientů
    const positive = [...balances.values()].filter((v) => v > 0);
    const stats = computeStats(s, { from: startOfMonth(TODAY), to: TOMORROW }, NOW);
    same(problems, 'kredity celkem', { prehledKpi: sum(positive), statistikyZavazek: stats.packages.creditLiability });
    same(problems, 'klientů s kreditem', { prehledKpi: positive.length, seznamFiltr: rows.filter((r) => matchesFilter(r, 'credit')).length });
    expect(problems).toEqual([]);
  });

  it('platba z kreditu: portál i recepce nabízejí kredit podle stejného zůstatku jako karta klienta', () => {
    const problems: string[] = [];
    const service = getService(s, 's_fyzio45')!;
    const start = combine(TOMORROW, '09:00');
    let checked = 0;
    for (const r of rows) {
      const credit = r.credit;
      const opt = paymentOptions(s, { clientId: r.client.id, serviceId: service.id, start, now: NOW }).find((o) => o.payment.method === 'credit');
      // portál (BookingWizard → paymentOptions): volba je jen při kladném zůstatku, nedostatečný zůstatek ji vypne
      same(problems, `volba kreditu v portálu ${who(r)}`, { nabidnuta: !!opt, ocekavano: credit > 0 });
      if (opt) {
        checked++;
        same(problems, `dostatek kreditu v portálu ${who(r)}`, { zakazana: opt.disabled, ocekavano: credit < service.priceCzk });
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Permanentky                                                         */
/* ------------------------------------------------------------------ */

describe('permanentky klienta', () => {
  it('aktivní permanentky a zbývající vstupy: karta = seznam = portál = Permanentky a kredity', () => {
    const problems: string[] = [];
    const sold = soldPackageRows(s, TODAY); // PackagesScreen → záložka Prodané, KPI
    for (const r of rows) {
      const id = r.client.id;
      // karta klienta (ClientDetailScreen → PackagesCard) i portál (HomeScreen → PackageTile) volají activePackages + packageUsage
      const card = activePackages(s, id, TODAY).map((p) => {
        const u = packageUsage(s, p, TODAY);
        return { id: p.id, free: u.free, reserved: u.reserved, total: u.total, until: u.validUntil };
      });
      const byId = (xs: { id: Id }[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
      const list = r.packages.map(({ pkg, usage: u }) => ({ id: pkg.id, free: u.free, reserved: u.reserved, total: u.total, until: u.validUntil }));
      // portál → Účet → Permanentky (vlastní filtr nad packagesOfClient)
      const account = packagesOfClient(s, id)
        .map((p) => ({ p, u: packageUsage(s, p, TODAY) }))
        .filter(({ u }) => !u.expired && u.free + u.reserved > 0)
        .map(({ p, u }) => ({ id: p.id, free: u.free, reserved: u.reserved, total: u.total, until: u.validUntil }));
      const overview = sold
        .filter((x) => x.pkg.clientId === id && (x.status === 'active' || x.status === 'expiring'))
        .map((x) => ({ id: x.pkg.id, free: x.usage.free, reserved: x.usage.reserved, total: x.usage.total, until: x.usage.validUntil }));
      same(problems, `aktivní permanentky ${who(r)}`, { karta: byId(card), seznam: byId(list), portalUcet: byId(account), prehled: byId(overview) });
      // „zbývá N vstupů“ na kartě = nevyčerpané vstupy v přehledu; portál (Účet) sčítá volné vstupy
      same(problems, `zbývající vstupy ${who(r)}`, {
        karta: sum(card.map((p) => p.free + p.reserved)),
        prehled: sum(sold.filter((x) => x.pkg.clientId === id).map((x) => x.openEntries)),
      });
      same(problems, `volné vstupy ${who(r)}`, { portalUcet: sum(account.map((p) => p.free)), karta: sum(card.map((p) => p.free)) });
    }
    // KPI Permanentky a kredity = závazky ve Statistikách = hlavička seznamu klientů
    const active = sold.filter((x) => x.status === 'active' || x.status === 'expiring');
    const stats = computeStats(s, { from: startOfMonth(TODAY), to: TOMORROW }, NOW);
    same(problems, 'nevyčerpané vstupy celkem', { prehled: sum(active.map((x) => x.openEntries)), statistiky: stats.packages.liabilityEntries });
    same(problems, 'hodnota nevyčerpaných vstupů', { prehled: sum(active.map((x) => x.openValue)), statistiky: stats.packages.liabilityValue });
    same(problems, 'klientů s aktivní permanentkou', {
      seznamHlavicka: rows.filter((r) => r.packages.length > 0).length,
      prehled: new Set(active.map((x) => x.pkg.clientId)).size,
    });
    expect(problems).toEqual([]);
  });

  it('končící permanentky: Přehled (14 dní) ⊆ Permanentky a kredity (30 dní) = Statistiky', () => {
    const problems: string[] = [];
    const sold = soldPackageRows(s, TODAY);
    const expiring = sold.filter((x) => x.status === 'expiring');
    const stats = computeStats(s, { from: startOfMonth(TODAY), to: TOMORROW }, NOW);
    same(problems, 'končí do 30 dní', { prehled: expiring.length, statistiky: stats.packages.expiringSoon });
    same(problems, 'vstupy končící do 30 dní', { prehled: sum(expiring.map((x) => x.usage.free)), statistiky: stats.packages.expiringEntries });
    // Přehled (DashboardScreen → packagesExpiring) ukazuje stejné permanentky, jen s kratší lhůtou 14 dní
    const dash = packagesExpiring(s, TODAY, 14).map((x) => x.pkg.id);
    same(problems, 'končí do 14 dní', { prehled: sorted(dash), permanentky: sorted(expiring.filter((x) => x.daysLeft <= 14).map((x) => x.pkg.id)) });
    expect(problems).toEqual([]);
  });

  it('volba platby permanentkou nabízí právě aktivní permanentky s volným vstupem (portál i recepce)', () => {
    const problems: string[] = [];
    let offered = 0;
    for (const r of rows) {
      const id = r.client.id;
      const active = activePackages(s, id, TODAY);
      const services = [...new Set(active.flatMap((p) => p.serviceIds))].filter((sid) => getService(s, sid)?.active);
      for (const serviceId of services) {
        const start = combine(TOMORROW, '09:00');
        const expected = active
          .filter((p) => {
            const u = packageUsage(s, p, TODAY);
            return p.serviceIds.includes(serviceId) && u.free > 0 && u.validUntil >= TOMORROW;
          })
          .map((p) => p.id);
        // portál: BookingWizard → paymentOptions; recepce: NewBookingDialog → eligiblePackages
        const portal = paymentOptions(s, { clientId: id, serviceId, start, now: NOW }).filter((o) => o.payment.method === 'package');
        const staff = eligiblePackages(s, id, serviceId, TOMORROW, TODAY).map((p) => p.id);
        same(problems, `permanentky k platbě ${who(r)} ${serviceId}`, { karta: sorted(expected), portal: sorted(portal.map((o) => o.payment.packageId)), recepce: sorted(staff) });
        for (const o of portal) {
          offered++;
          const p = active.find((x) => x.id === o.payment.packageId);
          const u = p ? packageUsage(s, p, TODAY) : undefined;
          // text volby „Zbývá N z M vstupů“ = volné vstupy na kartě klienta
          if (!u || !o.description.startsWith(`Zbývá ${u.free} `)) problems.push(`text volby ${o.title} ${who(r)}: „${o.description}“, karta: volných ${u?.free}`);
        }
      }
    }
    expect(offered).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('pořadí vstupu z permanentky („vstup N/M“): kalendář = karta klienta = Vstupy a platby', () => {
    const problems: string[] = [];
    const visitsIndex = packageEntryIndex(s); // Vstupy a platby (visitPaymentInfo → „vstup N z M“)
    let checked = 0;
    for (const b of s.bookings) {
      if (!b.payment.packageId) continue;
      const cal = packageEntry(s, b, TODAY); // kalendář: blok a detail termínu (paymentHint „permanentka N/M“)
      const card = packageEntryNumber(s, b); // karta klienta: tabulka rezervací („vstup N/M“)
      const visits = visitsIndex.get(b.id) ?? null;
      if (!cal?.index && !card && !visits) continue;
      checked++;
      same(problems, `vstup ${b.id} (${b.status}, ${b.start}, permanentka ${b.payment.packageId})`, {
        kalendar: cal?.index || null,
        karta: card?.n ?? null,
        vstupy: visits,
      });
    }
    expect(checked).toBeGreaterThan(100);
    expect(problems).toEqual([]);
  });

  it('pořadí vstupu po propadlé náhradě: potvrzení rezervace = kalendář = karta klienta = Vstupy a platby', () => {
    // Propadlá náhrada z permanentky se počítá jako propadlý vstup (packageUsage). Klient s takovou permanentkou
    // si zarezervuje další vstup (běžná akce recepce) – číslo vstupu musí být všude stejné.
    const problems: string[] = [];
    const expiredWithPackage = s.makeups.filter((m) => m.status === 'expired' && m.packageId);
    let checked = 0;
    for (const m of expiredWithPackage) {
      const pkg = getPackage(s, m.packageId!);
      if (!pkg || packageUsage(s, pkg, TODAY).free <= 0) continue;
      const serviceId = pkg.serviceIds[0];
      const date = addDays(TODAY, 2);
      const slot = availableSlots(s, { serviceId, therapistId: 'any', date, now: NOW, mode: 'staff', clientId: pkg.clientId })[0];
      if (!slot) continue;
      const booked = run(s, createBooking, { clientId: pkg.clientId, serviceId, therapistId: slot.therapistId, start: slot.start, payment: { method: 'package', packageId: pkg.id } }, reception(NOW));
      const st = booked.state;
      const b = st.bookings.find((x) => x.id === booked.value)!;
      checked++;
      same(problems, `nový vstup ${b.id} permanentky ${pkg.name} (${pkg.id})`, {
        potvrzeni: Number(/Vstup (\d+)\//.exec(booked.notices.join(' '))?.[1] ?? NaN), // createBooking → oznámení „Vstup N/M z permanentky …“
        kalendar: packageEntry(st, b, TODAY)?.index ?? null,
        karta: packageEntryNumber(st, b)?.n ?? null,
        vstupy: packageEntryIndex(st).get(b.id) ?? null,
      });
    }
    expect(checked).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Omluvenky                                                           */
/* ------------------------------------------------------------------ */

describe('omluvenky klienta', () => {
  it('karta klienta (Omluvenky a náhrady) = portál (dlaždice Omluvenky, permanentka)', () => {
    const problems: string[] = [];
    for (const r of rows) {
      const id = r.client.id;
      const active = activePackages(s, id, TODAY).map((pkg) => ({ pkg, usage: packageUsage(s, pkg, TODAY) }));
      const card = cardExcuses(s, id, NOW, active); // ExcusesCard
      const portal = portalExcuses(s, id, NOW); // HomeScreen → dlaždice „Omluvenky … bez permanentky“
      same(problems, `omluvenky bez permanentky ${who(r)}`, {
        karta: [card.perClient.total, card.perClient.used, card.perClient.remaining],
        portal: [portal.total, portal.used, portal.remaining],
      });
      // PackageTile v portálu: „Omluvenky k permanentce: zbývá X z Y“
      same(problems, `omluvenky k permanentkám ${who(r)}`, {
        karta: card.packages.map((p) => [p.pkg.id, p.remaining, p.total]),
        portal: active.map(({ pkg, usage }) => [pkg.id, usage.excusesLeft, pkg.excusesAllowed]),
      });
    }
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Návštěvy klienta                                                    */
/* ------------------------------------------------------------------ */

describe('návštěvy klienta', () => {
  it('hlavička karty klienta = řádek v seznamu klientů', () => {
    const problems: string[] = [];
    for (const r of rows) {
      const c = clientSummary(s, r.client.id, NOW);
      same(problems, `návštěvy ${who(r)}`, {
        karta: [c.visits, c.lastVisit, c.noShows90, c.lateCancels12m],
        seznam: [r.visits, r.lastVisit, r.noShows90, r.lateCancels12m],
      });
    }
    expect(problems).toEqual([]);
  });

  it('Vstupy a platby = Statistiky za stejné období (proběhlé, plánované, nedostavení a pozdní storna)', () => {
    // Vstupy počítají jen termíny, které se platí (bez zrušených a omluvených); Statistiky v „Rezervacích“
    // i zrušené – porovnávají se proto jednotlivé stavy.
    const problems: string[] = [];
    const periods: [LocalDate, LocalDate][] = [
      [startOfWeek(TODAY), addDays(startOfWeek(TODAY), 7)],
      [startOfMonth(TODAY), addDays(TODAY, 28)],
      [SIM_START, SIM_END],
    ];
    for (const [from, to] of periods) {
      const ov = visitsOverview(s, allVisits(from, to), TODAY, NOW);
      const st = rowStats(ov.rows);
      const stats = computeStats(s, { from, to }, NOW);
      same(problems, `vstupy ${from}–${to}`, {
        vstupy: [ov.totals.total, st.done, st.planned, st.missed],
        statistiky: [stats.completed + stats.upcoming + stats.noShow + stats.lateCancelled, stats.completed, stats.upcoming, stats.noShow + stats.lateCancelled],
      });
    }
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Nedostavení: co ukáže potvrzovací dialog a co se zapíše             */
/* ------------------------------------------------------------------ */

describe('poplatek za nedostavení', () => {
  /*
   * Dialog „Nedostavil se“ na Přehledu (noShowConsequence) i v kalendáři (stejná funkce noShowPreview) popisuje,
   * co zápis nedostavení udělá. Porovnává se s tím, co markNoShow opravdu zapíše. Den se posune na 18:30
   * a proběhne automatická docházka (jako v aplikaci každou minutu): dnešní termíny „na místě“ jsou pak proběhlé
   * s předpokládanou platbou kartou. Skladba dnešních termínů v ukázkových datech se mění se seedem, proto jsou
   * všechny druhy plateb pokryté na připraveném dni (preparedDay) a ukázková data se kontrolují navíc.
   */
  const LATER: LocalDateTime = combine(TODAY, '18:30');

  /** Dnešní individuální termíny, které už začaly – nedostavení jde zapsat (Přehled: Teď probíhá, kalendář: detail termínu). */
  const started = (st: ClinicState): Booking[] =>
    bookingsOnDate(st, TODAY).filter((b) => !b.sessionId && b.start <= LATER && (b.status === 'confirmed' || b.status === 'completed'));

  /** Poplatek, jak ho popisuje text dialogu na Přehledu, a jak ho zapsal markNoShow. */
  function compare(st: ClinicState, label: string, problems: string[]): Set<string> {
    const kinds = new Set<string>();
    for (const b of started(st)) {
      const text = noShowConsequence(st, b, LATER); // DashboardScreen → dialog „Nedostavil se“
      const after = run(st, markNoShow, { bookingId: b.id }, reception(LATER)).state;
      const fee = after.bookings.find((x) => x.id === b.id)!.fee;
      if (!fee || fee.settledBy === 'package_entry') {
        kinds.add('vstup');
        if (!/propadne/.test(text)) problems.push(`${label} ${b.id}: dialog „${text}“, zapsáno ${JSON.stringify(fee)}`);
        continue;
      }
      kinds.add(`${fee.status}/${fee.settledBy ?? '-'}`);
      const money = formatMoney(fee.amount);
      const ok =
        fee.status === 'waived'
          ? /Bez poplatku/.test(text)
          : fee.status === 'due'
            ? text.includes(`poplatek ${money}`) && /k úhradě/.test(text)
            : text.includes(money) && (/z kreditu/.test(text) || /Z uhrazené částky/.test(text));
      if (!ok) problems.push(`${label} ${b.id} (${b.payment.method}, cena ${b.price}): dialog „${text}“, zapsáno ${fee.status} ${fee.amount} Kč (${fee.pct} %)`);
    }
    return kinds;
  }

  /** Dnešní den se všemi druhy plateb: na místě s kreditem i bez, předplaceno online, z kreditu, z permanentky. */
  function preparedDay(): ClinicState {
    let st = createBaseState('2026-01-01');
    const BOOKED = '2026-11-20T10:00';
    const consents = { gdpr: true, health: false, marketingEmail: false, sms: false };
    const client = (lastName: string): Id => {
      const r = run(st, createClient, { firstName: 'Test', lastName, email: `${lastName.toLowerCase()}@example.cz`, phone: '', consents }, reception('2026-11-01T09:00'));
      st = r.state;
      return r.value;
    };
    const withCredit = client('Kreditová');
    const noCredit = client('Bezkreditu');
    const online = client('Online');
    const fromCredit = client('Zkreditu');
    const pkgClient = client('Permanentková');
    for (const id of [withCredit, fromCredit]) st = run(st, topUpCredit, { clientId: id, amount: 3000, method: 'cash' }, reception('2026-11-01T10:00')).state;
    const pk = run(st, sellPackage, { clientId: pkgClient, templateId: 'pt_fyzio5', paidBy: 'cash' }, reception('2026-11-01T10:05'));
    st = pk.state;
    const book = (clientId: Id, payment: Parameters<typeof createBooking>[1]['payment'], asClient = false): void => {
      const slot = availableSlots(st, { serviceId: 's_fyzio45', therapistId: 'any', date: TODAY, now: BOOKED, mode: 'staff', clientId }).find((x) => x.start < combine(TODAY, '17:00'));
      expect(slot, `volný termín pro ${clientId}`).toBeDefined();
      const ctx: Ctx = asClient ? { now: BOOKED, actor: { role: 'client', name: 'Klient', clientId } } : reception(BOOKED);
      st = run(st, createBooking, { clientId, serviceId: 's_fyzio45', therapistId: slot!.therapistId, start: slot!.start, payment }, ctx).state;
    };
    book(withCredit, { method: 'onsite' });
    book(noCredit, { method: 'onsite' });
    book(online, { method: 'online' }, true);
    book(fromCredit, { method: 'credit' });
    book(pkgClient, { method: 'package', packageId: pk.value });
    return run(st, runProcesses, {}, owner(LATER)).state;
  }

  let base: ClinicState;
  let day: ClinicState;
  beforeAll(() => {
    base = run(s, runProcesses, {}, owner(LATER)).state;
    day = preparedDay();
  });

  it('připravený den: dialog na Přehledu = zapsaný poplatek u všech druhů plateb', () => {
    const problems: string[] = [];
    const kinds = compare(day, 'připravený den', problems);
    // propadlý vstup, poplatek z kreditu nebo z uhrazené částky, poplatek k úhradě
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['due/-', 'paid/credit', 'vstup']));
    expect(problems).toEqual([]);
  });

  it('ukázková data: dialog na Přehledu = zapsaný poplatek', () => {
    const problems: string[] = [];
    expect(compare(base, 'ukázková data', problems).size).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('po změně storno podmínek platí pro stávající termíny původní poplatek – i v dialogu na Přehledu', () => {
    // Majitelka sníží poplatek za nedostavení na 50 %. Termíny vzniklé dřív se řídí původními podmínkami
    // (policyHistory → bookingPolicy; stejně počítá i detail termínu v kalendáři). Dialog musí ukázat poplatek,
    // který se opravdu zapíše.
    const problems: string[] = [];
    for (const [label, st0] of [['připravený den', day], ['ukázková data', base]] as const) {
      const st = run(st0, updateSettings, { policy: { noShowFeePct: 50 } }, owner(addMinutes(LATER, -5))).state;
      expect(compare(st, `${label} po změně podmínek`, problems).size).toBeGreaterThan(0);
    }
    expect(problems).toEqual([]);
  });

  it('s vypnutým kreditem se poplatek z kreditu nestrhne – dialog na Přehledu to musí říct', () => {
    // Klientka má na kreditu dost, potom majitelka vypne modul Kredit. markNoShow (chargeFee) poplatek nechá k úhradě.
    const problems: string[] = [];
    const st = run(day, updateSettings, { modules: { credit: false } }, owner(addMinutes(LATER, -10))).state;
    expect(compare(st, 'kredit vypnutý', problems).has('due/-')).toBe(true);
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Dluhy a poplatky                                                    */
/* ------------------------------------------------------------------ */

describe('neuhrazené poplatky a dluhy', () => {
  it('Přehled (upozornění) = součet dluhů na kartách klientů = portál klienta', () => {
    const problems: string[] = [];
    const fees = dueFees(s); // DashboardScreen → upozornění „Neuhrazené poplatky: celkem X u N klientů“
    const feeClients = new Set<Id>();
    const feeBookings: Id[] = [];
    let feeTotal = 0;
    for (const r of rows) {
      const id = r.client.id;
      const items = debtItems(s, id); // karta klienta → DebtPanel „K úhradě“
      const feeItems = items.filter((i) => i.kind === 'fee');
      if (feeItems.length) feeClients.add(id);
      feeBookings.push(...feeItems.map((i) => i.booking.id));
      feeTotal += sum(feeItems.map((i) => i.amount));
      // dluh v hlavičce karty (clientSummary) = seznam klientů = položky panelu K úhradě
      same(problems, `dluh ${who(r)}`, { kartaSouhrn: clientSummary(s, id, NOW).debt, seznam: r.debt, kartaPolozky: sum(items.map((i) => i.amount)) });
      // portál: HomeScreen „K úhradě“ (poplatky bez QR výzvy) + „Čeká na zaplacení“ (QR výzvy k poplatkům)
      const portalFees = bookingsOfClient(s, id).filter((b) => b.fee?.status === 'due' && !pendingRequestFor(s, b.id, 'storno_fee'));
      const portalQr = clientPendingRequests(s, id, 'storno_fee');
      same(problems, `poplatky v portálu ${who(r)}`, {
        karta: sorted(feeItems.map((i) => i.booking.id)),
        portal: sorted([...portalFees.map((b) => b.id), ...portalQr.map((q) => q.bookingId ?? '?')]),
      });
      same(problems, `částka poplatků v portálu ${who(r)}`, {
        karta: sum(feeItems.map((i) => i.amount)),
        portal: sum(portalFees.map((b) => b.fee?.amount ?? 0)) + sum(portalQr.map((q) => q.amount)),
      });
    }
    same(problems, 'neuhrazené poplatky celkem', { prehled: fees.total, kartyKlientu: feeTotal });
    same(problems, 'klientů s poplatkem', { prehled: fees.clients, kartyKlientu: feeClients.size });
    same(problems, 'termíny s poplatkem', { prehled: sorted(fees.items.map((i) => i.booking.id)), kartyKlientu: sorted(feeBookings) });
    // Filtr „S dluhem“ v seznamu klientů počítá i neuhrazené proběhlé termíny, upozornění na Přehledu jen poplatky –
    // proto jen vztah: každý klient s poplatkem je i v seznamu s dluhem.
    for (const id of feeClients) if (!matchesFilter(rows.find((r) => r.client.id === id)!, 'debt')) problems.push(`klient ${id} má poplatek, ale není ve filtru S dluhem`);
    expect(fees.items.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('Vstupy a platby: nezaplacené vstupy = dluhy na kartách klientů', () => {
    const problems: string[] = [];
    // celé období ukázkových dat; „k úhradě“ (rowStats.unpaidAmount) navíc obsahuje budoucí termíny čekající na QR
    // platbu, které na kartě klienta jako dluh nejsou (jsou v Čekajících QR platbách) – porovnávají se proto části
    const ov = visitsOverview(s, allVisits(SIM_START, SIM_END), TODAY, NOW);
    const unpaidFees = ov.rows.filter((r) => r.status === 'missed' && r.info.payState === 'unpaid');
    const unpaidDone = ov.rows.filter((r) => r.status === 'done' && (r.info.payState === 'unpaid' || r.info.payState === 'qr_pending'));
    const cardFees = rows.flatMap((r) => debtItems(s, r.client.id).filter((i) => i.kind === 'fee'));
    const cardVisits = rows.flatMap((r) => debtItems(s, r.client.id).filter((i) => i.kind === 'visit'));
    same(problems, 'nedostavení a storna k úhradě', { vstupy: sorted(unpaidFees.map((r) => r.booking.id)), karty: sorted(cardFees.map((i) => i.booking.id)) });
    same(problems, 'částka poplatků k úhradě', { vstupy: sum(unpaidFees.map((r) => r.info.amount)), karty: sum(cardFees.map((i) => i.amount)) });
    same(problems, 'neuhrazené proběhlé termíny', { vstupy: sorted(unpaidDone.map((r) => r.booking.id)), karty: sorted(cardVisits.map((i) => i.booking.id)) });
    same(problems, 'částka neuhrazených termínů', { vstupy: sum(unpaidDone.map((r) => r.info.amount)), karty: sum(cardVisits.map((i) => i.amount)) });
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Čekající QR platby                                                  */
/* ------------------------------------------------------------------ */

describe('čekající QR platby', () => {
  it('Přehled = Vstupy a platby = karty klientů = portál (počet i částka)', () => {
    const problems: string[] = [];
    // PendingPaymentsCard (Přehled) i karta „Čekající QR platby“ ve Vstupech a platbách volají pendingPaymentRequests(clinic)
    const all = pendingPaymentRequests(s);
    let count = 0;
    let total = 0;
    for (const r of rows) {
      const id = r.client.id;
      const card = pendingPaymentRequests(s, id); // karta klienta → PendingQrCard
      const portal = clientPendingRequests(s, id); // portál → PendingPaymentsNotice „Čeká na zaplacení: N plateb · X Kč“
      same(problems, `čekající QR ${who(r)}`, { karta: card.map((q) => q.id), portal: portal.map((q) => q.id) });
      same(problems, `čekající QR částka ${who(r)}`, { karta: sum(card.map((q) => q.amount)), portal: sum(portal.map((q) => q.amount)) });
      count += portal.length;
      total += sum(portal.map((q) => q.amount));
    }
    same(problems, 'čekající QR počet', { prehled: all.length, portalyKlientu: count });
    same(problems, 'čekající QR celkem', { prehled: sum(all.map((q) => q.amount)), portalyKlientu: total });
    // „po splatnosti“: PendingPaymentsCard (r.dueAt < now) = portál (isOverdue) = karta klienta (requestDueText)
    same(problems, 'čekající QR po splatnosti', {
      prehled: all.filter((q) => q.dueAt < NOW).length,
      portalyKlientu: sum(rows.map((r) => clientPendingRequests(s, r.client.id).filter((q) => isOverdue(q, NOW)).length)),
    });
    expect(all.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('čekající QR výzva odpovídá stavu termínu (kalendář, Vstupy a platby, karta klienta, portál)', () => {
    const problems: string[] = [];
    const ov = visitsOverview(s, allVisits(SIM_START, SIM_END), TODAY, NOW);
    const qrRows = ov.rows.filter((r) => r.info.payState === 'qr_pending');
    for (const q of pendingPaymentRequests(s)) {
      const b = q.bookingId ? s.bookings.find((x) => x.id === q.bookingId) : undefined;
      if (q.purpose === 'booking') {
        // „Čeká na QR platbu“ u termínu: termín je potvrzený / proběhlý a nezaplacený
        if (!b || b.payment.paid || (b.status !== 'confirmed' && b.status !== 'completed'))
          problems.push(`výzva ${q.id} (${q.label}) čeká, ale termín ${b?.id} je ${b?.status}, zaplaceno ${b?.payment.paid}`);
      }
      if (q.purpose === 'storno_fee' && b?.fee?.status !== 'due')
        problems.push(`výzva k poplatku ${q.id} čeká, ale termín ${b?.id} poplatek k úhradě nemá (${JSON.stringify(b?.fee)})`);
    }
    // Vstupy a platby: řádek „Čeká na QR platbu“ = čekající výzva k termínu
    const pendingBooking = pendingPaymentRequests(s).filter((q) => q.purpose === 'booking').map((q) => q.bookingId);
    same(problems, 'termíny čekající na QR', { vstupy: sorted(qrRows.map((r) => r.booking.id)), vyzvy: sorted(pendingBooking) });
    same(problems, 'počet čekajících na QR (dlaždice Nezaplaceno)', { rowStats: rowStats(ov.rows).qrPending, vyzvy: pendingBooking.length });
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Přijaté peníze                                                      */
/* ------------------------------------------------------------------ */

describe('přijaté peníze', () => {
  it('„Přijato dnes“ = tržby ve Statistikách za den = součet přijatých plateb', () => {
    const problems: string[] = [];
    // Tržby = skutečně přijaté peníze (PaymentRecord) podle dne platby: platby za termíny, permanentky, poplatky
    // i dobití kreditu (je to příjem peněz); vrácení peněz klientovi (např. po odstoupení od smlouvy) je záporná platba.
    // Platby z kreditu nejsou příjem (peníze přišly už při dobití), proto v tržbách nejsou.
    for (const day of eachDay(SIM_START, TOMORROW)) {
      const stats = computeStats(s, { from: day, to: addDays(day, 1) }, NOW); // StatsScreen, vlastní období 1 den
      const records = Math.round(sum(s.payments.filter((p) => dateOf(p.at) === day).map((p) => p.amount)));
      same(problems, `přijato ${day}`, {
        prehled: paymentsOn(s, day), // DashboardScreen „Přijato dnes“
        statistiky: stats.revenue,
        podleUcelu: Math.round(sum(Object.values(stats.revenueByPurpose))), // StatsScreen „Tržby podle kategorií“
        platby: records,
      });
    }
    // měsíc: Statistiky (tento měsíc) = součet dnů = trend posledních 6 měsíců
    const month = startOfMonth(TODAY);
    const monthStats = computeStats(s, { from: month, to: TOMORROW }, NOW);
    same(problems, 'tržby tohoto měsíce', {
      statistiky: monthStats.revenue,
      dny: sum(eachDay(month, TOMORROW).map((d) => paymentsOn(s, d))),
    });
    const prev = addDays(month, -1);
    const prevStart = startOfMonth(prev);
    const prevStats = computeStats(s, { from: prevStart, to: month }, NOW);
    same(problems, 'tržby minulého měsíce', { statistiky: prevStats.revenue, trend: prevStats.trend.find((t) => t.month === prevStart.slice(0, 7))?.revenue });
    expect(paymentsOn(s, TODAY)).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('utraceno: karta klienta = seznam klientů; součet za klienty = všechny přijaté platby', () => {
    const problems: string[] = [];
    for (const r of rows) same(problems, `utraceno ${who(r)}`, { karta: clientSummary(s, r.client.id, NOW).spent, seznam: r.spent });
    const all = computeStats(s, { from: addDays(SIM_START, -400), to: SIM_END }, NOW);
    same(problems, 'tržby celkem', { klienti: sum(rows.map((r) => r.spent)), statistiky: all.revenue, platby: Math.round(sum(s.payments.map((p) => p.amount))) });
    expect(problems).toEqual([]);
  });

  it('Vstupy a platby: tržba z jednorázových vstupů = peníze přijaté za tyto termíny', () => {
    // „Tržba“ na dlaždici Jednorázově (VisitsScreen → visitsOverview().totals.singleRevenue) se ZÁMĚRNĚ liší od
    // „Přijato dnes“: počítá se podle dne termínu (ne dne platby), jen jednorázově placené vstupy (na místě, QR,
    // online) a bez permanentek, dobití kreditu a vstupů z kreditu. Pro tytéž termíny ale musí sedět
    // s penězi, které za ně klinika skutečně přijala (platby k termínu minus vrácené na kredit).
    const problems: string[] = [];
    const net = netPaidIndex(s);
    const periods: [string, LocalDate, LocalDate][] = [
      ['dnes', TODAY, TOMORROW],
      ['tento týden', startOfWeek(TODAY), addDays(startOfWeek(TODAY), 7)],
      ['celé období', SIM_START, SIM_END],
    ];
    for (const [label, from, to] of periods) {
      const ov = visitsOverview(s, allVisits(from, to), TODAY, NOW);
      const single = ov.rows.filter((r) => r.info.kind === 'single');
      const paid = single.filter((r) => r.info.payState === 'paid');
      same(problems, `tržba jednorázových vstupů (${label})`, { vstupy: ov.totals.singleRevenue, prijatoZaTerminy: sum(paid.map((r) => net(r.booking))) });
      const unpaidWithMoney = single.filter((r) => r.info.payState !== 'paid' && net(r.booking) !== 0);
      if (unpaidWithMoney.length)
        problems.push(`nezaplacené vstupy s přijatými penězi (${label}): ${unpaidWithMoney.map((r) => `${r.booking.id}=${net(r.booking)}`).join(', ')}`);
    }
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Dnešní den: rezervace a obsazenost                                  */
/* ------------------------------------------------------------------ */

describe('rezervace a obsazenost dne', () => {
  it('Přehled = souhrnný řádek kalendáře (všichni terapeuti) = Statistiky za dnešek', () => {
    const problems: string[] = [];
    const schedule = daySchedule(s, TODAY, NOW); // CalendarScreen: sloupce terapeutů
    const cal = calendarAllSummary(s, TODAY, NOW, schedule);
    const dash = dashboardDay(s, TODAY, NOW);
    const ids = s.therapists.filter((t) => t.active).map((t) => t.id);
    const multi = scheduleSummary(s, ids, [TODAY], NOW); // kalendář s výběrem terapeutů / týdenní pohled
    const lists = dayLists(s, TODAY, NOW, null); // Přehled: Teď probíhá, Další příchody
    same(problems, 'rezervace dnes', { prehled: dash.bookings, kalendar: cal.bookings, kalendarVyber: multi.bookings });
    same(problems, 'obsazenost dnes', { prehled: dash.occupancy, kalendar: cal.occupancy, kalendarVyber: multi.occupancy });
    same(problems, 'skupinové lekce dnes', { prehled: dash.groupSessions, kalendar: cal.groupSessions, kalendarVyber: multi.groupSessions });
    same(problems, 'účastníci lekcí dnes', { prehled: dash.groupParticipants, kalendar: cal.groupParticipants, kalendarVyber: multi.groupParticipants });
    same(problems, 'nedostavení dnes', { prehled: dash.noShows, kalendar: cal.noShows });
    same(problems, 'omluvenky dnes', { prehled: dash.excused, kalendar: cal.excused });
    same(problems, 'volná okna dnes', { kalendar: cal.freeWindows, kalendarVyber: multi.freeWindows });
    // „Teď probíhá“ na Přehledu sčítá individuální termíny i běžící lekce; „právě probíhá“ v kalendáři jen
    // individuální termíny (lekce jsou v řádku zvlášť) – porovnává se individuální část.
    same(problems, 'právě probíhá (individuální)', { prehled: lists.inProgress.length, kalendar: cal.inProgress });
    // Statistiky (StatsScreen → capacityModel a computeStats) za dnešek: stejná obsazenost
    const cap = capacityModel(s, { from: TODAY, to: TOMORROW }, { therapistId: null, categoryId: null });
    const stats = computeStats(s, { from: TODAY, to: TOMORROW }, NOW);
    // hodinový graf Přehledu (hourlyOccupancy) pokrývá 7–20 h – v ukázkových datech nikdo nepracuje mimo tento rozsah
    const hourly = hourlyOccupancy(s, TODAY, null);
    same(problems, 'obsazenost dnes (minuty)', {
      statistikyKapacita: [cap.booked, cap.available],
      statistiky: [stats.bookedMinutes, stats.availableMinutes],
      prehledGraf: [sum(hourly.map((h) => h.booked)), sum(hourly.map((h) => h.available))],
    });
    same(problems, 'obsazenost dnes (%)', { kalendar: cal.occupancy, statistikyKapacita: Math.round(cap.utilization * 100), statistiky: Math.round(stats.utilization * 100) });
    // sloupce kalendáře (TherapistHead) = Statistiky → obsazenost terapeutů
    for (const day of schedule) {
      const t = day.therapist.id;
      const c = cap.byTherapist[t];
      const st = stats.byTherapist.find((x) => x.therapistId === t);
      same(problems, `obsazenost ${t}`, {
        kalendar: day.occupancy,
        statistikyKapacita: c && c.available ? Math.min(100, Math.round((c.booked / c.available) * 100)) : 0,
        statistiky: st ? Math.min(100, Math.round(st.pct * 100)) : 0,
      });
    }
    expect(dash.bookings).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('kalendář: souhrn dne pro všechny terapeuty = součet souhrnů jednotlivých terapeutů (každý den)', () => {
    // Denní pohled na všechny terapeuty počítá souhrnný řádek přes daySummary, pohled na jednoho terapeuta
    // (a týdenní pohled) přes scheduleSummary. Počty jsou součtové, takže součet přes terapeuty musí dát totéž.
    const problems: string[] = [];
    const ids = s.therapists.filter((t) => t.active).map((t) => t.id);
    for (const day of eachDay(SIM_START, SIM_END)) {
      const all = daySummary(s, day, NOW);
      const per = ids.map((id) => scheduleSummary(s, [id], [day], NOW));
      const total = (k: 'bookings' | 'groupSessions' | 'groupParticipants' | 'excused' | 'noShows' | 'inProgress') => sum(per.map((x) => x[k]));
      same(problems, `kalendář ${day}`, {
        vsichni: [all.bookings, all.groupSessions, all.groupParticipants, all.excused, all.noShows, all.inProgress],
        soucetTerapeutu: [total('bookings'), total('groupSessions'), total('groupParticipants'), total('excused'), total('noShows'), total('inProgress')],
      });
      same(problems, `obsazenost ${day}`, { vsichni: all.occupancy, vyberVsech: scheduleSummary(s, ids, [day], NOW).occupancy });
    }
    expect(problems).toEqual([]);
  });

  it('Statistiky po dnech = Přehled a kalendář pro stejný den', () => {
    // Graf „Rezervace po dnech“ (dailySeries) počítá všechny termíny včetně účastníků skupinových lekcí,
    // Přehled i kalendář počítají jen individuální termíny (lekce zvlášť) – porovnává se po složkách.
    const problems: string[] = [];
    const range = { from: SIM_START, to: SIM_END };
    const cap = capacityModel(s, range, { therapistId: null, categoryId: null });
    for (const r of dailySeries(s, range, { therapistId: null, categoryId: null }, cap.availableByDay)) {
      const all = bookingsOnDate(s, r.date);
      const group = all.filter((b) => b.sessionId);
      const sum1 = daySummary(s, r.date, NOW);
      same(problems, `den ${r.date}`, {
        statistiky: [r.completed + r.noShow + r.upcoming, r.noShow, r.excused],
        kalendar: [sum1.bookings + sum1.groupParticipants, sum1.noShows, sum1.excused],
        terminy: [all.filter((b) => isOccupying(b.status)).length, all.filter((b) => b.status === 'no_show').length, all.filter((b) => b.status === 'excused').length],
      });
      if (group.some((b) => isOccupying(b.status)) !== sum1.groupSessions > 0) problems.push(`den ${r.date}: lekce s účastníky ${sum1.groupSessions}`);
    }
    // trend 6 měsíců (StatsScreen → trendSeries) – jen termíny, které už začaly
    const trend = trendSeries(s, { therapistId: null, categoryId: null }, NOW);
    const thisMonth = trend[trend.length - 1];
    const started = s.bookings.filter((b) => b.start >= startOfMonth(TODAY) && b.start <= NOW && b.status !== 'clinic_cancelled');
    same(problems, 'trend tohoto měsíce', { trend: thisMonth.total, terminy: started.length });
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Skupinové lekce                                                     */
/* ------------------------------------------------------------------ */

describe('volná místa ve skupinových lekcích', () => {
  it('karta na Přehledu = obrazovka Skupinové lekce = rozvrh v portálu = rezervace', () => {
    const problems: string[] = [];
    const key = (r: GroupSessionOverview) => r.session.id;
    const dash = groupSessionsOverview(s, TODAY, addDays(TODAY, 2), {}, NOW); // GroupsFreeSpotsCard
    const weekFrom = startOfWeek(TODAY);
    // GroupsScreen: tento týden a „příštích 14 dní“ (vše i s proběhlými a zrušenými)
    const screen = [
      ...groupSessionsOverview(s, weekFrom, addDays(weekFrom, 7), { includePast: true, includeCancelled: true }, NOW),
      ...groupSessionsOverview(s, TODAY, addDays(TODAY, 14), { includePast: true, includeCancelled: true }, NOW),
    ];
    const client = s.clients[0];
    const groupServices = new Set(bookableServices(s, client.id).filter((x) => x.kind === 'group').map((x) => x.id));
    // portál: GroupSchedule (scheduleData) – 7 dní dopředu, jen lekce rezervovatelné online
    const portal = groupSessionsOverview(s, TODAY, addDays(TODAY, 7), { includeCancelled: true }, NOW).filter((r) => groupServices.has(r.session.serviceId));
    const byId = new Map<Id, number[]>();
    for (const r of [...dash, ...screen, ...portal]) byId.set(key(r), [...(byId.get(key(r)) ?? []), r.free]);
    for (const [id, frees] of byId) {
      const ses = sessionsOnDate(s, id.slice(id.lastIndexOf('@') + 1)).find((x) => x.id === id)!;
      const drawer = sessionOverview(s, id, NOW); // ParticipantsDrawer
      const slot = availableSlots(s, { serviceId: ses.serviceId, therapistId: 'any', date: dateOf(ses.start), now: NOW, mode: 'staff' }).find((x) => x.sessionId === id);
      same(problems, `volná místa ${id}`, {
        prehled: [dash.find((r) => key(r) === id)?.free ?? frees[0]],
        obrazovky: [...new Set(frees)],
        ucastnici: [drawer?.free],
        rezervace: [slot?.freeSpots], // NewBookingDialog / BookingWizard: availableSlots → freeSpots
        engine: [ses.cancelled ? 0 : sessionFreeSpots(s, ses)],
      });
      // štítek „Čeká N“ (Skupinové lekce, Přehled) = čekající u lekce v kalendáři (SidePanel → waitingForSession)
      same(problems, `čekající na lekci ${id}`, { skupinoveLekce: drawer?.waitlist, kalendar: waitingForSession(s, id).length });
    }
    // KPI „Volná místa“ obrazovky Skupinové lekce = součet volných míst na Přehledu pro stejné lekce
    const shownOnDash = new Set(dash.map(key));
    const screenRows = groupSessionsOverview(s, TODAY, addDays(TODAY, 2), { includePast: true, includeCancelled: true }, NOW).filter((r) => shownOnDash.has(key(r)));
    same(problems, 'volná místa dnes a zítra', { prehled: sum(dash.map((r) => r.free)), skupinoveLekce: groupTotals(screenRows).freeSpots });
    expect(dash.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('lekce s volným místem jde rezervovat, plná ne (portál i recepce)', () => {
    const problems: string[] = [];
    const rowsAhead = groupSessionsOverview(s, TODAY, addDays(TODAY, 7), {}, NOW);
    let full = 0;
    for (const r of rowsAhead) {
      const participants = new Set(sessionParticipants(s, r.session.id).map((b) => b.clientId));
      const outsider = s.clients.find((c) => !participants.has(c.id) && !c.blocked);
      if (!outsider) continue;
      if (r.free <= 0) full++;
      const check = checkBookingSlot(s, { serviceId: r.session.serviceId, therapistId: r.session.therapistId, start: r.session.start, clientId: outsider.id, now: NOW, mode: 'staff', sessionId: r.session.id });
      same(problems, `rezervace lekce ${r.session.id} (volno ${r.free})`, { plnaPodleRecepce: check.errors.includes('Lekce je plně obsazená.'), plnaPodlePrehledu: r.free <= 0 });
      if (r.session.start > addMinutes(NOW, s.settings.bookingRules.minNoticeMin)) {
        // portál: GroupSchedule nabízí „Rezervovat“ podle availableSlots v režimu klienta
        const slot = availableSlots(s, { serviceId: r.session.serviceId, therapistId: 'any', date: dateOf(r.session.start), now: NOW, mode: 'client', clientId: outsider.id }).find((x) => x.sessionId === r.session.id);
        same(problems, `portál lekce ${r.session.id}`, { volnoPortal: slot?.freeSpots, volnoPrehled: r.free });
      }
    }
    expect(full).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Nadcházející termíny klienta                                        */
/* ------------------------------------------------------------------ */

describe('nadcházející termíny klienta', () => {
  it('karta klienta = seznam klientů = portál „Moje termíny“ = kalendář', () => {
    const problems: string[] = [];
    const schedules = new Map<LocalDate, TherapistDay[]>();
    const scheduleOf = (date: LocalDate): TherapistDay[] => {
      let d = schedules.get(date);
      if (!d) schedules.set(date, (d = daySchedule(s, date, NOW)));
      return d;
    };
    let checked = 0;
    for (const r of rows) {
      const id = r.client.id;
      const card = upcomingBookingsOfClient(s, id, NOW); // karta klienta → UpcomingCard „Nadcházející (N)“
      const summary = clientSummary(s, id, NOW); // hlavička karty
      const portal = upcomingBookingsOfClient(s, id, NOW); // portál: MyBookingsScreen i HomeScreen (data.upcoming)
      same(problems, `nadcházející ${who(r)}`, { karta: card.map((b) => b.id), portal: portal.map((b) => b.id) });
      same(problems, `počet nadcházejících ${who(r)}`, {
        karta: card.length,
        kartaHlavicka: summary.upcoming,
        portalLimit: upcomingCount(s, id, NOW), // limit rezervací v portálu (BookingWizard)
      });
      same(problems, `nejbližší termín ${who(r)}`, {
        karta: summary.nextBooking?.start ?? null,
        seznam: r.next?.start ?? null, // ClientsScreen sloupec „Příští termín“
        portalDomu: portal[0]?.start ?? null, // HomeScreen „Příští termín máte …“
      });
      for (const b of card) {
        checked++;
        const col = scheduleOf(dateOf(b.start)).find((d) => d.therapist.id === b.therapistId);
        const inCalendar = b.sessionId
          ? !!col?.sessions.some((x) => x.id === b.sessionId && !x.cancelled) && sessionParticipants(s, b.sessionId).some((x) => x.id === b.id)
          : !!col?.bookings.some((x) => x.id === b.id);
        if (!inCalendar) problems.push(`termín ${b.id} ${who(r)} ${b.start} není v kalendáři`);
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(problems).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Čekací listina, náhrady, blokace                                    */
/* ------------------------------------------------------------------ */

describe('čekací listina, náhrady a blokace', () => {
  it('nabídky z čekací listiny: Přehled = kalendář = portál klienta', () => {
    const problems: string[] = [];
    const pairs = (xs: { clientId: Id; start: LocalDateTime }[]) => sorted(xs.map((x) => `${x.clientId}@${x.start}`));
    const dash = activeOffers(s, NOW).flatMap((g) => g.clientIds.map((clientId) => ({ clientId, start: g.start }))); // Přehled
    const cal = activeOfferGroups(s, NOW).flatMap((g) => g.entries.map((w) => ({ clientId: w.clientId, start: g.start }))); // kalendář
    const portal = s.clients.flatMap((c) => clientOffers(s, c.id, NOW).map((w) => ({ clientId: c.id, start: w.offer!.start }))); // portál
    same(problems, 'nabídky', { prehled: pairs(dash), kalendar: pairs(cal), portal: pairs(portal) });
    expect(dash.length).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('náhrady: Přehled (lhůta do 14 dní) ⊆ karta klienta = portál; blokace: Přehled = filtr seznamu klientů', () => {
    const problems: string[] = [];
    for (const r of rows) {
      const id = r.client.id;
      // karta klienta → ExcusesCard (vlastní filtr), portál → HomeScreen „Náhrady k vyčerpání“ (openMakeups)
      const card = s.makeups.filter((m) => m.clientId === id && m.status === 'open' && m.validUntil > NOW).map((m) => m.id);
      same(problems, `náhrady ${who(r)}`, { karta: sorted(card), portal: sorted(openMakeups(s, id, NOW).map((m) => m.id)) });
    }
    const open = new Set(s.makeups.filter((m) => m.status === 'open' && m.validUntil > NOW).map((m) => m.id));
    for (const m of makeupsDue(s, NOW, 14)) if (!open.has(m.id)) problems.push(`náhrada ${m.id} je na Přehledu, ale ne na kartě klienta`);
    same(problems, 'zablokovaní klienti', { prehled: sorted(blockedClients(s).map((c) => c.id)), seznam: sorted(rows.filter((r) => matchesFilter(r, 'blocked')).map((r) => r.client.id)) });
    expect(problems).toEqual([]);
  });
});
