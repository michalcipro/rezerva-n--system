/**
 * Datový model rezervačního systému.
 *
 * Časy jsou lokální čas kliniky bez časové zóny:
 *   LocalDateTime = 'YYYY-MM-DDTHH:mm', LocalDate = 'YYYY-MM-DD', TimeOfDay = 'HH:mm'.
 * Klinika pracuje v jedné zóně (Europe/Prague), takže porovnání řetězců odpovídá času.
 */

export type Id = string;
export type LocalDateTime = string;
export type LocalDate = string;
export type TimeOfDay = string;

/** 0 = pondělí … 6 = neděle */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type WeekSchedule = Record<Weekday, TimeRange[]>;

export interface TimeRange {
  start: TimeOfDay;
  end: TimeOfDay;
}

/** Barevné téma kategorie / terapeuta (mapuje se na tokeny v CSS). */
export type Tone = 'teal' | 'sand' | 'blue' | 'violet' | 'slate' | 'rose' | 'olive';

export interface Category {
  id: Id;
  name: string;
  tone: Tone;
  order: number;
}

export type ServiceKind = 'individual' | 'group';

export interface Service {
  id: Id;
  name: string;
  categoryId: Id;
  /** Délka v minutách, vždy násobek 15. */
  durationMin: number;
  priceCzk: number;
  /** Rezerva po službě (úklid, zápis) v minutách. */
  bufferMin: number;
  kind: ServiceKind;
  /** Kapacita skupinové lekce; u individuální služby 1. */
  capacity: number;
  therapistIds: Id[];
  onlineBookable: boolean;
  /** Jen pro nové klienty (např. vstupní vyšetření). */
  newClientsOnly: boolean;
  /** Online konzultace (video). */
  remote: boolean;
  description: string;
  active: boolean;
  order: number;
}

export interface Room {
  id: Id;
  name: string;
}

export interface Therapist {
  id: Id;
  /** Titul před jménem, např. 'Mgr.' */
  title: string;
  firstName: string;
  lastName: string;
  focus: string;
  roomId: Id;
  tone: Tone;
  email: string;
  workingHours: WeekSchedule;
  breaks: WeekSchedule;
  active: boolean;
  order: number;
}

/** Nepřítomnost terapeuta nebo zavření celé kliniky (therapistId = null). */
export interface TimeOff {
  id: Id;
  therapistId: Id | null;
  start: LocalDateTime;
  end: LocalDateTime;
  reason: string;
}

/** Pravidelná skupinová lekce – z ní se odvozují konkrétní termíny. */
export interface GroupTemplate {
  id: Id;
  serviceId: Id;
  therapistId: Id;
  roomId: Id;
  weekday: Weekday;
  start: TimeOfDay;
  title: string;
  capacity: number;
  validFrom: LocalDate;
  validTo: LocalDate | null;
  active: boolean;
}

/** Konkrétní termín skupinové lekce (odvozený, id = `${templateId}@${date}`). */
export interface GroupSession {
  id: Id;
  templateId: Id;
  serviceId: Id;
  therapistId: Id;
  roomId: Id;
  title: string;
  start: LocalDateTime;
  end: LocalDateTime;
  capacity: number;
  cancelled: boolean;
}

export interface ConsentRecord {
  at: LocalDateTime;
  source: string;
}

export interface ClientConsents {
  gdpr: ConsentRecord | null;
  health: ConsentRecord | null;
  marketingEmail: ConsentRecord | null;
  /** Souhlas se SMS – s vypnutými SMS (engine/channels.ts) nový nevzniká, starší zůstává jako historie. */
  sms: ConsentRecord | null;
}

export interface ClinicalNote {
  id: Id;
  at: LocalDateTime;
  therapistId: Id;
  text: string;
}

export interface Client {
  id: Id;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  birthDate: LocalDate | null;
  tags: string[];
  createdAt: LocalDateTime;
  source: 'online' | 'recepce' | 'telefon' | 'doporučení';
  consents: ClientConsents;
  notes: ClinicalNote[];
  internalNote: string;
  /** Online rezervace zablokované (např. po opakovaném nedostavení). */
  blocked: boolean;
  /** Ukázkový klient vytvořený generátorem dat. */
  demo?: boolean;
  /** Kdy klient naposledy dostal reaktivační e-mail. */
  reactivationSentAt?: LocalDateTime;
  /** Kdy klient naposledy dostal přání k narozeninám. */
  birthdaySentAt?: LocalDateTime;
  /** Klient byl anonymizován (GDPR – výmaz osobních údajů); záznamy zůstávají bez vazby na osobu. */
  anonymizedAt?: LocalDateTime;
}

export interface PackageTemplate {
  id: Id;
  name: string;
  description: string;
  entries: number;
  serviceIds: Id[];
  priceCzk: number;
  validityDays: number;
  excusesAllowed: number;
  active: boolean;
  order: number;
  /**
   * Od nákupu v klientském portálu lze odstoupit do 14 dnů (smlouva uzavřená na dálku).
   * Neplatí pro zdravotní služby (fyzioterapie, § 1840 OZ) – tam false. Chybí = povoleno.
   */
  withdrawalAllowed?: boolean;
}

/** Jak klinika peníze přijala. `qr` = převod naskenovanou QR Platbou. */
export type MoneyMethod = 'cash' | 'card' | 'online' | 'transfer' | 'qr';

export interface ClientPackage {
  id: Id;
  clientId: Id;
  templateId: Id;
  name: string;
  serviceIds: Id[];
  entriesTotal: number;
  priceCzk: number;
  excusesAllowed: number;
  purchasedAt: LocalDateTime;
  validUntil: LocalDate;
  paidBy: MoneyMethod | 'credit';
  cancelled: boolean;
  extendedDays: number;
  /** Koupeno klientem v portálu (smlouva uzavřená na dálku – právo odstoupit do 14 dnů). */
  onlinePurchase?: boolean;
  /** Převedeno importem ze stávající evidence. */
  importedAt?: LocalDateTime;
  /** Odstoupení od smlouvy: kolik se vrací a kdy klinika peníze poslala. */
  withdrawal?: { at: LocalDateTime; by: string; usedEntries: number; refundAmount: number; refundDue: LocalDate; refundedAt?: LocalDateTime };
  /** Kdy klient dostal upozornění „zbývají poslední vstupy". */
  lowNoticeAt?: LocalDateTime;
  /** Kdy klient dostal upozornění „permanentka brzy končí". */
  expiringNoticeAt?: LocalDateTime;
}

export type BookingStatus =
  | 'confirmed'
  | 'completed'
  | 'no_show'
  | 'cancelled'
  | 'late_cancelled'
  | 'excused'
  | 'clinic_cancelled';

/** `qr` = předem převodem přes QR Platbu; dokud platba nedorazí, je termín nezaplacený. */
export type PaymentMethod = 'package' | 'credit' | 'online' | 'onsite' | 'qr' | 'makeup' | 'free';

export interface BookingPayment {
  method: PaymentMethod;
  packageId?: Id;
  makeupId?: Id;
  /** Je cena vyrovnaná (předplaceno, zaplaceno na místě, z permanentky)? */
  paid: boolean;
  paidAmount: number;
  paidAt?: LocalDateTime;
  /** Jak byla cena zaplacena na místě. */
  settledBy?: MoneyMethod;
  /**
   * Zaplaceno jen předpokladem automatické docházky (platba na místě kartou), recepce platbu nezapsala.
   * Když se ukáže, že klient nepřišel, předpokládaná platba se zruší (markNoShow).
   */
  autoSettled?: boolean;
}

export type FeeStatus = 'due' | 'paid' | 'waived';

export interface BookingFee {
  amount: number;
  pct: number;
  status: FeeStatus;
  reason: 'late_cancel' | 'no_show';
  settledBy?: MoneyMethod | 'credit' | 'package_entry';
  waivedReason?: string;
}

export interface BookingCancel {
  at: LocalDateTime;
  by: 'client' | 'staff';
  phase: 'free' | 'late' | 'no_show' | 'clinic';
  excuse: boolean;
  reason: string;
  grace: boolean;
}

export interface Booking {
  id: Id;
  clientId: Id;
  serviceId: Id;
  therapistId: Id;
  roomId: Id;
  start: LocalDateTime;
  end: LocalDateTime;
  sessionId?: Id;
  status: BookingStatus;
  createdAt: LocalDateTime;
  createdBy: 'client' | 'staff';
  channel: 'online' | 'recepce' | 'telefon';
  price: number;
  payment: BookingPayment;
  fee?: BookingFee;
  cancel?: BookingCancel;
  /** Rezervace je náhradou za omluvený termín. */
  makeupForBookingId?: Id;
  rescheduledFrom?: LocalDateTime;
  note: string;
  reminderSentAt?: LocalDateTime;
  followUpSentAt?: LocalDateTime;
  /** Rezervace vznikla přijetím nabídky z čekací listiny. */
  fromWaitlist?: boolean;
}

export interface MakeupRight {
  id: Id;
  clientId: Id;
  sourceBookingId: Id;
  createdAt: LocalDateTime;
  /** Náhradní termín musí proběhnout nejpozději do tohoto okamžiku. */
  validUntil: LocalDateTime;
  packageId?: Id;
  /** Peněžní hodnota (u termínů placených kreditem / online). */
  value: number;
  serviceIds: Id[];
  status: 'open' | 'used' | 'expired' | 'cancelled';
  usedBookingId?: Id;
  reminderSentAt?: LocalDateTime;
}

export type LedgerKind =
  | 'topup'
  | 'bonus'
  | 'booking_payment'
  | 'refund'
  | 'storno_fee'
  | 'package_purchase'
  | 'adjustment'
  /** Zůstatek vrácený klientovi penězi (převodem, hotově) – záporná částka. */
  | 'payout';

/** Pohyb na kreditu (peněžence) klienta. Zůstatek = součet `amount`. */
export interface LedgerEntry {
  id: Id;
  clientId: Id;
  at: LocalDateTime;
  amount: number;
  kind: LedgerKind;
  bookingId?: Id;
  packageId?: Id;
  method?: MoneyMethod;
  note: string;
}

export type PaymentPurpose = 'booking' | 'package' | 'credit_topup' | 'storno_fee';

/** Peníze, které klinika skutečně přijala (pro tržby). */
export interface PaymentRecord {
  id: Id;
  clientId: Id;
  at: LocalDateTime;
  amount: number;
  method: MoneyMethod;
  purpose: PaymentPurpose;
  bookingId?: Id;
  packageId?: Id;
  /** Variabilní symbol (u plateb QR / převodem). */
  vs?: string;
  note: string;
  /** Zapsala automatická docházka (předpoklad platby na místě kartou), ne recepce. */
  auto?: boolean;
  /** Platba z účtu (BankPayment), ke které záznam patří – zapsala ji banka, nebo ji k pohybu na účtu přiřadila. */
  bankPaymentId?: Id;
}

export type PaymentRequestStatus = 'pending' | 'paid' | 'cancelled';

/**
 * Příchozí platba na účet provozovny (z Fio banky automaticky, nebo z nahraného výpisu). Systém ji spáruje
 * nejdřív podle variabilního symbolu, potom podle jména klienta ve zprávě pro příjemce (nebo jména majitele
 * účtu plátce). Spárovaná částka uhradí otevřenou výzvu, co nesedí, se připíše na kredit; nejasné platby
 * přiřadí recepce.
 *   paired      uhradila výzvu (termín, permanentku, kredit, poplatek)
 *   credited    připsaná na kredit klienta
 *   unassigned  čeká na recepci (jméno nesedí, víc klientů stejného jména…)
 *   ignored     nepatří klientovi (recepce ji odložila)
 */
export type BankPaymentStatus = 'paired' | 'credited' | 'unassigned' | 'ignored';

export interface BankPayment {
  /** `fio:<ID pohybu>` nebo `stmt:<identifikace z výpisu>` – stejná platba se nenačte dvakrát. */
  id: Id;
  /** Den připsání (00:00) – pro řazení a ukládání po měsících. */
  at: LocalDateTime;
  amount: number;
  vs?: string;
  /** Zpráva pro příjemce. */
  message?: string;
  /** Jméno majitele účtu, ze kterého platba přišla. */
  counterName?: string;
  counterAccount?: string;
  source: 'fio' | 'statement';
  status: BankPaymentStatus;
  clientId?: Id;
  requestId?: Id;
  /** Jak se platba spárovala, nebo proč čeká na recepci. */
  note: string;
  importedAt: LocalDateTime;
  resolvedAt?: LocalDateTime;
  resolvedBy?: string;
}

/**
 * Platební výzva – QR Platba, kterou klient zaplatí převodem. Personál ji potvrdí,
 * když peníze dorazí (podle variabilního symbolu na výpisu); teprve pak se rezervace
 * označí jako zaplacená, vznikne permanentka, připíše se kredit nebo uhradí poplatek.
 */
export interface PaymentRequest {
  id: Id;
  clientId: Id;
  /** Kdy výzva vznikla. */
  at: LocalDateTime;
  createdBy: 'client' | 'staff';
  amount: number;
  /** Variabilní symbol – jedinečný, jen číslice. */
  vs: string;
  /** Co se platí (pro klienta i pro zprávu v QR), např. „Permanentka Fyzio 10“. */
  label: string;
  purpose: PaymentPurpose;
  /** Rezervace (u úhrady termínu i storno poplatku). */
  bookingId?: Id;
  /** Šablona permanentky – permanentka vznikne až po zaplacení. */
  packageTemplateId?: Id;
  /** Vzniklá permanentka (po zaplacení). */
  packageId?: Id;
  status: PaymentRequestStatus;
  dueAt: LocalDateTime;
  /** Klient v portálu oznámil, že platbu odeslal. */
  clientNotifiedAt?: LocalDateTime;
  resolvedAt?: LocalDateTime;
  resolvedBy?: string;
  /** Záznam o přijetí peněz (po zaplacení). */
  paymentId?: Id;
}

export interface WaitlistOffer {
  start: LocalDateTime;
  therapistId: Id;
  sessionId?: Id;
  offeredAt: LocalDateTime;
  expiresAt: LocalDateTime;
}

export interface WaitlistEntry {
  id: Id;
  clientId: Id;
  serviceId: Id;
  therapistId: Id | null;
  dateFrom: LocalDate;
  dateTo: LocalDate;
  sessionId?: Id;
  createdAt: LocalDateTime;
  status: 'waiting' | 'offered' | 'booked' | 'expired' | 'cancelled';
  offer?: WaitlistOffer;
  /** Začátky termínů, které už klientovi byly nabídnuty (aby se nenabízely znovu). */
  offeredStarts: LocalDateTime[];
  bookingId?: Id;
  note: string;
}

export type TemplateKey =
  | 'booking_confirmation'
  | 'reminder'
  | 'cancellation'
  | 'excuse'
  | 'late_cancel'
  | 'no_show'
  | 'clinic_cancel'
  | 'reschedule'
  | 'waitlist_offer'
  | 'makeup_reminder'
  | 'package_low'
  | 'package_expiring'
  | 'after_visit'
  | 'reactivation'
  | 'birthday'
  | 'payment_received'
  | 'withdrawal_received';

/** Kanál zprávy. SMS platforma nepoužívá (přepínač SMS_ENABLED v engine/channels.ts) – jsou jen ve starších datech. */
export type Channel = 'email' | 'sms';

export interface MessageTemplate {
  key: TemplateKey;
  name: string;
  description: string;
  channels: Channel[];
  enabled: boolean;
  subject: string;
  body: string;
  smsBody: string;
}

/**
 * queued = čeká na odeslání serverem (ostrý provoz) · sent = odesláno (v testovací verzi simulace)
 * failed = odeslání selhalo · skipped = neodesláno (chybí souhlas, kontakt, vypnutá šablona…)
 */
export type MessageStatus = 'queued' | 'sent' | 'failed' | 'skipped';

export interface Message {
  id: Id;
  clientId: Id | null;
  channel: Channel;
  kind: TemplateKey | 'campaign' | 'manual';
  subject: string;
  body: string;
  at: LocalDateTime;
  status: MessageStatus;
  /** Kdy zprávu skutečně převzal poskytovatel (ostrý provoz). */
  sentAt?: LocalDateTime;
  /** Počet pokusů o odeslání. */
  attempts?: number;
  /** Chyba z posledního pokusu. */
  error?: string;
  campaignId?: Id;
  bookingId?: Id;
  /** Proč nebyla zpráva odeslána (chybí souhlas, vypnutá šablona…). */
  skipReason?: string;
}

export type CampaignBlock =
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'button'; label: string; url: string }
  | { type: 'divider' };

export type SegmentRule =
  | { type: 'visited_category'; categoryId: Id; withinDays: number }
  | { type: 'no_visit_for'; days: number }
  | { type: 'has_active_package'; templateId: Id | null }
  | { type: 'package_expiring'; withinDays: number }
  | { type: 'has_upcoming_booking'; withinDays: number }
  | { type: 'tag'; tag: string }
  | { type: 'new_client'; withinDays: number }
  | { type: 'credit_balance_gt'; amount: number };

export interface SegmentDefinition {
  match: 'all' | 'any';
  rules: SegmentRule[];
  exclude: SegmentRule[];
}

export interface Campaign {
  id: Id;
  name: string;
  subject: string;
  preheader: string;
  blocks: CampaignBlock[];
  segment: SegmentDefinition;
  status: 'draft' | 'scheduled' | 'sent';
  scheduledAt: LocalDateTime | null;
  sentAt: LocalDateTime | null;
  recipients: number;
  createdAt: LocalDateTime;
  updatedAt: LocalDateTime;
}

export interface LateTier {
  /** Platí, když do začátku zbývá MÉNĚ než `hoursBefore` hodin. */
  hoursBefore: number;
  feePct: number;
}

export interface CancellationPolicy {
  /** Zrušení zdarma nejpozději X hodin před začátkem. */
  freeCancelHours: number;
  /** Stupně pozdního storna (seřazené sestupně podle hoursBefore). */
  lateTiers: LateTier[];
  noShowFeePct: number;
  /** Co se stane se vstupem z permanentky při pozdním zrušení. */
  packageLateHandling: 'forfeit_entry' | 'charge_fee';
  excuses: {
    enabled: boolean;
    /** Výchozí počet omluvenek na permanentku (šablona může přepsat). */
    perPackage: number;
    /** Omluvenky pro klienty bez permanentky: `count` za `months` měsíců. */
    perClientCount: number;
    perClientMonths: number;
    /** Omluvit lze nejpozději X hodin před začátkem (0 = do začátku). */
    deadlineHoursBefore: number;
    /** Náhradní termín musí proběhnout do X dní od omluveného termínu. */
    makeupDays: number;
  };
  /** První pozdní storno za 12 měsíců bez poplatku. */
  graceFirstLateCancel: boolean;
  /** Skupinové lekce: odhlášení zdarma nejpozději X hodin předem, potom vstup propadá. */
  groupCancelHours: number;
  /** Po X nedostaveních za 90 dní se zablokují online rezervace (0 = vypnuto). */
  blockAfterNoShows: number;
}

export interface BookingRules {
  slotStepMin: number;
  /** Online rezervace nejpozději X minut předem. */
  minNoticeMin: number;
  /** Online rezervace nejvýše X dní dopředu. */
  horizonDays: number;
  /** Nabízet jen termíny navazující na jiné rezervace (méně mezer). */
  compactSlots: boolean;
  maxUpcomingPerClient: number;
  allowAnyTherapist: boolean;
  /** Proběhlé potvrzené termíny automaticky označit jako proběhlé. */
  autoCompletePast: boolean;
  /**
   * Online rezervace jsou spuštěné – klienti si v portálu rezervují sami. Nová provozovna začíná
   * nespuštěná (kontrolní seznam na Přehledu); personál rezervuje vždy.
   */
  onlineOpen: boolean;
}

export interface WaitlistSettings {
  enabled: boolean;
  /** Jak dlouho platí nabídka uvolněného termínu (minuty). */
  offerMinutes: number;
  /** Kolika čekajícím se termín nabídne současně (potvrdí první). */
  offerTo: number;
}

export interface ReminderSettings {
  enabled: boolean;
  hoursBefore: number;
}

export interface CreditBonusRule {
  minTopup: number;
  pct: number;
}

/** Platby převodem přes QR Platbu (český standard SPAYD). */
export interface PaymentSettings {
  /** Nabízet QR platbu na recepci i klientům v portálu. */
  qrEnabled: boolean;
  /** Číslo účtu: „[předčíslí-]číslo/kód banky“ nebo IBAN. */
  accountNumber: string;
  /** IBAN vypočtený z čísla účtu (prázdný, když účet chybí nebo je neplatný). */
  iban: string;
  /** Jméno příjemce v QR Platbě (max. 35 znaků). */
  recipientName: string;
  /** Splatnost QR platby zadané klientem v portálu (hodiny). */
  qrDueHours: number;
  /** Účet z ukázkových dat – QR nese upozornění „neplatit“. */
  demoAccount: boolean;
}

/** Funkce, které se v ostrém provozu zapínají vědomě. */
export interface FeatureSettings {
  /** Klinické poznámky (zdravotní údaje, GDPR čl. 9). V ostrém provozu výchozí vypnuto. */
  clinicalNotes: boolean;
  /** Platba kartou online. Bez platební brány vypnuto; v testovací verzi simulace. */
  cardPayments: boolean;
}

export interface MessagingSettings {
  /** Zprávy skutečně odesílá server (ostrý provoz). Jinak se jen zapíší jako odeslané (simulace). */
  deliver: boolean;
}

/**
 * Tvary podstatného jména pro české texty aplikace (skloňování):
 * [1. pád kdo/co, 2. pád koho/čeho, 3. pád komu/čemu, 4. pád koho/co, 6. pád o kom/o čem, 7. pád kým/čím].
 */
export type CaseForms = [string, string, string, string, string, string];

export interface NounForms {
  sg: CaseForms;
  pl: CaseForms;
  /** Rod pro shodu přídavných jmen: m = mužský životný, i = mužský neživotný, f = ženský, n = střední. */
  gender: 'm' | 'i' | 'f' | 'n';
}

/** Názvosloví provozovny – aplikace mluví jazykem oboru (klinika × studio × salon, terapeut × trenér × kosmetička). */
export interface TermsSettings {
  /** Provozovna: klinika, studio, salon, centrum… */
  business: NounForms;
  /** Kdo poskytuje služby: terapeut, trenér, lektor, kosmetička… */
  staff: NounForms;
}

/** Části systému, které provozovna nemusí používat – vypnuté se v aplikaci ani v portálu neukazují. */
export interface ModuleSettings {
  /** Skupinové lekce (rozvrh, kapacity). */
  groups: boolean;
  /** Permanentky (balíčky vstupů). */
  packages: boolean;
  /** Kredit – předplacená peněženka klienta. */
  credit: boolean;
  /** Kampaně a obchodní sdělení. */
  marketing: boolean;
}

/** Vzhled provozovny (white-label). */
export interface BrandingSettings {
  /** Barva značky #RRGGBB – null = výchozí barva platformy. */
  accent: string | null;
  /** Logo jako data URL (PNG / SVG / WebP, do cca 200 kB) – null = textové logo z názvu. */
  logo: string | null;
}

/** Právní texty provozovny (je správcem osobních údajů svých klientů). */
export interface LegalSettings {
  /** Obchodní podmínky v Markdownu – prázdné = obecná stránka platformy. */
  terms: string;
  /** Informace o zpracování osobních údajů v Markdownu. */
  privacy: string;
  updatedAt: LocalDateTime | null;
}

/** Poštovní adresa. PSČ se ukládá jako 5 číslic bez mezery. */
export interface PostalAddress {
  street: string;
  city: string;
  zip: string;
}

/**
 * Fakturační a identifikační údaje provozovny (podnikatele): patička automatických e-mailů,
 * kontakt v klientském portálu a faktury od platformy. Mění je jen majitel.
 */
export interface BusinessProfile {
  /** Obchodní firma, nebo jméno a příjmení (fyzická osoba podnikatel). */
  legalName: string;
  /** person = fyzická osoba podnikatel, company = právnická osoba. */
  legalForm: 'person' | 'company';
  /** IČO – 8 číslic s kontrolou modulo 11. */
  ico: string;
  /** DIČ ve tvaru CZ + 8–10 číslic; prázdné = nemá. */
  dic: string;
  /** Plátce DPH – pak je DIČ povinné. */
  vatPayer: boolean;
  /** Sídlo (u fyzické osoby místo podnikání). */
  registeredAddress: PostalAddress;
  /** Údaj o zápisu, např. „Společnost zapsaná v obchodním rejstříku vedeném Krajským soudem v Brně, oddíl C, vložka 12345“. */
  registryNote: string;
  /** Adresa provozovny, pokud se liší od sídla (prázdná = stejná jako sídlo). */
  placeAddress: PostalAddress;
  phone: string;
  email: string;
  web: string;
  /** E-mail pro faktury od platformy. */
  invoiceEmail: string;
}

export interface Settings {
  clinicName: string;
  clinicTagline: string;
  senderName: string;
  senderEmail: string;
  /** Fakturační údaje provozovny. */
  business: BusinessProfile;
  bookingRules: BookingRules;
  policy: CancellationPolicy;
  /**
   * Dřívější storno podmínky: každá změna podmínek uloží předchozí znění s časem, do kdy platilo.
   * Rezervace se řídí podmínkami platnými v době, kdy vznikla (obchodní podmínky čl. 17).
   */
  policyHistory?: { until: LocalDateTime; policy: CancellationPolicy }[];
  waitlist: WaitlistSettings;
  reminders: ReminderSettings;
  creditBonus: CreditBonusRule[];
  payments: PaymentSettings;
  features: FeatureSettings;
  messaging: MessagingSettings;
  /** Názvosloví oboru (skloňované tvary). */
  terms: TermsSettings;
  /** Zapnuté části systému. */
  modules: ModuleSettings;
  branding: BrandingSettings;
  legal: LegalSettings;
  /** Šablona oboru, ze které provozovna vznikla (fyzio, masaze, fitness, beauty, prazdna…). */
  preset?: string;
  /** Testovací hodiny – null znamená skutečný čas. */
  simulatedNow: LocalDateTime | null;
}

export interface AuditEntry {
  id: Id;
  at: LocalDateTime;
  actor: string;
  action: string;
  detail: string;
  bookingId?: Id;
  clientId?: Id;
}

export interface ClinicState {
  schema: number;
  settings: Settings;
  categories: Category[];
  services: Service[];
  rooms: Room[];
  therapists: Therapist[];
  timeOff: TimeOff[];
  groupTemplates: GroupTemplate[];
  /** Zrušené termíny skupinových lekcí (id termínu). */
  cancelledSessions: Id[];
  packageTemplates: PackageTemplate[];
  clients: Client[];
  packages: ClientPackage[];
  bookings: Booking[];
  makeups: MakeupRight[];
  ledger: LedgerEntry[];
  payments: PaymentRecord[];
  paymentRequests: PaymentRequest[];
  /** Příchozí platby z účtu provozovny (párování podle VS a jména). */
  bankPayments: BankPayment[];
  waitlist: WaitlistEntry[];
  messages: Message[];
  templates: MessageTemplate[];
  campaigns: Campaign[];
  audit: AuditEntry[];
  /** Kdy byla vygenerována ukázková data (null = vlastní data). */
  demoSeededAt: LocalDateTime | null;
}

export type ActorRole = 'owner' | 'reception' | 'therapist' | 'client';

export interface Actor {
  role: ActorRole;
  name: string;
  clientId?: Id;
  therapistId?: Id;
}

export interface Ctx {
  now: LocalDateTime;
  actor: Actor;
}

export type CommandResult<R = undefined> =
  | { ok: true; value: R; notices: string[] }
  | { ok: false; error: string };

export type Command<I, R = undefined> = (draft: ClinicState, input: I, ctx: Ctx) => CommandResult<R>;
