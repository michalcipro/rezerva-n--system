import type { Client, ClinicState, LocalDate } from '../domain/types';

/**
 * Platby z účtu provozovny: kdo zaplatil. Klient v QR platbě (nebo při ručním převodu) uvádí ve zprávě pro
 * příjemce své jméno a příjmení; QR navíc nese variabilní symbol výzvy. Párování (commands.ts →
 * importBankPayments) zkouší nejdřív VS, potom jméno ve zprávě a nakonec jméno majitele účtu plátce.
 * Jméno se porovnává bez diakritiky a velikosti písmen, v libovolném pořadí (Jana Nováková = NOVAKOVA JANA)
 * a jen jako celá slova (Jan Novák ≠ Jan Nováková).
 */

/** Příchozí platba z banky před spárováním (Fio API, nebo nahraný výpis GPC/CSV). */
export interface IncomingPayment {
  /** ID pohybu v bance; u výpisu bez ID odvozené z údajů platby. */
  id: string;
  date: LocalDate;
  /** Kč, kladné = příchozí. */
  amount: number;
  currency?: string;
  vs?: string;
  message?: string;
  counterName?: string;
  counterAccount?: string;
}

/** Text pro porovnání jmen: bez diakritiky, malými písmeny, jen písmena oddělená mezerou. */
export function normalizeName(v: string): string {
  return v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

function nameKeys(c: Pick<Client, 'firstName' | 'lastName'>): string[] {
  const first = normalizeName(c.firstName);
  const last = normalizeName(c.lastName);
  if (!first || !last) return [];
  const keys = [`${first} ${last}`, `${last} ${first}`];
  // víc křestních jmen (Jana Marie) – stačí první
  const firstWord = first.split(' ')[0];
  if (firstWord !== first) keys.push(`${firstWord} ${last}`, `${last} ${firstWord}`);
  return keys;
}

/** Jména klientů připravená k porovnání (počítá se jednou pro celou dávku plateb). */
export interface NameIndex {
  entries: { client: Client; keys: string[] }[];
}

export function nameIndex(clients: readonly Client[]): NameIndex {
  return { entries: clients.filter((c) => !c.anonymizedAt).map((client) => ({ client, keys: nameKeys(client) })).filter((e) => e.keys.length) };
}

/** Klienti, jejichž celé jméno text obsahuje (jako celá slova, v libovolném pořadí). Anonymizovaní ne. */
export function clientsNamedIn(index: NameIndex, text: string | undefined): Client[] {
  const hay = ` ${normalizeName(text ?? '')} `;
  if (hay.trim().length < 3) return [];
  return index.entries.filter((e) => e.keys.some((k) => hay.includes(` ${k} `))).map((e) => e.client);
}

export const sameAmount = (a: number, b: number): boolean => Math.abs(a - b) < 0.5;

/**
 * Krátký otisk textu (cyrb53, base36). ID platby z výpisu bez čísla transakce se skládá z údajů platby
 * včetně jména a zprávy – do uložených dat jde jen otisk, aby po výmazu klienta nezůstalo jméno v ID.
 */
export function fingerprint(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** VS tak, jak ho porovnává banka (jen číslice, bez úvodních nul). */
export const vsKey = (vs: string | undefined): string => (vs ?? '').replace(/\D/g, '').replace(/^0+/, '');

export interface PayerMatch {
  client?: Client;
  /** Podle čeho se klient poznal. */
  by?: 'message' | 'account';
  /** Víc klientů stejného jména – rozhodne recepce. */
  ambiguous?: Client[];
}

/**
 * Kdo zaplatil – podle jména ve zprávě, jinak podle jména majitele účtu. Když stejné jméno má víc klientů,
 * rozhodne otevřená výzva na přesně tuto částku (a jméno majitele účtu); jinak platbu přiřadí recepce.
 */
export function identifyPayer(
  s: Pick<ClinicState, 'clients' | 'paymentRequests'>,
  p: Pick<IncomingPayment, 'amount' | 'message' | 'counterName'>,
  index: NameIndex = nameIndex(s.clients),
): PayerMatch {
  const byMessage = clientsNamedIn(index, p.message);
  const byAccount = clientsNamedIn(index, p.counterName);
  if (byMessage.length === 1) return { client: byMessage[0], by: 'message' };
  const candidates = byMessage.length ? byMessage : byAccount;
  const by: 'message' | 'account' = byMessage.length ? 'message' : 'account';
  if (candidates.length === 1) return { client: candidates[0], by };
  if (candidates.length > 1) {
    const withRequest = candidates.filter((c) => s.paymentRequests.some((r) => r.status === 'pending' && r.clientId === c.id && sameAmount(r.amount, p.amount)));
    if (withRequest.length === 1) return { client: withRequest[0], by };
    // stejné jméno ve zprávě – rozhodne majitel účtu, pokud je mezi nimi jednoznačně
    if (byMessage.length > 1) {
      const both = byMessage.filter((c) => byAccount.some((a) => a.id === c.id));
      if (both.length === 1) return { client: both[0], by: 'message' };
    }
    return { ambiguous: candidates };
  }
  return {};
}

/** ID uložené platby z účtu: u Fio ID pohybu, u výpisu otisk (bez jména a zprávy plátce). */
export function bankPaymentKey(source: 'fio' | 'statement', id: string): string {
  return source === 'fio' ? `fio:${id.replace(/[^\w-]/g, '').slice(0, 40)}` : `stmt:${fingerprint(id)}`;
}

/* ------------------------------------------------------------------ */
/* Výpisy z banky (pro banky bez napojení): GPC/ABO a CSV               */
/* ------------------------------------------------------------------ */

export interface StatementResult {
  format: 'gpc' | 'csv' | 'unknown';
  /** Jen příchozí platby v Kč. */
  payments: IncomingPayment[];
  /** Kolik pohybů výpis měl celkem (včetně odchozích). */
  rows: number;
}

const digits = (v: string): string => v.replace(/\D/g, '');
const clean = (v: string | undefined): string | undefined => {
  const t = (v ?? '').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, 200) : undefined;
};

/** Datum z výpisu: 28.11.2026, 28. 11. 2026, 2026-11-28, 28/11/2026, 281126 (GPC DDMMRR). */
export function parseStatementDate(v: string): LocalDate | null {
  const t = v.trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})\s*[./]\s*(\d{1,2})\s*[./]\s*(\d{2,4})/.exec(t))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{2})(\d{2})(\d{2})$/.exec(t))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else return null;
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  // 31. 2. neexistuje
  if (new Date(Date.UTC(y, m - 1, d)).getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Částka z výpisu: „1 250,00“, „-480.50“, „1.250,00“, „+1 250,00 CZK“. */
export function parseStatementAmount(v: string): number | null {
  const t = v.replace(/[\s ]/g, '').replace(/(CZK|Kč)$/i, '');
  if (!/^[+-]?\d+([.,]\d{1,2})?$/.test(t) && !/^[+-]?\d{1,3}([.,]\d{3})*([.,]\d{1,2})?$/.test(t)) return null;
  // desetinný oddělovač je ten poslední, za kterým jsou nejvýš dvě číslice; ostatní tečky a čárky oddělují tisíce
  const lastSep = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'));
  const normalized = lastSep >= 0 && t.length - lastSep - 1 <= 2 ? t.slice(0, lastSep).replace(/[.,]/g, '') + '.' + t.slice(lastSep + 1) : t.replace(/[.,]/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

type Draft = Omit<IncomingPayment, 'id'> & { id?: string };

/**
 * Platba bez čísla transakce dostane ID složené z údajů platby a pořadí mezi stejnými platbami v souboru –
 * opakované nahrání stejného (nebo překrývajícího se) výpisu ji nepřidá znovu.
 */
function withIds(list: Draft[]): IncomingPayment[] {
  const seen = new Map<string, number>();
  return list.map((p) => {
    if (p.id) return p as IncomingPayment;
    const base = [p.date, p.amount.toFixed(2), vsKey(p.vs), digits(p.counterAccount ?? ''), normalizeName(p.message ?? '').slice(0, 40), normalizeName(p.counterName ?? '').slice(0, 30)].join('|');
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...p, id: `${base}#${n}` };
  });
}

/**
 * Výpis ve formátu GPC (ABO) – umí ho exportovat většina českých bank. Pohyby jsou věty 075 s pevnými
 * pozicemi; zprávu pro příjemce posílají banky v následujících větách 076, 078 a 079.
 */
export function parseGpc(text: string): StatementResult {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const rows: (Draft & { incoming: boolean })[] = [];
  for (const line of lines) {
    const kind = line.slice(0, 3);
    if (kind === '075') {
      const field = (from: number, to: number): string => line.slice(from - 1, to);
      const code = field(61, 61);
      const amount = Number(digits(field(49, 60)) || 'x') / 100;
      const date = parseStatementDate(field(123, 128)) ?? parseStatementDate(field(92, 97));
      const docId = digits(field(36, 48)).replace(/^0+/, '');
      const account = digits(field(20, 35)).replace(/^0+/, '');
      const bankCode = digits(field(74, 77));
      const currency = digits(field(119, 122));
      rows.push({
        id: docId && date ? `gpc:${docId}:${date}:${amount.toFixed(2)}` : undefined,
        date: date ?? '',
        amount,
        // 0203 = CZK; prázdné nebo nuly u bank, které měnu neuvádějí
        currency: !currency || currency === '0203' || /^0+$/.test(currency) ? 'CZK' : currency,
        vs: vsKey(field(62, 71)) || undefined,
        counterAccount: account ? `${account}${bankCode && !/^0+$/.test(bankCode) ? `/${bankCode}` : ''}` : undefined,
        counterName: clean(field(98, 117)),
        // 2 = kredit (příchozí); 1 debet, 4 a 5 storna
        incoming: code === '2',
      });
    } else if ((kind === '076' || kind === '078' || kind === '079') && rows.length) {
      // zpráva pro příjemce; věta 076 začíná ID transakce a datem
      const body = kind === '076' ? line.slice(3).replace(/^[\dA-Z]*\s*\d{6}/, '') : line.slice(3);
      const last = rows[rows.length - 1];
      last.message = clean(`${last.message ?? ''} ${body}`);
    }
  }
  const valid = rows.filter((r) => r.date && Number.isFinite(r.amount) && r.amount > 0);
  return {
    format: 'gpc',
    rows: rows.length,
    payments: withIds(valid.filter((r) => r.incoming && r.currency === 'CZK').map(({ incoming: _i, ...p }) => p)),
  };
}

/** Rozdělí řádek CSV (uvozovky, zdvojené uvozovky uvnitř). */
function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

/** Názvy sloupců v exportech českých bank (bez diakritiky, malými písmeny); bere se první nalezený. */
const HEADERS: Record<'id' | 'date' | 'amount' | 'currency' | 'vs' | 'counterName' | 'counterAccount', string[]> = {
  id: ['id pohybu', 'id transakce', 'identifikace transakce', 'cislo transakce', 'reference transakce', 'id'],
  date: ['datum', 'datum zauctovani', 'datum provedeni', 'datum transakce', 'datum uskutecneni transakce', 'datum zauctovani transakce', 'datum splatnosti', 'zauctovano', 'valuta', 'datum valuty', 'date', 'booking date'],
  amount: ['objem', 'castka', 'castka v mene uctu', 'zauctovana castka', 'castka transakce', 'castka czk', 'amount'],
  currency: ['mena', 'mena uctu', 'currency'],
  vs: ['vs', 'variabilni symbol', 'variable symbol'],
  counterName: ['nazev protiuctu', 'nazev protistrany', 'jmeno protistrany', 'nazev uctu protistrany', 'nazev uctu protiuctu', 'majitel protiuctu', 'platce prijemce', 'platce', 'counterparty name', 'protistrana', 'nazev'],
  counterAccount: ['protiucet', 'cislo protiuctu', 'ucet protistrany', 'cislo uctu protistrany', 'cislo uctu protiuctu', 'cislo uctu platce prijemce', 'counterparty account'],
};

/** Sloupce, ve kterých bývá zpráva pro příjemce (banky ji nazývají různě) – prohledávají se všechny. */
const MESSAGE_COLUMN = /^(zprava|popis|av pole|poznamka|informace pro prijemce|komentar|ucel|message|description|remittance)/;

/** Výpis v CSV (Fio, ČS, KB, ČSOB, Air Bank, Raiffeisen, mBank…): sloupce se poznají podle názvů v záhlaví. */
export function parseCsvStatement(text: string): StatementResult {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  for (let h = 0; h < Math.min(lines.length, 40); h++) {
    const sep = [';', ',', '\t'].sort((a, b) => lines[h].split(b).length - lines[h].split(a).length)[0];
    const head = splitCsvLine(lines[h], sep).map((x) => normalizeName(x));
    const col = (key: keyof typeof HEADERS): number => {
      for (const name of HEADERS[key]) {
        const i = head.indexOf(name);
        if (i >= 0) return i;
      }
      return -1;
    };
    const iDate = col('date');
    const iAmount = col('amount');
    if (iDate < 0 || iAmount < 0) continue;
    const idx = { id: col('id'), currency: col('currency'), vs: col('vs'), counterName: col('counterName'), counterAccount: col('counterAccount') };
    const messageCols = head.map((name, i) => (MESSAGE_COLUMN.test(name) && name !== 'poznamka pro mne' ? i : -1)).filter((i) => i >= 0);
    const list: Draft[] = [];
    let rows = 0;
    for (const raw of lines.slice(h + 1)) {
      if (!raw.trim()) continue;
      const cells = splitCsvLine(raw, sep);
      const date = parseStatementDate(cells[iDate] ?? '');
      const amount = parseStatementAmount(cells[iAmount] ?? '');
      if (!date || amount === null) continue;
      rows++;
      const currency = idx.currency >= 0 ? (cells[idx.currency] ?? '').trim().toUpperCase() : '';
      if (!(amount > 0) || (currency && currency !== 'CZK' && currency !== 'KČ')) continue;
      const pick = (i: number): string | undefined => (i >= 0 ? clean(cells[i]) : undefined);
      const texts = [...new Set(messageCols.map((i) => pick(i)).filter((x): x is string => !!x))];
      const id = pick(idx.id);
      list.push({
        id: id ? `csv:${id}` : undefined,
        date,
        amount,
        currency: 'CZK',
        vs: idx.vs >= 0 ? vsKey(cells[idx.vs]) || undefined : undefined,
        message: clean(texts.join(' ')),
        counterName: pick(idx.counterName),
        counterAccount: pick(idx.counterAccount),
      });
    }
    return { format: 'csv', rows, payments: withIds(list) };
  }
  return { format: 'unknown', rows: 0, payments: [] };
}

/** Výpis z banky – GPC (začíná větou 074) nebo CSV se záhlavím. */
export function parseStatement(text: string): StatementResult {
  const body = text.replace(/^﻿/, '').trimStart();
  if (body.startsWith('074') && body.split(/\r?\n/).some((l) => l.startsWith('075'))) return parseGpc(body);
  return parseCsvStatement(body);
}
