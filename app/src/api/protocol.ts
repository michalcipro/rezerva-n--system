import type { ActorRole, BrandingSettings, BusinessProfile, ClinicState, TermsSettings } from '../domain/types';
import type { LicensePlan, LicenseState, LicenseStatus, LicenseView } from './license';

/** Datové tvary API mezi aplikací v prohlížeči a serverem (sdílené oběma stranami). */

export type StaffRole = Exclude<ActorRole, 'client'>;

export interface SessionInfo {
  user: { id: string; email: string };
  clinicId: string | null;
  clinicName: string;
  /** Provozovna podle adresy (null = správa platformy bez provozovny). */
  tenant: { slug: string; name: string } | null;
  /** Vlastník platformy (správa provozoven a licencí, podpora v provozovnách). */
  platformAdmin: boolean;
  /** Licence provozovny (personál ji vidí celou, klient jen stav). */
  license: LicenseView | null;
  /** null = přihlášený uživatel zatím nemá roli (klient se musí zaregistrovat). */
  role: ActorRole | null;
  /** Jméno pro záznamy v historii (personál) nebo jméno klienta. */
  name: string;
  therapistId: string | null;
  clientId: string | null;
  needsRegistration: boolean;
}

/** GET /platform/mail – stav odesílání e-mailů z aplikace (pozvánky, potvrzení, připomínky). */
export interface MailStatus {
  /** Server má klíč a adresu odesílatele. */
  configured: boolean;
  /** Poskytovatel e-mailů klíč přijal (u nenastaveného odesílání false). */
  ok: boolean;
  /** Co je špatně a co s tím; u ok prázdné. */
  detail: string;
  /** Dočasná potíž – stačí zkusit později. */
  transient: boolean;
}

/** Provozovna přihlášeného uživatele (centrální přihlášení <base>prihlaseni). */
export interface MyTenant {
  slug: string;
  name: string;
  /** Role v provozovně: personál, nebo klient (propojená karta v kartotéce). */
  role: ActorRole;
}

/** GET /me – kdo je přihlášený a do kterých provozoven smí. */
export interface MeResponse {
  email: string;
  platformAdmin: boolean;
  /** Nejdřív personál (majitel, recepce, terapeut), potom klient; v rámci role podle názvu. */
  tenants: MyTenant[];
}

export interface ChunkData {
  key: string;
  /** null = část byla smazána */
  data: unknown | null;
}

/** Personál dostává stav po částech (dočítá jen změny), klient svůj pohled jako celek. */
export type StatePayload =
  | { kind: 'chunks'; version: number; chunks: ChunkData[] }
  | { kind: 'client'; version: number; state: ClinicState; hash: string }
  | { kind: 'unchanged'; version: number };

export interface CommandRequest {
  name: string;
  input: unknown;
  /** Určuje ID nových záznamů – prohlížeč a server tak vytvoří stejné identifikátory. */
  commandId: string;
}

export type CommandResponse =
  | { ok: true; value: unknown; notices: string[]; version: number; changes?: ChunkData[] }
  | { ok: false; error: string; version: number };

export interface RegisterRequest {
  firstName: string;
  lastName: string;
  phone: string;
  birthDate?: string | null;
  consents: { gdpr: boolean; health: boolean; marketingEmail: boolean; sms: boolean };
}

export interface MemberView {
  userId: string;
  email: string;
  role: StaffRole;
  therapistId: string | null;
  displayName: string;
}

export interface AddMemberRequest {
  email: string;
  role: StaffRole;
  therapistId?: string | null;
  displayName: string;
}

/**
 * Údaje podnikatele z ARES (GET /api/ares?ico=…) – doplní formulář fakturačních údajů, uloží je až majitel.
 * Údaj o zápisu je prázdný, když ho ARES neuvádí.
 */
export type AresCompany = Pick<BusinessProfile, 'ico' | 'legalName' | 'legalForm' | 'dic' | 'vatPayer' | 'registeredAddress' | 'registryNote'>;

export interface ApiError {
  error: string;
  code?: 'unauthorized' | 'forbidden' | 'not_found' | 'bad_request' | 'conflict' | 'rate_limited' | 'server_error' | 'license';
}

/* ------------------------------------------------------------------ */
/* Platforma: více provozoven a licence                                */
/* ------------------------------------------------------------------ */

/** Veřejné údaje provozovny pro přihlašovací stránku (bez přihlášení). */
export interface PublicTenant {
  slug: string;
  name: string;
  tagline: string;
  branding: BrandingSettings;
  terms: TermsSettings;
  /** Má provozovna vlastní obchodní podmínky / zásady ochrany údajů? */
  legal: { terms: boolean; privacy: boolean };
  license: { state: LicenseState };
  /** Identifikace podnikatele pro web (§ 435 OZ): firma, sídlo, IČO, zápis v rejstříku; prázdné, dokud nejsou údaje úplné. */
  identity?: string[];
}

/** Jednorázový přihlašovací odkaz pro majitele provozovny (POST /platform/tenants/:id/login-link). */
export interface LoginLinkResponse {
  url: string;
  email: string;
  /** Jak dlouho odkaz platí (hodiny) – podle nastavení přihlašování. */
  validHours: number;
}

export interface LegalDocument {
  doc: 'terms' | 'privacy';
  title: string;
  /** Markdown */
  text: string;
  updatedAt: string | null;
}

export interface TenantLicense {
  plan: LicensePlan;
  status: LicenseStatus;
  validUntil: string | null;
  note: string;
}

/** Provozovna v konzoli vlastníka platformy. */
export interface PlatformTenant {
  id: string;
  slug: string;
  name: string;
  createdAt: string;
  license: TenantLicense;
  licenseView: LicenseView;
  domains: string[];
  members: number;
  clientAccounts: number;
  lastChangeAt: string | null;
  owners: { email: string; name: string }[];
}

export interface CreateTenantRequest {
  name: string;
  slug: string;
  preset: string;
  ownerName: string;
  ownerEmail: string;
  plan: LicensePlan;
  /** YYYY-MM-DD; null = bez omezení */
  validUntil: string | null;
}

/**
 * Pozvánka majitele e-mailem (adresa provozovny, přihlášení kódem, první kroky):
 * odeslaná / server nemá nastavené odesílání e-mailů nebo adresu aplikace / odeslání selhalo.
 */
export type InviteStatus = 'sent' | 'not_configured' | 'failed';

/** Odpověď na POST /platform/tenants – založení neshodí ani nepovedená pozvánka. */
export interface CreateTenantResponse extends PlatformTenant {
  invite: InviteStatus;
}

/** Odpověď na POST /platform/tenants/:id/invite (pozvánka znovu všem majitelům provozovny). */
export interface InviteResponse {
  invite: InviteStatus;
  /** E-maily majitelů, kterým pozvánka patří. */
  to: string[];
}

export interface UpdateTenantRequest {
  name?: string;
  slug?: string;
  plan?: LicensePlan;
  status?: LicenseStatus;
  validUntil?: string | null;
  note?: string;
}
