import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import type { ClinicState, Ctx } from '../src/domain/types';
import {
  cancelBooking,
  confirmPaymentRequest,
  createBooking,
  createClient,
  creditPayoutSuggestion,
  payOutCredit,
  topUpCredit,
  updateSettings,
} from '../src/engine/commands';
import { createBaseState } from '../src/engine/defaults';
import { formatMoney } from '../src/engine/format';
import { legalDraftProblems } from '../src/engine/legalDraft';
import { evaluateCancellation } from '../src/engine/policy';
import { clientCredit } from '../src/engine/selectors';
import { addDays, combine } from '../src/engine/time';
import { policyClauses, previewBooking, previewClinic, tiersFromEvaluation } from '../src/screens/settings/helpers';
import { defaultLegalInput, generateLegalTexts, legalOutdated, type LegalInput } from '../src/screens/settings/legalGenerator';

/** Texty používají nezlomitelné mezery (1 190 Kč, 24 hodin) – pro porovnání je nahradíme obyčejnými. */
const plain = (t: string): string => t.replace(/\u00a0/g, ' ');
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

function tryRun<I>(s: ClinicState, cmd: (d: ClinicState, i: I, c: Ctx) => { ok: boolean; error?: string }, input: I, ctx: Ctx): string | null {
  let error: string | null = null;
  produce(s, (d) => {
    const r = cmd(d, input, ctx);
    if (!r.ok) error = r.error ?? 'chyba';
  });
  return error;
}

/** Provozovna s vyplněnými fakturačními údaji a QR platbami (účet). */
function clinic(): ClinicState {
  let s = createBaseState('2026-01-01');
  s = run(s, updateSettings, { payments: { accountNumber: '19-2000145399/0800' } }, staff('2026-10-01T09:05')).state;
  return produce(s, (d) => {
    d.settings.clinicName = 'Fyzio Testovna';
    d.settings.business = {
      ...d.settings.business!,
      legalName: 'Testovna s.r.o.',
      legalForm: 'company',
      ico: '12345678',
      registryNote: 'Zapsaná v obchodním rejstříku vedeném Městským soudem v Praze, oddíl C, vložka 1',
      registeredAddress: { ...d.settings.business!.registeredAddress, street: 'Testovací 1', city: 'Praha', zip: '110 00' },
      phone: '+420 777 000 000',
      email: 'info@testovna.cz',
    };
    d.settings.features.cardPayments = false;
  });
}

const input = (s: ClinicState, patch: Partial<LegalInput> = {}): LegalInput => ({
  ...defaultLegalInput(s, 'https://bookacek.cz/testovna', '2026-12-01'),
  permit: { authority: 'Magistrát hl. m. Prahy', date: '1. 2. 2020', ref: 'MHMP 123/2020' },
  healthServices: 'fyzioterapii',
  tradeField: 'Masérské, rekondiční a regenerační služby',
  ...patch,
});

/** Věty storno pravidel tak, jak je klient vidí v aplikaci (Nastavení → „Jak podmínky uvidí klient“). */
function appClauses(s: ClinicState): Map<string, string> {
  const now = '2026-12-01T08:00';
  const start = combine(addDays('2026-12-01', 7), '09:00');
  const service = s.services.find((x) => x.active && x.kind === 'individual' && !x.newClientsOnly)!;
  const ev = evaluateCancellation(previewClinic(s, s.settings.policy), previewBooking({ service, start, createdAt: now, payment: 'onsite' }), now, 'client');
  const clauses = policyClauses({ policy: s.settings.policy, tiers: tiersFromEvaluation(ev, start), packageExcuses: s.packageTemplates.filter((t) => t.active).map((t) => t.excusesAllowed) });
  return new Map(clauses.map((c) => [c.id, plain(c.text)]));
}

describe('Právní texty podle nastavení', () => {
  it('s vyplněnými údaji nic nechybí a text projde kontrolou konceptu (jde uložit)', () => {
    const s = clinic();
    const r = generateLegalTexts(s, input(s, { health: 'both' }));
    expect(r.missing).toEqual([]);
    expect(legalDraftProblems(r.terms)).toEqual([]);
    expect(legalDraftProblems(r.privacy)).toEqual([]);
    expect(plain(r.terms)).toContain('**Testovna s.r.o.** (provozovna „Fyzio Testovna“), IČO 12345678, se sídlem Testovací 1, 110 00 Praha, zapsaná v obchodním rejstříku');
    expect(r.privacy).toContain('[info@testovna.cz](mailto:info@testovna.cz)');
  });

  it('storno pravidla jsou slovo od slova stejná jako v aplikaci', () => {
    const s = clinic();
    const r = generateLegalTexts(s, input(s));
    for (const id of ['free', 'late', 'noshow', 'group', 'excuse', 'block', 'package']) expect(plain(r.terms), id).toContain(appClauses(s).get(id)!);
    // po změně pravidel se změní i text
    const changed = produce(s, (d) => {
      d.settings.policy.freeCancelHours = 48;
      d.settings.policy.noShowFeePct = 50;
    });
    const r2 = generateLegalTexts(changed, input(changed));
    expect(plain(r2.terms)).toContain('zdarma nejpozději 48 hodin před jeho začátkem');
    expect(plain(r2.terms)).toContain('| Nedostavení bez zrušení | 50 % ceny');
  });

  it('platby, permanentky, kredit a čekací listina odpovídají nastavení', () => {
    const s = clinic();
    const g = generateLegalTexts(s, input(s));
    const r = { terms: plain(g.terms) };
    expect(r.terms).toContain(`Platba je splatná do ${s.settings.payments.qrDueHours} hodin od vystavení platebních údajů`);
    for (const t of s.packageTemplates.filter((x) => x.active)) {
      const row = r.terms.split('\n').find((l) => l.startsWith(`| ${t.name} |`));
      expect(row, t.name).toBeDefined();
      expect(row).toContain(plain(formatMoney(t.priceCzk)));
      expect(row).toContain(t.withdrawalAllowed === false ? 'ne – zdravotní služba' : 'ano');
    }
    for (const b of s.settings.creditBonus) expect(r.terms).toContain(`od ${plain(formatMoney(b.minTopup))}`);
    expect(r.terms).toContain(`až ${s.settings.waitlist.offerTo} čekajícím najednou`);
    expect(r.terms).toContain('nejméně 100 Kč a nejvýše 100 000 Kč');
  });

  it('odkazy na články vedou na správné články', () => {
    const s = clinic();
    const { terms } = generateLegalTexts(s, input(s));
    const heads = new Map([...terms.matchAll(/^## Článek (\d+) – (.+)$/gm)].map((m) => [Number(m[1]), m[2]]));
    expect([...heads.keys()]).toEqual(Array.from({ length: heads.size }, (_, i) => i + 1));
    const refs = [...terms.matchAll(/článk(?:em|u)? (\d+)|článek (\d+)/g)].map((m) => Number(m[1] ?? m[2]));
    expect(refs.length).toBeGreaterThan(3);
    for (const n of refs) expect(heads.has(n), `článek ${n}`).toBe(true);
    const excuse = [...heads].find(([, t]) => t.startsWith('Omluvenky'))![0];
    expect(terms).toContain(`(článek ${excuse})`);
  });

  it('vypnuté moduly z podmínek zmizí a číslování zůstane souvislé', () => {
    const s = produce(clinic(), (d) => {
      d.settings.modules = { groups: false, packages: false, credit: false, marketing: false };
      d.settings.waitlist.enabled = false;
      d.settings.payments.qrEnabled = false;
    });
    const r = generateLegalTexts(s, input(s, { health: 'n' }));
    expect(r.terms).not.toMatch(/## Článek \d+ – (Kredit|Permanentky|Skupinové lekce|Čekací listina)/);
    expect(r.terms).not.toContain('QR');
    expect(r.terms).not.toContain('Příloha 1');
    expect(r.terms).toContain('§ 1837 písm. j)');
    expect(r.terms).toContain('vrátíme vám platbu na bankovní účet');
    expect(r.privacy).not.toContain('obchodní sdělení');
    const nums = [...r.terms.matchAll(/^## Článek (\d+)/gm)].map((m) => Number(m[1]));
    expect(nums).toEqual(Array.from({ length: nums.length }, (_, i) => i + 1));
  });

  it('chybějící údaje zůstanou k doplnění a text nejde uložit', () => {
    const s = produce(clinic(), (d) => {
      d.settings.business!.ico = '';
      d.settings.business!.phone = '';
    });
    const r = generateLegalTexts(s, input(s, { permit: { authority: '', date: '', ref: '' } }));
    expect(r.missing).toEqual(expect.arrayContaining(['IČO', 'telefon', 'úřad, který vydal oprávnění k poskytování zdravotních služeb']));
    expect(r.terms).toContain('[DOPLŇTE IČO]');
    expect(legalDraftProblems(r.terms).join(' ')).toMatch(/nevyplněné údaje/);
  });

  it('upozorní na rozpor: nezdravotní služby a permanentka bez odstoupení', () => {
    const s = clinic();
    const r = generateLegalTexts(s, input(s, { health: 'n' }));
    expect(r.warnings.join(' ')).toMatch(/vypnuté odstoupení/);
  });

  it('pozná, že uložené podmínky už neodpovídají nastavení', () => {
    const s = clinic();
    const { terms } = generateLegalTexts(s, input(s));
    expect(legalOutdated(s, terms, '2026-12-01')).toEqual([]);
    const storno = produce(s, (d) => {
      d.settings.policy.freeCancelHours = 48;
    });
    expect(legalOutdated(storno, terms, '2026-12-01')).toContain('storno pravidla');
    const price = produce(s, (d) => {
      d.packageTemplates[0].priceCzk += 100;
    });
    expect(legalOutdated(price, terms, '2026-12-01')).toEqual(['nabídka permanentek']);
    const noCredit = produce(s, (d) => {
      d.settings.modules.credit = false;
    });
    expect(legalOutdated(noCredit, terms, '2026-12-01')).toContain('kredit');
    expect(legalOutdated(storno, '# Naše podmínky\n\nRučně psaný text.', '2026-12-01')).toEqual([]);
  });
});

describe('Vrácení zůstatku klientovi', () => {
  function withClient(): { s: ClinicState; clientId: string } {
    const s = clinic();
    const c = run(s, createClient, { firstName: 'Eva', lastName: 'Testová', email: 'eva@example.com', phone: '', consents: { gdpr: true, health: false, marketingEmail: false, sms: false } }, staff('2026-10-01T09:00'));
    return { s: c.state, clientId: c.value as unknown as string };
  }

  it('vrátí zůstatek bez bonusu a zapíše vrácenou platbu', () => {
    let { s, clientId } = withClient();
    s = run(s, topUpCredit, { clientId, amount: 5000, method: 'cash' }, staff('2026-11-01T10:00')).state;
    expect(clientCredit(s, clientId)).toBe(5500);
    expect(creditPayoutSuggestion(s, clientId)).toEqual({ balance: 5500, bonuses: 500, suggested: 5000 });
    expect(tryRun(s, payOutCredit, { clientId, amount: 6000, method: 'transfer' }, staff('2026-11-02T10:00'))).toMatch(/nejvýše zůstatek/);
    expect(tryRun(s, payOutCredit, { clientId, amount: 100, method: 'transfer' }, asClient('2026-11-02T10:00', clientId))).toMatch(/personál/);
    s = run(s, payOutCredit, { clientId, amount: 5000, method: 'transfer', note: 'Na žádost klientky' }, staff('2026-11-02T10:00')).state;
    expect(clientCredit(s, clientId)).toBe(500);
    expect(s.ledger.at(-1)).toMatchObject({ kind: 'payout', amount: -5000, method: 'transfer' });
    expect(s.payments.at(-1)).toMatchObject({ amount: -5000, method: 'transfer', purpose: 'credit_topup' });
    expect(s.audit.at(-1)?.action).toBe('Vrácení zůstatku');
  });

  it('bez kreditu: zaplacený a zrušený termín se nevrací „na kredit“, ale k vyplacení', () => {
    let { s, clientId } = withClient();
    s = produce(s, (d) => {
      d.settings.modules.credit = false;
    });
    const b = run(s, createBooking, { clientId, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-11T09:00', payment: { method: 'qr' } }, asClient('2026-11-04T10:00', clientId));
    s = run(b.state, confirmPaymentRequest, { requestId: b.state.paymentRequests[0].id }, staff('2026-11-04T12:00')).state;
    const c = run(s, cancelBooking, { bookingId: b.value, option: 'free' }, asClient('2026-11-05T10:00', clientId));
    expect(plain((c.value as unknown as { message: string }).message)).toBe('Zaplacených 1 190 Kč vám vrátíme.');
    s = c.state;
    expect(clientCredit(s, clientId)).toBe(1190);
    expect(s.messages.at(-1)?.body ?? '').not.toContain('na kredit');
    s = run(s, payOutCredit, { clientId, amount: 1190, method: 'transfer' }, staff('2026-11-06T09:00')).state;
    expect(clientCredit(s, clientId)).toBe(0);
  });

  it('platba za zrušený termín jde klientovi celá, bez bonusu za dobití', () => {
    let { s, clientId } = withClient();
    s = produce(s, (d) => {
      d.settings.creditBonus = [{ minTopup: 1000, pct: 10 }];
    });
    const b = run(s, createBooking, { clientId, serviceId: 's_fyzio45', therapistId: 't_mala', start: '2026-11-11T09:00', payment: { method: 'qr' } }, asClient('2026-11-04T10:00', clientId));
    const reqId = b.state.paymentRequests[0].id;
    // klientka termín zruší, peníze ale stejně pošle a recepce je potvrdí
    s = run(b.state, cancelBooking, { bookingId: b.value, option: 'free' }, asClient('2026-11-05T10:00', clientId)).state;
    s = produce(s, (d) => {
      d.paymentRequests[0].status = 'pending';
    });
    const r = run(s, confirmPaymentRequest, { requestId: reqId }, staff('2026-11-05T12:00'));
    expect((r.value as unknown as { message: string }).message).toContain('připsaná na kredit');
    expect(clientCredit(r.state, clientId)).toBe(1190);
    expect(r.state.ledger.some((e) => e.kind === 'bonus')).toBe(false);
  });
});
