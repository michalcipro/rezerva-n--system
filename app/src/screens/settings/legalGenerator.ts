import type { ClinicState, LocalDate, PackageTemplate } from '../../domain/types';
import { formatAddress, normalizeIco } from '../../engine/business';
import { cardPaymentsOn } from '../../engine/commands';
import { formatDate, formatMoney, formatNumber, formatPercent } from '../../engine/format';
import { moduleOn } from '../../engine/modules';
import { evaluateCancellation } from '../../engine/policy';
import { qrReady } from '../../engine/qr';
import { termsOf } from '../../engine/terms';
import { addDays, combine } from '../../engine/time';
import { daysGenitive, fallbackService, hoursText, policyClauses, previewBooking, previewClinic, tiersFromEvaluation } from './helpers';

/**
 * Obchodní podmínky a informace o zpracování osobních údajů provozovny, sestavené z jejího nastavení.
 * Vychází z návrhů v app/docs/legal (obchodni-podminky.md, zasady-ochrany-osobnich-udaju.md), jen bez poznámek
 * pro advokáta a s hodnotami, které aplikace skutečně používá. Storno pravidla tvoří stejná funkce jako náhled
 * „Jak podmínky uvidí klient“ v Nastavení, takže text v podmínkách a v aplikaci je vždy stejný. Dál jsou tu
 * omluvenky, splatnost QR platby, čekací listina, připomínky, moduly, nabídka permanentek a bonusy za dobití.
 * Co aplikace nezná (oprávnění k zdravotním službám, obor živnosti, chybějící fakturační údaje), zůstane jako
 * [DOPLŇTE …]. Takový text nejde uložit, dokud se nedoplní.
 */

export type HealthMode = 'z' | 'n' | 'both';

export interface LegalInput {
  /** z = zdravotní služby (fyzioterapie), n = nezdravotní (masáže, fitness, kosmetika), both = obojí. */
  health: HealthMode;
  /** Oprávnění k poskytování zdravotních služeb – kdo ho vydal, kdy a pod jakým č. j. */
  permit: { authority: string; date: string; ref: string };
  /** Které služby jsou zdravotní (jen při „obojí“), např. „fyzioterapii a rázovou vlnu“. */
  healthServices: string;
  /** Obor živnosti (nezdravotní služby), např. „Masérské, rekondiční a regenerační služby“. */
  tradeField: string;
  /** Nevyčerpané vstupy po skončení platnosti: hodnota na žádost zpět (doporučeno), nebo propadají. */
  unusedEntries: 'refund' | 'forfeit';
  version: string;
  effective: LocalDate;
  /** Adresa klientského portálu (https://…/slug). */
  portalUrl: string;
}

export interface LegalDraft {
  terms: string;
  privacy: string;
  /** Co ještě doplnit (v textu jako [DOPLŇTE …]). */
  missing: string[];
  /** Rozpory mezi nastavením a tím, co podmínky musí říkat. */
  warnings: string[];
}

const OPERATOR =
  '**Open tennis group s.r.o.**, IČO 04153235, se sídlem Majerského 2047/1, Chodov, 149 00 Praha 4, zapsaná v obchodním rejstříku vedeném Městským soudem v Praze, oddíl C, vložka 243336';

/** Výchozí volby podle oboru, ze kterého provozovna vznikla. */
export function defaultLegalInput(s: ClinicState, portalUrl: string, today: LocalDate): LegalInput {
  // zdravotní služby prozradí obor, klinické poznámky nebo permanentka bez odstoupení (§ 1840 OZ);
  // permanentky, od kterých jde odstoupit (masáže, tréninky), znamenají i nezdravotní služby
  const active = s.packageTemplates.filter((t) => t.active);
  const leisure = active.some((t) => t.withdrawalAllowed !== false);
  const health = s.settings.preset === 'fyzio' || !!s.settings.features?.clinicalNotes || active.some((t) => t.withdrawalAllowed === false);
  return {
    health: health ? (leisure ? 'both' : 'z') : 'n',
    permit: { authority: '', date: '', ref: '' },
    healthServices: '',
    tradeField: '',
    unusedEntries: 'refund',
    version: '1.0',
    effective: today,
    portalUrl,
  };
}

const days = (n: number): string => `${formatNumber(n)} ${n === 1 ? 'den' : n >= 2 && n <= 4 ? 'dny' : 'dní'}`;
const minutesText = (min: number): string => (min % 60 === 0 ? hoursText(min / 60) : `${formatNumber(min)} minut`);
const link = (url: string): string => `[${url.replace(/^https:\/\//, '').replace(/\/$/, '')}](${url})`;
const mail = (addr: string): string => (/^[^\s@[\]]+@[^\s@[\]]+$/.test(addr) ? `[${addr}](mailto:${addr})` : addr);
const lowerFirst = (t: string): string => t.replace(/^\p{Lu}/u, (c) => c.toLocaleLowerCase('cs'));
const upperFirst = (t: string): string => t.replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase('cs'));
/** „a, b nebo c“ */
const orList = (items: readonly string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} nebo ${items[items.length - 1]}`);

/** Storno pravidla individuálního termínu – přesně podle enginu (stejně jako „Jak podmínky uvidí klient“). */
function stornoClauses(s: ClinicState, effective: LocalDate): ReturnType<typeof policyClauses> {
  const now = combine(effective, '08:00');
  const start = combine(addDays(effective, 7), '09:00');
  const individual =
    s.services
      .filter((x) => x.active && x.kind === 'individual')
      .sort((a, b) => Number(a.newClientsOnly) - Number(b.newClientsOnly) || a.order - b.order)[0] ?? fallbackService('individual');
  const policy = s.settings.policy;
  const ev = evaluateCancellation(previewClinic(s, policy), previewBooking({ service: individual, start, createdAt: now, payment: 'onsite' }), now, 'client');
  return policyClauses({
    policy,
    tiers: tiersFromEvaluation(ev, start),
    packageExcuses: moduleOn(s, 'packages') ? s.packageTemplates.filter((t) => t.active).map((t) => t.excusesAllowed) : [],
  });
}

function packageTable(templates: readonly PackageTemplate[], s: ClinicState, online: boolean): string {
  const names = (ids: readonly string[]): string => {
    const list = ids.map((id) => s.services.find((x) => x.id === id)?.name).filter((v): v is string => !!v);
    return list.length ? list.join(', ') : 'služby podle ceníku';
  };
  const head = ['Permanentka', 'Vstupy', 'Na služby', 'Cena', 'Platnost od nákupu', 'Omluvenky'];
  if (online) head.push('Odstoupení do 14 dnů (nákup online)');
  const rows = templates.map((t) => {
    const cells = [t.name, formatNumber(t.entries), names(t.serviceIds), formatMoney(t.priceCzk), days(t.validityDays), formatNumber(t.excusesAllowed)];
    if (online) cells.push(t.withdrawalAllowed === false ? 'ne – zdravotní služba' : 'ano');
    return `| ${cells.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`;
  });
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows].join('\n');
}

/** Pomocník pro články a body: čísla bodů se počítají sama, článek se vybírá podle id (odkazy sedí vždy). */
function articles(ids: readonly string[]) {
  const out: string[] = [];
  let a = 0;
  let k = 0;
  const num = (id: string): number => ids.indexOf(id) + 1;
  return {
    out,
    num,
    head(id: string, title: string): void {
      a = num(id);
      k = 0;
      out.push(`## Článek ${a} – ${title}`);
    },
    p(text: string): void {
      if (!text.trim()) return;
      k++;
      out.push(`${a}.${k} ${text.trim()}`);
    },
    raw(text: string): void {
      if (text.trim()) out.push(text.trim());
    },
  };
}

export function generateLegalTexts(s: ClinicState, input: LegalInput): LegalDraft {
  const st = s.settings;
  const b = st.business;
  const words = termsOf(s);
  const missing: string[] = [];
  const warnings: string[] = [];
  const need = (value: string | undefined, label: string): string => {
    const v = (value ?? '').trim();
    if (v) return v;
    if (!missing.includes(label)) missing.push(label);
    return `[DOPLŇTE ${label.toLocaleUpperCase('cs')}]`;
  };

  /* ---------- údaje provozovny ---------- */
  const company = b?.legalForm === 'company';
  const legalName = need(b?.legalName, company ? 'obchodní firmu' : 'jméno a příjmení podnikatele');
  const ico = b?.ico?.trim() ? normalizeIco(b.ico) : need('', 'IČO');
  const seat = need(formatAddress(b?.registeredAddress), company ? 'sídlo' : 'místo podnikání');
  const place = formatAddress(b?.placeAddress) || seat;
  const email = need(b?.email?.trim() || st.senderEmail, 'kontaktní e-mail');
  const phone = need(b?.phone, 'telefon');
  const web = b?.web?.trim() || input.portalUrl;
  const webUrl = /^https?:\/\//i.test(web) ? web : `https://${web}`;
  const registry = b?.registryNote?.trim() ? `, ${lowerFirst(b.registryNote.trim().replace(/\.$/, ''))}` : company ? `, ${need('', 'zápis v obchodním rejstříku')}` : '';
  const brandName = st.clinicName.trim();
  const brand = brandName && brandName !== legalName ? ` (provozovna „${brandName}“)` : '';
  const title = brandName || legalName;

  /* ---------- co provozovna používá ---------- */
  const z = input.health === 'z' || input.health === 'both';
  const n = input.health === 'n' || input.health === 'both';
  const groups = moduleOn(s, 'groups');
  const packages = moduleOn(s, 'packages');
  const credit = moduleOn(s, 'credit');
  const marketing = moduleOn(s, 'marketing');
  const policy = st.policy;
  const x = policy.excuses;
  const qrOn = qrReady(st.payments);
  const cardOn = cardPaymentsOn(s);
  const onlineBuy = qrOn || cardOn;
  const waitlist = st.waitlist.enabled;
  const reminders = st.reminders.enabled;
  const clinical = st.features?.clinicalNotes === true;
  const effective = formatDate(input.effective);
  const clauses = stornoClauses(s, input.effective);
  const clause = (id: string): string => clauses.find((c) => c.id === id)?.text ?? '';
  const free = policy.freeCancelHours;
  const templates = packages ? s.packageTemplates.filter((t) => t.active).sort((a, c) => a.order - c.order) : [];
  const bonus = [...(st.creditBonus ?? [])].filter((r) => r.pct > 0).sort((a, c) => a.minTopup - c.minTopup);
  const pkgWithdraw = packages && onlineBuy && (templates.length === 0 || templates.some((t) => t.withdrawalAllowed !== false));
  const pkgNoWithdraw = packages && onlineBuy && templates.some((t) => t.withdrawalAllowed === false);
  const creditOnline = credit && onlineBuy;
  const withdrawRight = pkgWithdraw || creditOnline;
  const authority = input.permit.authority.trim();
  const staff = words.staff.nom;

  if (input.health === 'n' && pkgNoWithdraw)
    warnings.push(
      'Některá permanentka má vypnuté odstoupení od smlouvy, ale služby jste označili jako nezdravotní. Od permanentky koupené online může spotřebitel odstoupit do 14 dnů – zapněte odstoupení v nastavení permanentky.',
    );
  if (input.health === 'z' && packages && onlineBuy && templates.some((t) => t.withdrawalAllowed !== false))
    warnings.push(
      `Permanentky ${templates
        .filter((t) => t.withdrawalAllowed !== false)
        .map((t) => `„${t.name}“`)
        .join(', ')} mají zapnuté odstoupení do 14 dnů. Jsou-li to nezdravotní služby (masáže, tréninky), zvolte „Zdravotní i nezdravotní“; jinak odstoupení v nastavení permanentky vypněte.`,
    );
  if (z && marketing) warnings.push('V kampaních nevybírejte příjemce podle zdravotních služeb, které využívají – informace o zpracování údajů to slibuje.');
  if (clinical && !z) warnings.push('Klinické poznámky jsou zapnuté, ale služby jste označili jako nezdravotní. Zdravotní údaje do systému zapisujte jen se souhlasem klienta, nebo poznámky vypněte.');
  if (creditOnline)
    warnings.push(
      'Kredit lze dobít online, portál ale u kreditu nemá tlačítko pro odstoupení (u permanentek ho má). Odstoupení od dobití vyřiďte do 14 dnů ručně – tlačítkem Vrátit peníze v kartě klienta.',
    );

  /* =========================== OBCHODNÍ PODMÍNKY =========================== */
  const ids = [
    'who',
    'account',
    'booking',
    'payments',
    credit && 'credit',
    packages && 'packages',
    'cancel',
    x.enabled && 'excuse',
    'noshow',
    groups && 'groups',
    waitlist && 'waitlist',
    'clinic',
    'messages',
    'withdraw',
    'complaints',
    'adr',
    'final',
  ].filter((v): v is string => !!v);
  const t = articles(ids);
  const art = t.num;

  t.raw(`# Obchodní podmínky – ${title}`);
  t.raw(`Verze ${input.version} · účinné od ${effective}`);
  t.raw('## Nejdůležitější pravidla v kostce');
  const summary: [string, string][] = [
    [
      'Zrušení nebo přesun zdarma',
      (free > 0 ? `nejpozději ${hoursText(free)} před začátkem` : 'kdykoli před začátkem') +
        (groups ? (policy.groupCancelHours > 0 ? `; u skupinových lekcí ${hoursText(policy.groupCancelHours)} předem` : '; u skupinových lekcí kdykoli před začátkem') : ''),
    ],
  ];
  const late = clause('late').replace(/^Při pozdějším zrušení účtujeme storno poplatek: /, '').replace(/\.$/, '');
  if (late) summary.push(['Pozdní zrušení', late]);
  summary.push(['Nedostavení bez zrušení', (policy.noShowFeePct > 0 ? `${formatPercent(policy.noShowFeePct)} ceny` : 'bez poplatku') + (packages ? '; u permanentky propadá vstup' : '')]);
  if (x.enabled)
    summary.push([
      'Omluvenka (nemoc, nečekaná překážka)',
      `bez poplatku, ${x.deadlineHoursBefore > 0 ? `nejpozději ${hoursText(x.deadlineHoursBefore)} před začátkem` : 'až do začátku termínu'}; za předplacený termín náhradní do ${daysGenitive(x.makeupDays)} (článek ${art('excuse')})`,
    ]);
  summary.push(['Termín zrušíme my', `vždy bez poplatku; zaplacenou cenu${packages ? ' nebo vstup' : ''} vrátíme v plné výši`]);
  if (reminders) summary.push(['Připomínka termínu', `e-mailem zhruba ${hoursText(st.reminders.hoursBefore)} předem – za dodržení termínu ale odpovídáte vy`]);
  const wSummary = ['u rezervace konkrétního termínu se neuplatní'];
  if (pkgWithdraw) wSummary.push(`u permanentek koupených online ano${pkgNoWithdraw ? ' (kromě permanentek na zdravotní služby)' : ''}`);
  if (creditOnline) wSummary.push('u kreditu dobitého online ano');
  summary.push(['Odstoupení od smlouvy do 14 dnů', `${wSummary.join('; ')} (článek ${art('withdraw')})`]);
  t.raw(['| Situace | Pravidlo |', '|---|---|', ...summary.map(([a, c]) => `| ${a} | ${c} |`)].join('\n'));

  // Kdo je kdo
  t.head('who', 'Kdo je kdo');
  t.p(
    `Služby poskytuje **${legalName}**${brand}, IČO ${ico}, ${company ? 'se sídlem' : 's místem podnikání'} ${seat}${registry} (dále „Provozovna“ nebo „my“). Kontakt: e-mail ${mail(email)}, telefon ${phone}, web ${link(webUrl)}. Služby poskytujeme na adrese ${place}.`,
  );
  const permits: string[] = [];
  if (z) {
    const which = input.health === 'both' ? need(input.healthServices, 'které služby jsou zdravotní') : 'fyzioterapii a další zdravotní služby';
    permits.push(
      `${upperFirst(which)} poskytujeme jako poskytovatel zdravotních služeb na základě oprávnění, které vydal ${need(authority, 'úřad, který vydal oprávnění k poskytování zdravotních služeb')} dne ${need(input.permit.date, 'datum vydání oprávnění')} pod č. j. ${need(input.permit.ref, 'číslo jednací oprávnění')}.`,
    );
  }
  if (n)
    permits.push(
      `${z ? 'Ostatní služby' : 'Služby'} poskytujeme na základě živnostenského oprávnění (${need(input.tradeField, 'obor živnosti')}). Nejde o zdravotní služby a nenahrazují péči lékaře ani fyzioterapeuta.`,
    );
  t.p(permits.join(' '));
  t.p(
    `**Klientem** je osoba, která si u nás rezervuje službu${packages ? ', kupuje permanentku' : ''}${credit ? ' nebo dobíjí kredit' : ''} (dále „Klient“ nebo „vy“). Za Klienta mladšího 18 let rezervuje a jedná jeho zákonný zástupce.`,
  );
  t.p(
    `Rezervační systém – webovou aplikaci a klientský portál (dále „Platforma“) – pro nás technicky zajišťuje ${OPERATOR} (provozovatel Platformy). Smlouvu o službách uzavíráte s námi, ne s provozovatelem Platformy. Provozovatel Platformy zpracovává osobní údaje jen podle našich pokynů, jako náš zpracovatel.`,
  );
  t.p(
    `Tyto obchodní podmínky (dále „podmínky“) upravují rezervace a poskytování služeb${packages ? ', nákup permanentek' : ''}${credit ? ' a dobíjení kreditu' : ''} online i na recepci. Aktuální nabídku a ceny najdete v klientském portálu na ${link(input.portalUrl)}. Jak zpracováváme osobní údaje, popisuje samostatný dokument Informace o zpracování osobních údajů.`,
  );
  t.p(
    `**Pracovník** je ${staff} nebo jiná osoba, která za nás službu poskytuje. **Termín (rezervace)** je sjednané datum a čas konkrétní služby u konkrétního Pracovníka${groups ? ' nebo místo na konkrétní skupinové lekci' : ''}. **Bezplatná lhůta** je doba, do kdy můžete termín zrušit nebo přesunout zdarma.`,
  );

  // Účet
  t.head('account', 'Klientský účet');
  t.p('Pro online rezervace si založíte klientský účet. Uvádějte pravdivé a aktuální údaje, zejména e-mail a telefon – posíláme na ně potvrzení a připomínky.');
  t.p('Účet je osobní. Přihlašovací údaje nikomu nesdělujte. Pokud máte podezření, že účet zneužil někdo jiný, dejte nám hned vědět.');
  t.p('Účet je zdarma a jeho založení vás k ničemu nezavazuje. O jeho zrušení nás můžete kdykoli požádat. Údaje, které musíme ze zákona uchovat, si ponecháme jen po stanovenou dobu (viz Informace o zpracování osobních údajů).');

  // Rezervace
  t.head('booking', 'Jak funguje rezervace');
  t.p(`Rezervovat můžete online v klientském portálu na ${link(input.portalUrl)}, osobně na recepci nebo telefonicky na čísle ${phone}.`);
  t.p(
    `Při online rezervaci vyberete službu, Pracovníka${st.bookingRules.allowAnyTherapist ? ' (nebo kohokoli z týmu)' : ''} a volný čas, zvolíte způsob platby a zkontrolujete shrnutí: službu, datum a čas, cenu, způsob platby a storno podmínky právě tohoto termínu. Potvrdíte souhlas se storno podmínkami a s těmito podmínkami a rezervaci odešlete tlačítkem „Závazně rezervovat s povinností platby“${qrOn ? ' (při platbě předem „Závazně rezervovat a zaplatit QR“)' : ''}.`,
  );
  t.p('Smlouva o poskytnutí služby je uzavřena, jakmile systém rezervaci potvrdí. Potvrzení uvidíte na obrazovce a pošleme vám ho e-mailem. Rezervaci na recepci nebo po telefonu vám potvrdíme e-mailem i se storno podmínkami. Smlouvu uzavíráme v češtině.');
  t.p(
    `Online lze rezervovat ${st.bookingRules.minNoticeMin > 0 ? `nejpozději ${minutesText(st.bookingRules.minNoticeMin)} před začátkem` : 'až do začátku termínu'} a nejvýše ${days(st.bookingRules.horizonDays)} dopředu. Najednou můžete mít nejvýše ${formatNumber(st.bookingRules.maxUpcomingPerClient)} nadcházejících rezervací. Některé služby jsou určeny jen novým Klientům nebo je lze rezervovat jen přes recepci.`,
  );
  t.p(`Cena se řídí ceníkem platným v okamžiku rezervace; potvrzením rezervace se cena termínu už nemění. Ceny uvádíme v Kč${b?.vatPayer ? ' včetně DPH' : ' – nejsme plátci DPH'}.`);
  t.p(
    `Rezervace je závazná od potvrzení. Pokud si termín rezervujete později než ${free > 0 ? hoursText(free) : 'těsně'} před začátkem${groups && policy.groupCancelHours > 0 ? ` (u skupinových lekcí ${hoursText(policy.groupCancelHours)})` : ''}, bezplatná lhůta už uplynula a pro případné zrušení rovnou platí storno pravidla. Systém vás na to před potvrzením upozorní.`,
  );
  t.p(
    `**Zdraví a bezpečnost.** Před první návštěvou a při každé změně nám řekněte o zdravotních omezeních, která mohou službu ovlivnit (např. těhotenství, čerstvý úraz, operace). Pracovník může službu upravit, nebo ji odmítnout, pokud by pro vás byla riziková – v takovém případě neúčtujeme žádný poplatek a zaplacenou cenu vrátíme.${n && !z ? ' Naše služby nejsou zdravotní péčí; máte-li zdravotní potíže, poraďte se nejprve s lékařem.' : ''}`,
  );

  // Platby
  t.head('payments', 'Ceny a platby');
  const ways = ['na místě v provozovně'];
  if (qrOn) ways.push('předem QR platbou (bankovním převodem)');
  if (cardOn) ways.push('online platební kartou');
  if (credit) ways.push('z kreditu');
  if (packages) ways.push('vstupem z permanentky');
  t.p(`Za služby můžete platit ${orList(ways)}.${x.enabled ? ` Za omluvený předplacený termín získáte náhradní termín (článek ${art('excuse')}).` : ''}`);
  if (qrOn) {
    t.p(
      `**QR platba.** Když zvolíte QR platbu, ukážeme vám QR kód a platební údaje: číslo účtu, částku, variabilní symbol a zprávu pro příjemce (vaše jméno a příjmení). Platba je splatná do ${hoursText(st.payments.qrDueHours)} od vystavení platebních údajů, nejpozději však do začátku termínu. Zaplaceno je, jakmile peníze dorazí na náš účet a přiřadíme je k vaší rezervaci podle variabilního symbolu nebo podle vašeho jména ve zprávě pro příjemce. Platíte-li převodem bez QR kódu, napište do zprávy pro příjemce své jméno a příjmení. Po přijetí platby vám pošleme potvrzení e-mailem.`,
    );
    t.p('Pokud platba do splatnosti nedorazí, rezervace zůstává platná a cenu zaplatíte na místě. Storno pravidla platí pro zaplacenou i nezaplacenou rezervaci stejně.');
    if (packages || credit) t.p(`${packages && credit ? 'Permanentka nebo kredit zaplacené' : packages ? 'Permanentka zaplacená' : 'Kredit zaplacený'} QR platbou ${packages && credit ? 'začnou' : 'začne'} platit po připsání platby na náš účet.`);
    t.p(
      credit
        ? 'Platbu, kterou nelze k ničemu přiřadit (např. přeplatek nebo platbu za termín, který se mezitím zrušil), vám připíšeme na kredit. Pokud o to požádáte, vrátíme ji na váš bankovní účet.'
        : 'Platbu, kterou nelze k ničemu přiřadit (např. přeplatek nebo platbu za termín, který se mezitím zrušil), vám vrátíme na bankovní účet do 14 dnů.',
    );
  }
  t.p(
    credit
      ? 'Pokud zaplatíte termín, který mezitím zrušíte v bezplatné lhůtě nebo který zrušíme my, připíšeme vám platbu na kredit. Pokud o to požádáte, vrátíme ji místo toho na váš bankovní účet do 14 dnů.'
      : 'Pokud zaplatíte termín, který mezitím zrušíte v bezplatné lhůtě nebo který zrušíme my, vrátíme vám platbu na bankovní účet (nebo jinak podle dohody) do 14 dnů.',
  );
  t.p(
    `**Poplatky.** Storno poplatek a poplatek za nedostavení jsou splatné do 14 dnů od chvíle, kdy vám o nich pošleme zprávu.${credit ? ' Pokud máte na kreditu dost peněz, uhradíme poplatek automaticky z kreditu (započteme ho) a pošleme vám o tom zprávu.' : ''} Jinak ho zaplatíte na recepci${qrOn ? ' nebo QR platbou' : ''}.`,
  );
  t.p('Doklad o zaplacení vám vystavíme podle platných předpisů.');

  // Kredit
  if (credit) {
    t.head('credit', 'Kredit');
    t.p(`Kredit je předplacená částka na vašem klientském účtu, ze které platíte naše služby${packages ? ' a permanentky' : ''}. Kredit nelze převést na jinou osobu a nelze ho použít mimo naši provozovnu.`);
    t.p(
      `Kredit dobijete na recepci${onlineBuy ? ` nebo v klientském portálu (${[qrOn && 'QR platbou', cardOn && 'platební kartou'].filter(Boolean).join(' nebo ')})` : ''}, jednorázově nejméně ${formatMoney(100)} a nejvýše ${formatMoney(100000)}.`,
    );
    if (bonus.length)
      t.p(
        `**Bonus za dobití.** Při jednorázovém dobití ${bonus.map((r, i) => `od ${formatMoney(r.minTopup)} ${i === 0 ? 'vám připíšeme bonus' : 'bonus'} ${formatPercent(r.pct)}`).join(', ')} z dobité částky. Bonus je sleva na naše služby, nelze ho vyplatit v penězích.`,
      );
    t.p('Kredit nemá omezenou platnost.');
    t.p(`**Vrácení kreditu.** Nevyčerpaný kredit vám na požádání kdykoli vrátíme na bankovní účet, a to do 14 dnů.${bonus.length ? ' Vrátíme zůstatek snížený o bonusy, které vám byly připsány.' : ''} Stejně postupujeme při zrušení klientského účtu.`);
  }

  // Permanentky
  if (packages) {
    t.head('packages', 'Permanentky');
    t.p('Permanentka obsahuje určitý počet vstupů na vyjmenované služby, má cenu a dobu platnosti. Aktuální nabídka:');
    t.raw(templates.length ? packageTable(templates, s, onlineBuy) : 'Aktuální nabídku permanentek najdete v klientském portálu.');
    t.p('Platnost běží ode dne nákupu a končí uplynutím posledního dne platnosti. Z permanentky lze čerpat jen na termíny, které proběhnou v době platnosti. Permanentka je osobní a nepřenosná.');
    t.p(
      `Rezervací se vstup zablokuje, absolvováním termínu se vyčerpá. Při zrušení v bezplatné lhůtě se vstup vrací. ${clause('package')} Při nedostavení vstup propadá.${x.enabled ? ` Při omluvence se vstup nevyčerpá – využijete ho na náhradní termín (článek ${art('excuse')}).` : ''} Hodnota jednoho vstupu je cena permanentky vydělená počtem vstupů.`,
    );
    t.p('**Prodloužení.** Pokud nemůžete permanentku čerpat ze závažného důvodu (např. nemoc, úraz, hospitalizace), prodloužíme vám na žádost platnost o dobu, po kterou jste ji čerpat nemohli. Požádejte nás nejpozději do konce platnosti.');
    t.p(
      `Zhruba 14 dní před koncem platnosti vás e-mailem upozorníme, kolik vstupů vám zbývá. ${
        input.unusedEntries === 'refund'
          ? `Pokud nás do 30 dnů po skončení platnosti požádáte, ${credit ? 'připíšeme vám hodnotu nevyčerpaných vstupů na kredit' : 'vrátíme vám hodnotu nevyčerpaných vstupů'}.`
          : 'Vstupy, které nevyčerpáte do konce platnosti (včetně případného prodloužení), propadají bez náhrady.'
      }`,
    );
    t.p(`O předčasné ukončení permanentky nás můžete kdykoli požádat; hodnotu nevyčerpaných vstupů vám vrátíme ${credit ? 'na kredit, nebo na požádání na bankovní účet' : 'na bankovní účet'} do 14 dnů.`);
  }

  // Zrušení a přesun
  t.head('cancel', 'Zrušení a přesun termínu');
  t.p(
    `Termín zrušíte nebo přesunete v klientském portálu v sekci „Moje termíny“ (nepřetržitě), telefonicky na čísle ${phone}, e-mailem na ${mail(email)} nebo osobně na recepci. Rozhodující je okamžik, kdy zrušení zaznamená rezervační systém, nebo kdy nám prokazatelně dojde vaše zpráva. Zrušení vám vždy potvrdíme e-mailem.`,
  );
  t.p(`${clause('free')} ${credit ? 'Zaplacenou cenu vám připíšeme na kredit' : 'Zaplacenou cenu vám vrátíme'}${packages ? ', vstup se vrátí na permanentku' : ''}.`);
  if (late) {
    t.p(`${clause('late')} U zaplaceného termínu poplatek odečteme ze zaplacené částky a zbytek vám ${credit ? 'vrátíme na kredit' : 'vrátíme'}. Poplatek nikdy nepřesáhne cenu rezervované služby.`);
    t.p(clause('grace'));
  }
  t.p(
    x.enabled
      ? `Po uplynutí bezplatné lhůty lze termín v portálu přesunout jen s omluvenkou: původní termín se omluví a nový se zarezervuje jako náhradní (článek ${art('excuse')}).`
      : 'Po uplynutí bezplatné lhůty termín nelze přesunout – můžete ho zrušit podle storno pravidel a zarezervovat si nový.',
  );
  t.p('V odůvodněných případech (hospitalizace, náhlé onemocnění nebo úraz, nehoda, úmrtí v rodině) poplatek promineme – napište nám nebo zavolejte.');

  // Omluvenky
  if (x.enabled) {
    t.head('excuse', 'Omluvenky a náhradní termíny');
    t.p(clause('excuse'));
    t.p(
      `Omluvenka ruší storno poplatek. Byl-li termín předplacený (${[packages && 'z permanentky', credit && 'kreditem', qrOn && 'QR platbou', cardOn && 'kartou online'].filter(Boolean).join(', ') || 'zaplacený předem'}), získáte náhradní termín; lhůta pro něj běží ode dne původního termínu. Nebyl-li termín předplacený, zruší se bez poplatku a nový si zarezervujete běžně.`,
    );
    t.p('Náhradní termín se řídí stejnými storno pravidly, jen ho už nelze znovu omluvit. Zhruba 4 dny před koncem lhůty vám nevyčerpanou náhradu připomeneme e-mailem. Pokud náhradu do konce lhůty nevyčerpáte, nárok zaniká.');
  }

  // Nedostavení
  t.head('noshow', 'Nedostavení');
  t.p(`${clause('noshow')} Pošleme vám o tom zprávu.${credit ? ' Poplatek uhradíme z kreditu, pokud na něm máte dost peněz.' : ''} Pokud se stalo něco vážného, ozvěte se – poplatek můžeme prominout.`);
  t.p(clause('block'));

  // Skupinové lekce
  if (groups) {
    t.head('groups', 'Skupinové lekce');
    t.p(`Rozvrh lekcí a volná místa vidíte v portálu. Kapacita lekce je omezená; rezervací si zajistíte místo. ${clause('group')}`);
    t.p(`Lekci můžeme zrušit, např. při nemoci lektora. Dáme vám vědět co nejdříve e-mailem a ${packages ? 'vstup nebo ' : ''}platbu vrátíme v plné výši.`);
  }

  // Čekací listina
  if (waitlist) {
    t.head('waitlist', 'Čekací listina');
    t.p(`Pokud je termín${groups ? ' nebo lekce' : ''} obsazený, můžete se zapsat na čekací listinu. Zápis je zdarma, nezávazný a kdykoli ho zrušíte.`);
    t.p(
      `Když se místo uvolní, pošleme nabídku e-mailem ${st.waitlist.offerTo > 1 ? `až ${formatNumber(st.waitlist.offerTo)} čekajícím najednou, v pořadí zápisu` : 'prvnímu čekajícímu v pořadí zápisu'}. Nabídka platí ${minutesText(st.waitlist.offerMinutes)}, nejpozději však do 15 minut před začátkem termínu. Termín získá ten, kdo ho v portálu potvrdí první. Potvrzením nabídky vzniká závazná rezervace podle těchto podmínek.`,
    );
  }

  // Zrušení z naší strany
  t.head('clinic', 'Zrušení termínu z naší strany');
  t.p(
    `Termín můžeme zrušit nebo přesunout jen z vážného důvodu (např. nemoc Pracovníka, technická porucha, uzavření provozovny, vyšší moc). Dáme vám vědět co nejdříve. Nic neplatíte: zaplacenou cenu vrátíme v plné výši ${credit ? 'na kredit, nebo na požádání na bankovní účet do 14 dnů' : 'na bankovní účet do 14 dnů'}${packages ? ', vstup se vrátí na permanentku' : ''}. Rádi vám nabídneme jiný termín.`,
  );

  // Zprávy
  t.head('messages', 'Připomínky a další zprávy');
  const msgs = ['potvrzení rezervace, přesunu a zrušení'];
  if (reminders) msgs.push(`připomínka termínu (zhruba ${hoursText(st.reminders.hoursBefore)} předem)`);
  if (waitlist) msgs.push('nabídky z čekací listiny');
  if (x.enabled) msgs.push('upozornění na nevyčerpanou náhradu');
  if (packages) msgs.push('upozornění na končící permanentku');
  msgs.push('platební údaje a potvrzení plateb');
  t.p(`Součástí služby jsou servisní zprávy e-mailem: ${msgs.join(', ')}.`);
  t.p('Za dodržení termínu odpovídáte vy: pokud zpráva nedorazí (např. kvůli chybnému kontaktu), rezervace i storno podmínky platí dál. Své termíny vždy najdete v portálu.');
  t.p(`Servisní zprávy neobsahují reklamu.${marketing ? ' Novinky a nabídky posíláme jen tomu, kdo s tím souhlasil; odhlásit se můžete kdykoli odkazem v každém takovém e-mailu nebo v klientském účtu.' : ''}`);

  // Odstoupení
  t.head('withdraw', 'Odstoupení od smlouvy (14denní lhůta)');
  t.p('Spotřebitel může od smlouvy uzavřené na dálku (online) obvykle odstoupit do 14 dnů bez udání důvodu. U našich služeb to platí takto:');
  const wRows = ['| Co jste si objednali | Odstoupení do 14 dnů | Proč |', '|---|---|---|'];
  if (n) wRows.push('| Rezervace konkrétního termínu služby pro volný čas (masáž, trénink, lekce, kosmetické ošetření) | ne | služba poskytovaná k určitému datu (§ 1837 písm. j) občanského zákoníku) |');
  if (z) wRows.push('| Rezervace zdravotní služby | ne | na smlouvy o poskytování zdravotní péče se pravidla pro smlouvy uzavírané na dálku nepoužijí (§ 1840 občanského zákoníku) |');
  if (pkgWithdraw) wRows.push(`| Permanentka${pkgNoWithdraw ? ' na nezdravotní služby' : ''} koupená online | ano | nejde o konkrétní termín |`);
  if (pkgNoWithdraw) wRows.push(`| Permanentka na zdravotní služby koupená online | ne (§ 1840 občanského zákoníku) | nevyčerpané vstupy vám ale vrátíme podle článku ${art('packages')} |`);
  if (creditOnline) wRows.push('| Kredit dobitý online | ano | nejde o konkrétní termín |');
  wRows.push(`| Cokoli koupeného osobně na recepci | ne – nejde o smlouvu uzavřenou na dálku | ${[credit && 'kredit', packages && 'nevyčerpané vstupy'].filter(Boolean).join(' a ') || 'zaplacené a nevyužité služby'} vrátíme podle těchto podmínek |`);
  t.raw(wRows.join('\n'));
  t.p(`U rezervovaných termínů místo odstoupení platí storno pravidla (článek ${art('cancel')}).`);
  if (withdrawRight) {
    t.p(
      `**Jak odstoupit:** do 14 dnů ode dne nákupu nám pošlete jednoznačné prohlášení – ${pkgWithdraw ? 'u permanentky tlačítkem „Odstoupit od smlouvy“ v klientském portálu, ' : ''}e-mailem na ${mail(email)} nebo dopisem na adresu ${seat}. Můžete použít vzorový formulář v Příloze 1. Odstoupení vám potvrdíme e-mailem. Peníze vám vrátíme do 14 dnů od odstoupení stejným způsobem, jakým jste platili, pokud se nedohodneme jinak.`,
    );
    if (pkgWithdraw)
      t.p('Pokud si v průběhu lhůty zarezervujete termín z permanentky, žádáte nás tím, abychom se službami začali ještě před uplynutím lhůty. Při odstoupení pak zaplatíte hodnotu vyčerpaných vstupů a zbytek vám vrátíme; budoucí termíny rezervované z permanentky zrušíme bez poplatku.');
    if (creditOnline) t.p(`Při odstoupení od dobití kreditu vrátíme dobitou částku sníženou o to, co jste z ní mezitím utratili${bonus.length ? '; bonus za dobití se odečte' : ''}.`);
  }

  // Reklamace
  t.head('complaints', 'Reklamace a stížnosti');
  t.p(
    `Pokud služba nebyla poskytnuta řádně, můžete ji reklamovat co nejdříve – ideálně hned na místě, na recepci, e-mailem na ${mail(email)} nebo dopisem na adresu ${seat}. Přijetí reklamace vám potvrdíme a vyřídíme ji bez zbytečného odkladu, nejpozději do 30 dnů. Jako nápravu nabízíme zejména náhradní termín zdarma, přiměřenou slevu nebo vrácení ceny.`,
  );
  if (z)
    t.p(
      `U zdravotních služeb můžete podat také stížnost podle zákona o zdravotních službách – nejprve u nás na ${mail(email)} nebo na recepci. Vyřídíme ji do 30 dnů; z vážných důvodů můžeme lhůtu prodloužit o dalších 30 dnů, o čemž vás budeme informovat. Pokud s vyřízením nebudete spokojeni, můžete se obrátit na ${need(authority, 'úřad, který vydal oprávnění k poskytování zdravotních služeb')}, který nám vydal oprávnění.`,
    );

  // ADR
  t.head('adr', 'Mimosoudní řešení sporů a dozor');
  t.p(
    `Pokud se nám spor nepodaří vyřešit dohodou, můžete se jako spotřebitel obrátit na **Českou obchodní inspekci** – oddělení ADR, e-mail ${mail('adr@coi.gov.cz')}, web ${link('https://coi.gov.cz/informace-o-adr/')}. Návrh můžete podat nejpozději do 1 roku ode dne, kdy jste u nás své právo poprvé uplatnili. Řízení je pro vás bezplatné.${
      z ? ' Spory ze zdravotních služeb poskytovaných zdravotnickými pracovníky mimosoudní řešení u ČOI nepokrývá – využijte stížnost podle předchozího článku, nebo se obraťte na soud.' : ''
    }`,
  );
  t.p(
    `Dozor nad námi vykonávají Česká obchodní inspekce (${link('https://coi.gov.cz')})${z ? `, ${authority || 'úřad, který vydal oprávnění k poskytování zdravotních služeb'} (zdravotní služby)` : ''}${n ? ', příslušný živnostenský úřad (živnostenské podnikání)' : ''} a Úřad pro ochranu osobních údajů (${link('https://uoou.gov.cz')}).`,
  );

  // Závěr
  t.head('final', 'Závěrečná ustanovení');
  t.p('Pro každou rezervaci a každý nákup platí podmínky a storno pravidla účinné v okamžiku, kdy jste je provedli.');
  t.p(
    `Podmínky můžeme změnit, např. při změně nabídky, ceníku, provozu nebo právních předpisů. Novou verzi zveřejníme v portálu nejméně 30 dní před její účinností${packages || credit ? '; Klientům s kreditem nebo platnou permanentkou ji pošleme e-mailem a mohou změnu odmítnout a smlouvu vypovědět' : ''}. Změna se nedotkne již potvrzených rezervací${packages ? ' ani již zakoupených permanentek' : ''}.`,
  );
  t.p(`Vztahy neupravené těmito podmínkami se řídí právem České republiky, zejména občanským zákoníkem a zákonem o ochraně spotřebitele${z ? ', u zdravotních služeb také zákonem o zdravotních službách' : ''}. Pokud by některé ustanovení bylo neplatné, ostatní platí dál.`);
  t.p(`Tyto podmínky jsou účinné od ${effective}. Verze ${input.version}.`);

  if (withdrawRight) {
    t.raw('---');
    t.raw('## Příloha 1 – Vzorový formulář pro odstoupení od smlouvy');
    t.raw('Vyplňte tento formulář a pošlete ho zpět jen v případě, že chcete odstoupit od smlouvy.');
    t.raw(
      [
        `- Adresát: ${legalName}, ${seat}, e-mail ${mail(email)}`,
        '- Oznamuji/oznamujeme, že tímto odstupuji/odstupujeme od smlouvy o poskytnutí těchto služeb: …',
        '- Datum objednání: …',
        '- Jméno a příjmení spotřebitele/spotřebitelů: …',
        '- Adresa spotřebitele/spotřebitelů: …',
        '- Podpis spotřebitele/spotřebitelů (jen pokud formulář posíláte v listinné podobě): …',
        '- Datum: …',
      ].join('\n'),
    );
    t.raw(`Nehodící se škrtněte nebo údaje doplňte. Odstoupení upravuje článek ${art('withdraw')}.`);
  }

  /* =========================== OCHRANA OSOBNÍCH ÚDAJŮ =========================== */
  const p: string[] = [];
  let si = 0;
  const sec = (heading: string): void => {
    si++;
    p.push(`## ${si}. ${heading}`);
  };
  p.push(`# Informace o zpracování osobních údajů – ${title}`);
  p.push(`Verze ${input.version} · platné od ${effective}`);
  p.push(
    `Tento dokument vysvětluje, jak **${legalName}** zpracovává osobní údaje Klientů a zájemců o služby při rezervacích, poskytování služeb, platbách a komunikaci. Informace poskytujeme podle čl. 13 a 14 nařízení (EU) 2016/679 (obecné nařízení o ochraně osobních údajů, „GDPR“) a zákona č. 110/2019 Sb., o zpracování osobních údajů.`,
  );

  sec('Kdo vaše údaje zpracovává (správce)');
  p.push(
    `**${legalName}**${brand}, IČO ${ico}, ${company ? 'se sídlem' : 's místem podnikání'} ${seat}, e-mail ${mail(email)}, telefon ${phone} (dále „my“). Dotazy a žádosti týkající se osobních údajů posílejte na ${mail(email)} nebo je uplatněte osobně na recepci. Pověřence pro ochranu osobních údajů jsme nejmenovali.`,
  );

  sec('Kdo pro nás údaje zpracovává (zpracovatel)');
  p.push(
    `Rezervační systém (webovou aplikaci a klientský portál, dále „Platforma“) pro nás provozuje ${OPERATOR} (provozovatel Platformy). Provozovatel Platformy zpracovává osobní údaje jen podle našich pokynů na základě smlouvy o zpracování osobních údajů (čl. 28 GDPR) a nepoužívá je pro vlastní účely. Platformu poskytuje i dalším provozovnám; vaše údaje jsou od jejich údajů oddělené a jiné provozovny k nim nemají přístup. Poskytovatele, které provozovatel Platformy využívá, uvádíme v části 6.`,
  );

  sec('Jaké údaje zpracováváme');
  const cats = [
    '**Identifikační a kontaktní údaje:** jméno a příjmení, e-mail, telefon, případně datum narození (nepovinné).',
    '**Klientský účet:** přihlašovací e-mail a údaje o přihlášení. Heslo ukládáme jen v podobě, ze které ho nelze zpětně zjistit.',
    `**Rezervace a docházka:** služba, Pracovník, datum a čas, způsob rezervace, stav termínu (proběhl, zrušen, omluven, nedostavení), čas a způsob zrušení${x.enabled ? ', omluvenky a náhradní termíny' : ''}${waitlist ? ', zápisy na čekací listinu' : ''}, vaše poznámka k rezervaci.`,
    `**Platby a předplacené služby:** ceny, způsob a stav plateb${credit ? ', kredit a jeho pohyby, bonusy' : ''}${packages ? ', permanentky' : ''}, storno poplatky${
      qrOn ? ', platební výzvy (variabilní symbol, splatnost). U bankovních převodů údaje z výpisu z našeho účtu: jméno a číslo účtu plátce, částka, variabilní symbol, zpráva pro příjemce a datum platby' : ''
    }.`,
    `**Komunikace:** odeslané e-maily a informace o jejich doručení${marketing ? ', souhlas s obchodními sděleními a odhlášení (kdy a jakým způsobem)' : ''}.`,
    '**Interní poznámky** personálu k organizaci služeb (např. „preferuje ranní termíny“).',
    '**Technické a bezpečnostní údaje:** záznamy o tom, kdo, kdy a jakou akci v systému provedl.',
    '**Údaje o zdraví** – jen v rozsahu popsaném v části 5.',
  ];
  p.push(cats.map((c) => `- ${c}`).join('\n'));
  p.push('Do rezervačního systému neukládáme rodné číslo, údaje o zdravotní pojišťovně ani údaje o platebních kartách.');

  sec('Proč údaje zpracováváme, na jakém základě a jak dlouho');
  const rows = ['| Účel | Právní základ | Jak dlouho |', '|---|---|---|'];
  rows.push(
    `| Vedení klientského účtu, rezervace a poskytnutí služeb včetně storno pravidel${x.enabled ? ', omluvenek' : ''}${waitlist ? ' a čekací listiny' : ''} | plnění smlouvy – čl. 6 odst. 1 písm. b) GDPR${z ? '; u zdravotních služeb také čl. 9 odst. 2 písm. h) GDPR (část 5)' : ''} | po dobu trvání účtu; od poslední návštěvy, rezervace nebo platby ještě 3 roky (obecná promlčecí lhůta), potom údaje anonymizujeme |`,
  );
  rows.push('| Servisní zprávy – potvrzení, připomínky, nabídky, platební údaje | plnění smlouvy – čl. 6 odst. 1 písm. b) GDPR | jako údaje o rezervacích |');
  rows.push(
    `| Platby${credit ? ', kredit' : ''}${packages ? ', permanentky' : ''} a účetnictví | plnění smlouvy a právní povinnost – čl. 6 odst. 1 písm. b) a c) GDPR (zákon č. 563/1991 Sb., o účetnictví${b?.vatPayer ? '; zákon č. 235/2004 Sb., o DPH' : ''}) | účetní záznamy 5 let od konce účetního období${b?.vatPayer ? '; daňové doklady 10 let od konce zdaňovacího období' : ''} |`,
  );
  if (qrOn) rows.push('| Párování plateb s výpisem z našeho účtu – podle variabilního symbolu nebo vašeho jména ve zprávě pro příjemce | oprávněný zájem na rychlém a spolehlivém přiřazení plateb – čl. 6 odst. 1 písm. f) GDPR | jako účetní záznamy |');
  rows.push(`| Vymáhání pohledávek a obrana právních nároků (např. neuhrazené poplatky, spory) | oprávněný zájem – čl. 6 odst. 1 písm. f) GDPR${z ? '; u údajů o zdraví čl. 9 odst. 2 písm. f) GDPR' : ''} | 3 roky od vzniku nároku, případně do skončení sporu |`);
  if (marketing)
    rows.push('| Novinky a nabídky e-mailem (obchodní sdělení) | souhlas – čl. 6 odst. 1 písm. a) GDPR a § 7 zákona č. 480/2004 Sb. | do odvolání souhlasu nebo odhlášení; záznam o souhlasu a odhlášení ještě 3 roky jako doklad |');
  rows.push('| Bezpečnost a provoz systému – přihlašování, záznamy o změnách, ochrana proti zneužití, zálohy | oprávněný zájem na bezpečnosti a prokazatelnosti změn – čl. 6 odst. 1 písm. f) GDPR | po dobu nezbytnou k zajištění bezpečnosti, nejdéle po dobu uchování souvisejících údajů |');
  rows.push('| Vyřizování vašich žádostí, reklamací a stížností | právní povinnost a oprávněný zájem – čl. 6 odst. 1 písm. c) a f) GDPR | 3 roky od vyřízení |');
  p.push(rows.join('\n'));
  p.push(`**K rezervacím nepotřebujeme váš souhlas.** Údaje potřebné k vedení účtu, rezervacím a poskytnutí služeb zpracováváme proto, že bez nich vám službu nemůžeme poskytnout.${marketing ? ' Souhlas žádáme jen u obchodních sdělení – a můžete ho kdykoli odvolat.' : ''}`);

  sec('Údaje o zdraví');
  const health = [
    'Údaje o zdraví patří mezi zvláštní kategorie osobních údajů (čl. 9 GDPR). Může jít i o údaje, ze kterých lze zdravotní stav jen odvodit – například už to, že si rezervujete určitou službu, nebo co napíšete do poznámky k rezervaci. Proto s nimi zacházíme jako s citlivými: přístup k nim má jen náš personál vázaný mlčenlivostí a do e-mailů dáváme jen nezbytné údaje o termínu.' +
      (qrOn ? ' Ve zprávě pro příjemce u QR platby je jen vaše jméno, nikdy název služby.' : ''),
  ];
  if (z) {
    health.push(
      `${input.health === 'both' ? 'U zdravotních služeb' : 'Při poskytování zdravotních služeb'} zpracováváme údaje o zdraví za účelem poskytování zdravotní péče – čl. 9 odst. 2 písm. h) a odst. 3 GDPR. Naši zdravotničtí pracovníci jsou vázáni povinnou mlčenlivostí (§ 51 zákona č. 372/2011 Sb., o zdravotních službách).`,
    );
    health.push(
      clinical
        ? `Zápisy z vyšetření a terapie vedeme jako zdravotnickou dokumentaci v rezervačním systému; přístup k nim mají jen ${words.staffPl.nom} a vedení, recepce je nevidí. Uchováváme je po dobu stanovenou vyhláškou č. 444/2024 Sb., o zdravotnické dokumentaci – obecně 5 let od posledního zápisu, u některých druhů péče déle.`
        : 'Zdravotnickou dokumentaci vedeme, protože nám to ukládá zákon (čl. 6 odst. 1 písm. c) a čl. 9 odst. 2 písm. h) GDPR, zákon č. 372/2011 Sb. a vyhláška č. 444/2024 Sb., o zdravotnické dokumentaci), a to mimo rezervační systém. Uchováváme ji po dobu stanovenou touto vyhláškou – obecně 5 let od posledního zápisu, u některých druhů péče déle.',
    );
  }
  if (n)
    health.push(
      `${z ? 'U ostatních služeb údaje o vašem zdraví zpravidla nepotřebujeme.' : 'Naše služby nejsou zdravotní službou a údaje o vašem zdraví k nim zpravidla nepotřebujeme.'} Pokud nám zdravotní omezení sdělíte (ústně, v dotazníku nebo v poznámce k rezervaci), aby pro vás služba byla bezpečná, zpracováváme je s vaším výslovným souhlasem – čl. 9 odst. 2 písm. a) GDPR – a zapíšeme si jen to nezbytné. Souhlas můžete kdykoli odvolat; údaje vedeme jen po dobu, kdy k nám docházíte.`,
    );
  health.push(`Poznámka k rezervaci je nepovinná – pište do ní jen to, co je pro objednání potřeba.${marketing ? ' Údaje o zdraví nepoužíváme k marketingu: novinky necílíme podle zdravotních služeb, které využíváte.' : ''}`);
  p.push(health.join('\n\n'));

  sec('Komu údaje předáváme');
  p.push(
    [
      '- **provozovatel Platformy** (Open tennis group s.r.o.) jako náš zpracovatel a jím využívaní poskytovatelé: **Supabase** (databáze a přihlašování, datové centrum v EU – Frankfurt), **Brevo** (odesílání e-mailů, EU), **GitHub** (doručení webové aplikace do prohlížeče, USA – na základě rozhodnutí Evropské komise o odpovídající ochraně, EU–US Data Privacy Framework),',
      `- naše **banka** – při platbách převodem${qrOn ? ' a párování plateb z výpisu' : ''} (banka je samostatným správcem),`,
      '- státní orgány, soudy a další subjekty, pokud nám to ukládá zákon (např. finanční úřad, kontrolní orgány),',
      '- náš účetní, daňový poradce nebo advokát – jen v rozsahu nezbytném pro jejich práci; jsou vázáni mlčenlivostí.',
    ].join('\n'),
  );
  p.push('Vaše údaje neprodáváme a nepředáváme je jiným provozovnám, které používají stejnou Platformu.');

  sec('Vaše práva');
  p.push(
    `Máte právo na přístup ke svým údajům a jejich kopii, na opravu nepřesných údajů, na výmaz (pokud je už nepotřebujeme a zákon nám nevelí je uchovat), na omezení zpracování, na přenositelnost údajů, které jste nám poskytli, a právo vznést námitku proti zpracování na základě oprávněného zájmu.${marketing ? ' Souhlas s obchodními sděleními můžete kdykoli odvolat – odkazem v e-mailu nebo v klientském účtu (Souhlasy a soukromí).' : ''}`,
  );
  p.push(
    `**Jak práva uplatnit:** e-mailem na ${mail(email)}, osobně na recepci nebo dopisem na adresu ${seat}. Odpovíme bez zbytečného odkladu, nejpozději do 1 měsíce; ve složitých případech můžeme lhůtu prodloužit o další 2 měsíce, o čemž vás budeme informovat. Uplatnění práv je zdarma. Abychom údaje nevydali nesprávné osobě, můžeme vás požádat o ověření totožnosti. Jméno, telefon a souhlasy si můžete upravit sami v klientském účtu.`,
  );
  p.push(`Pokud si myslíte, že s vašimi údaji zacházíme v rozporu s předpisy, můžete podat stížnost u **Úřadu pro ochranu osobních údajů**, Pplk. Sochora 27, 170 00 Praha 7, ${link('https://uoou.gov.cz')}.`);

  sec('Automatizované rozhodování');
  p.push(
    policy.blockAfterNoShows > 0
      ? `Profilování ani automatizované rozhodování s právními účinky neprovádíme. Systém jen podle obchodních podmínek automaticky pozastaví online rezervace po ${formatNumber(policy.blockAfterNoShows)} nedostaveních během 90 dní; rezervovat můžete dál přes recepci a pozastavení můžeme po domluvě zrušit.`
      : 'Profilování ani automatizované rozhodování s právními účinky neprovádíme.',
  );

  sec('Děti');
  p.push(
    `Účet a rezervace za osoby mladší 18 let zakládá a spravuje zákonný zástupce; zpracováváme proto i jeho kontaktní údaje.${marketing ? ' Souhlas s obchodními sděleními může dítě samo udělit od 15 let (§ 7 zákona č. 110/2019 Sb.); mladším posíláme obchodní sdělení jen se souhlasem zákonného zástupce.' : ''}`,
  );

  sec('Cookies a úložiště v prohlížeči');
  p.push(
    'Klientský portál nepoužívá reklamní ani analytické cookies. V prohlížeči ukládá jen to, co je nezbytné pro jeho fungování (přihlášení a stav aplikace). K tomu podle § 89 odst. 3 zákona č. 127/2005 Sb., o elektronických komunikacích, souhlas není potřeba, proto portál nezobrazuje lištu se souhlasem s cookies. Kdybychom v budoucnu chtěli použít analytické nebo marketingové nástroje, nejprve vás požádáme o souhlas.',
  );

  sec('Zabezpečení a změny');
  p.push(
    `Údaje chráníme šifrovaným spojením, přístupem podle rolí (recepce, ${words.staffPl.nom}, vedení), záznamy o změnách a pravidelnými zálohami. Tento dokument můžeme aktualizovat; aktuální verze je vždy v klientském portálu. Platí od ${effective}, verze ${input.version}.`,
  );

  return { terms: t.out.join('\n\n') + '\n', privacy: p.join('\n\n') + '\n', missing, warnings };
}

/**
 * Uložené podmínky vytvořené generátorem, které už neodpovídají nastavení (provozovna mezitím změnila storno
 * pravidla, nabídku permanentek, bonusy nebo splatnost QR platby). Vrací, co nesedí; u ručně psaných textů nic.
 */
export function legalOutdated(s: ClinicState, terms: string, today: LocalDate): string[] {
  if (!terms.includes('## Nejdůležitější pravidla v kostce') || !/^## Článek \d+ – /m.test(terms)) return [];
  const out: string[] = [];
  const policy = s.settings.policy;
  const clauses = stornoClauses(s, today);
  const want = ['free', 'late', 'noshow', 'block'];
  if (moduleOn(s, 'groups')) want.push('group');
  if (policy.excuses.enabled) want.push('excuse');
  if (moduleOn(s, 'packages')) want.push('package');
  if (clauses.some((c) => want.includes(c.id) && !terms.includes(c.text))) out.push('storno pravidla');
  if (moduleOn(s, 'packages')) {
    const lines = terms.split('\n');
    const stale = s.packageTemplates
      .filter((t) => t.active)
      .some((t) => !lines.some((l) => l.startsWith(`| ${t.name.replace(/\|/g, '/')} | ${formatNumber(t.entries)} |`) && l.includes(formatMoney(t.priceCzk)) && l.includes(days(t.validityDays))));
    if (stale) out.push('nabídka permanentek');
  }
  if (moduleOn(s, 'credit')) {
    const bonus = [...(s.settings.creditBonus ?? [])].filter((r) => r.pct > 0);
    if (bonus.some((r) => !terms.includes(`od ${formatMoney(r.minTopup)}`) || !terms.includes(formatPercent(r.pct)))) out.push('bonusy za dobití kreditu');
  }
  const hasArticle = (name: string): boolean => new RegExp(`^## Článek \\d+ – ${name}$`, 'm').test(terms);
  if (moduleOn(s, 'credit') !== hasArticle('Kredit')) out.push('kredit');
  if (moduleOn(s, 'packages') !== hasArticle('Permanentky')) out.push('permanentky');
  if (moduleOn(s, 'groups') !== hasArticle('Skupinové lekce')) out.push('skupinové lekce');
  if (qrReady(s.settings.payments) && !terms.includes(`Platba je splatná do ${hoursText(s.settings.payments.qrDueHours)}`)) out.push('splatnost QR platby');
  if (s.settings.waitlist.enabled && !terms.includes(`Nabídka platí ${minutesText(s.settings.waitlist.offerMinutes)}`)) out.push('čekací listina');
  return [...new Set(out)];
}
