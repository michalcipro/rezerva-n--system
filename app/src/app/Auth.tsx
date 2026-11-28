import { useEffect, useId, useState, type FormEvent } from 'react';
import { AuthError, cancelRedirectLogin, canUsePassword, confirmRedirectLogin, devLogin, passwordProblem, pendingRedirectLogin, requestCode, setPassword, signInWithPassword, takeRedirectError, verifyCode } from '../api/auth';
import { ApiError } from '../api/client';
import { BASE_PATH, DEV_LOGIN, PLATFORM_LOGO, PLATFORM_NAME, SUPABASE_URL, SUPPORT_EMAIL } from '../api/config';
import type { MyTenant } from '../api/protocol';
import { tenantUrl } from '../api/tenant';
import { SMS_ENABLED } from '../engine/channels';
import { useStore } from '../store/hooks';
import { logout, registerClient } from '../store/server';
import { Button, Callout, Checkbox, Field, Icon, Input } from '../ui';
import { LegalLink } from './Legal';
import { openPasswordDialog } from './PasswordDialog';
import './auth.css';

/** Přihlašovací a registrační obrazovky ostrého provozu. */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_SECONDS = 60;
/** Přihlášení heslem jen se Supabase Auth (lokální vývojové přihlášení hesla nemá). */
const PASSWORDS = !!SUPABASE_URL;

function message(e: unknown): string {
  if (e instanceof AuthError || e instanceof ApiError) return e.message;
  return 'Něco se nepovedlo. Zkuste to prosím znovu.';
}

/** Logo nebo název provozovny podle adresy; na /platforma a /prihlaseni název platformy. */
function Brand(): JSX.Element {
  const tenant = useStore((s) => s.tenant);
  const platform = useStore((s) => s.platform);
  const hub = useStore((s) => s.hub);
  const name = platform || hub ? PLATFORM_NAME : tenant?.name || '';
  return (
    <div className="auth__brand">
      {(platform || hub) && PLATFORM_LOGO ? (
        <img src={PLATFORM_LOGO} alt={name} className="auth__logo auth__logo--platform" />
      ) : tenant?.branding.logo && !platform && !hub ? (
        <img src={tenant.branding.logo} alt={name} className="auth__logo" />
      ) : (
        <span className="auth__wordmark">{name}</span>
      )}
      <span className="auth__tagline">{platform ? 'správa platformy' : hub ? 'rezervační systém' : 'online rezervace'}</span>
    </div>
  );
}

/** E-mail zadaný na úvodní stránce platformy – přihlášení na /prihlaseni pošle kód rovnou. */
const LOGIN_EMAIL_KEY = 'prihlaseni-email';

function takeLandingEmail(): string | null {
  try {
    const v = sessionStorage.getItem(LOGIN_EMAIL_KEY);
    if (v !== null) sessionStorage.removeItem(LOGIN_EMAIL_KEY);
    const normalized = (v ?? '').trim().toLowerCase();
    return EMAIL_RE.test(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

function SupportLink(): JSX.Element | null {
  if (!SUPPORT_EMAIL) return null;
  return <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>;
}

const DEV_USERS: { email: string; label: string }[] = [
  { email: 'platforma@pohyb.local', label: 'Vlastník platformy' },
  { email: 'majitelka@pohyb.local', label: 'Majitelka' },
  { email: 'recepce@pohyb.local', label: 'Recepce' },
  { email: 'terapeut@pohyb.local', label: 'Terapeut' },
  { email: 'martin.dvorak@example.com', label: 'Klient Martin' },
  { email: 'novy.klient@example.com', label: 'Nový klient' },
];

export function LoginScreen(): JSX.Element {
  const platform = useStore((s) => s.platform);
  const hub = useStore((s) => s.hub);
  const licenseState = useStore((s) => s.tenant?.license.state);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPasswordValue] = useState('');
  const [busy, setBusy] = useState(false);
  /** Která akce právě běží (točí se jen její tlačítko). */
  const [action, setAction] = useState<'password' | 'code'>('code');
  const [error, setError] = useState<string | null>(() => takeRedirectError());
  /** U kterého pole se chyba ukáže. */
  const [errorAt, setErrorAt] = useState<'email' | 'password'>('email');
  const [cooldown, setCooldown] = useState(0);
  const titleId = useId();

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const id = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  const send = async (e?: FormEvent, preset?: string): Promise<void> => {
    e?.preventDefault();
    const normalized = (preset ?? email).trim().toLowerCase();
    setErrorAt('email');
    if (!EMAIL_RE.test(normalized)) {
      setError(PASSWORDS ? 'Zadejte prosím e-mail – pošleme na něj přihlašovací kód.' : 'Zadejte prosím platný e-mail.');
      return;
    }
    setBusy(true);
    setAction('code');
    setError(null);
    try {
      // lokální vývoj bez Supabase: přihlásit rovnou (žádný e-mail se neposílá)
      if (DEV_LOGIN && !SUPABASE_URL) {
        await devLogin(normalized);
        return;
      }
      await requestCode(normalized);
      setEmail(normalized);
      setStep('code');
      setCode('');
      setCooldown(RESEND_SECONDS);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  // e-mail z úvodní stránky platformy: kód poslat hned (jen jednou – hodnota se při čtení smaže)
  useEffect(() => {
    if (!hub) return;
    const landing = takeLandingEmail();
    if (!landing) return;
    setEmail(landing);
    void send(undefined, landing);
  }, [hub]);

  /** Přihlášení e-mailem a heslem. */
  const signIn = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const normalized = email.trim().toLowerCase();
    if (!EMAIL_RE.test(normalized)) {
      setErrorAt('email');
      setError('Zadejte prosím platný e-mail.');
      return;
    }
    setErrorAt('password');
    if (!password) {
      setError('Zadejte prosím heslo. Pokud ho ještě nemáte, nechte si níže poslat kód e-mailem.');
      return;
    }
    setBusy(true);
    setAction('password');
    setError(null);
    try {
      await signInWithPassword(normalized, password);
      // po přihlášení se aplikace načte sama (změna přihlášení)
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const digits = code.replace(/\s/g, '');
    setErrorAt('email');
    if (!/^\d{6,10}$/.test(digits)) {
      setError('Kód má 8 číslic – najdete ho v e-mailu.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await verifyCode(email, digits);
      // po přihlášení se aplikace načte sama (změna přihlášení)
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  const dev = async (devEmail: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await devLogin(devEmail);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <section className="auth__card" aria-labelledby={titleId}>
        <Brand />
        {step === 'email' ? (
          <form className="auth__form" onSubmit={(e) => void (PASSWORDS ? signIn(e) : send(e))} noValidate>
            <h1 id={titleId} className="auth__title">
              Přihlášení
            </h1>
            <p className="auth__lead">
              {PASSWORDS
                ? platform
                  ? 'Správa provozoven a licencí – jen pro vlastníka platformy.'
                  : hub
                    ? 'Pro provozovny, jejich týmy i klienty.'
                    : 'Přihlaste se e-mailem a heslem. Jste tu poprvé? Nechte si poslat kód e-mailem.'
                : platform
                  ? 'Správa provozoven a licencí. Přihlaste se e-mailem vlastníka platformy – pošleme vám jednorázový kód.'
                  : 'Zadejte svůj e-mail. Pošleme vám jednorázový kód – žádné heslo si nemusíte pamatovat.'}
            </p>
            {!platform && (licenseState === 'blocked' || licenseState === 'readonly') && (
              <Callout tone="warning" icon="info">
                {licenseState === 'blocked'
                  ? 'Online rezervace jsou dočasně nedostupné. Kontaktujte prosím provozovnu.'
                  : 'Nové online rezervace teď nejdou. Přihlásit se můžete kvůli svým termínům, nebo kontaktujte provozovnu.'}
              </Callout>
            )}
            <Field label="E-mail" error={errorAt === 'email' ? (error ?? undefined) : undefined}>
              <Input
                type="email"
                inputMode="email"
                autoComplete={PASSWORDS ? 'username' : 'email'}
                autoFocus
                value={email}
                onValueChange={setEmail}
                placeholder="jmeno@example.cz"
                size="lg"
              />
            </Field>
            {PASSWORDS ? (
              <>
                <Field label="Heslo" error={errorAt === 'password' ? (error ?? undefined) : undefined}>
                  <Input type="password" autoComplete="current-password" value={password} onValueChange={setPasswordValue} size="lg" />
                </Field>
                <Button type="submit" variant="primary" size="lg" full loading={busy && action === 'password'} disabled={busy}>
                  Přihlásit se
                </Button>
                <p className="auth__or">
                  <span>Poprvé, nebo bez hesla?</span>
                </p>
                <Button type="button" variant="secondary" size="lg" full icon="mail" loading={busy && action === 'code'} disabled={busy} onClick={() => void send()}>
                  Poslat přihlašovací kód e-mailem
                </Button>
                <p className="auth__note">
                  Kód přijde na e-mail vyplněný nahoře{hub || platform ? '.' : ' – nový účet se založí sám.'} Heslo si pak nastavíte po přihlášení.
                </p>
              </>
            ) : (
              <Button type="submit" variant="primary" size="lg" full loading={busy} icon="mail">
                Poslat přihlašovací kód
              </Button>
            )}
            {hub ? (
              <p className="auth__note">
                Přístup pro novou provozovnu zakládáme na požádání{SUPPORT_EMAIL ? ' – napište na ' : '.'}
                {SUPPORT_EMAIL && (
                  <>
                    <SupportLink />.
                  </>
                )}
              </p>
            ) : (
              !PASSWORDS && <p className="auth__note">Jste u nás poprvé? Stačí zadat e-mail – účet se založí po ověření kódu.</p>
            )}
          </form>
        ) : (
          <form className="auth__form" onSubmit={(e) => void verify(e)} noValidate>
            <h1 id={titleId} className="auth__title">
              Zkontrolujte e-mail
            </h1>
            <p className="auth__lead">
              E-mail jsme poslali na <strong>{email}</strong>. Klikněte v něm na odkaz pro přihlášení, nebo sem opište kód, pokud ho
              e-mail obsahuje. Pokud e-mail nevidíte, podívejte se i do složky s nevyžádanou poštou.
            </p>
            <Field label="Přihlašovací kód" error={error ?? undefined} hint="8 číslic z e-mailu, platí 1 hodinu.">
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                value={code}
                onValueChange={(v) => setCode(v.replace(/[^\d\s]/g, '').slice(0, 12))}
                placeholder="12345678"
                size="lg"
                className="auth__code"
              />
            </Field>
            <Button type="submit" variant="primary" size="lg" full loading={busy}>
              Přihlásit se
            </Button>
            <div className="auth__row">
              <Button type="button" variant="ghost" size="sm" icon="arrowLeft" onClick={() => setStep('email')} disabled={busy}>
                Jiný e-mail
              </Button>
              <Button type="button" variant="ghost" size="sm" icon="refresh" onClick={() => void send()} disabled={busy || cooldown > 0}>
                {cooldown > 0 ? `Poslat znovu (${cooldown} s)` : 'Poslat kód znovu'}
              </Button>
            </div>
          </form>
        )}
        {DEV_LOGIN && (
          <div className="auth__dev" role="group" aria-label="Vývojové přihlášení">
            <p className="auth__dev-title">
              <Icon name="zap" size={14} /> Vývojové přihlášení (jen lokálně, bez e-mailu)
            </p>
            <div className="auth__dev-buttons">
              {DEV_USERS.map((u) => (
                <Button key={u.email} size="sm" variant="secondary" onClick={() => void dev(u.email)} disabled={busy}>
                  {u.label}
                </Button>
              ))}
            </div>
          </div>
        )}
      </section>
      <p className="auth__footer">
        <LegalLink doc="privacy">Ochrana osobních údajů</LegalLink>
        <span aria-hidden="true"> · </span>
        <LegalLink doc="terms">Obchodní podmínky</LegalLink>
      </p>
      <TenantIdentity />
    </main>
  );
}

/**
 * Nepřihlášený uživatel: přihlašovací obrazovka. Výjimka je přihlašovací odkaz z e-mailu, o který tento
 * prohlížeč nežádal (api/auth.ts – ochrana proti podstrčenému přihlášení): ten se převezme až po potvrzení.
 */
export function SignedOutScreen(): JSX.Element {
  const [link, setLink] = useState(pendingRedirectLogin);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  if (!link) return <LoginScreen />;
  return (
    <main className="auth">
      <section className="auth__card" aria-labelledby={titleId}>
        <Brand />
        <div className="auth__form">
          <h1 id={titleId} className="auth__title">
            {link.email ? `Přihlásit se jako ${link.email}?` : 'Přihlásit se odkazem z e-mailu?'}
          </h1>
          <p className="auth__lead">Otevřeli jste přihlašovací odkaz. Pokračujte, jen pokud je e-mail váš a o přihlášení jste žádali vy. Jinak zvolte Zrušit.</p>
          {link.current && link.current !== link.email && (
            <Callout tone="warning" icon="info">
              Teď jste přihlášeni jako <strong>{link.current}</strong>. Pokračováním se přihlášení přepne.
            </Callout>
          )}
          <Button
            type="button"
            variant="primary"
            size="lg"
            full
            loading={busy}
            onClick={() => {
              setBusy(true);
              // po přihlášení se aplikace načte sama (změna přihlášení)
              confirmRedirectLogin();
            }}
          >
            Přihlásit
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              cancelRedirectLogin();
              setLink(null);
            }}
          >
            Zrušit
          </Button>
        </div>
      </section>
    </main>
  );
}

const ROLE_LABEL: Record<MyTenant['role'], string> = {
  owner: 'Majitel – správa provozovny',
  reception: 'Recepce',
  therapist: 'Člen týmu',
  client: 'Moje rezervace',
};

/** Centrální přihlášení: výběr provozovny po přihlášení (jediná provozovna se otevře rovnou). */
export function HubScreen(): JSX.Element {
  const me = useStore((s) => s.me);
  const titleId = useId();
  const tenants = me?.tenants ?? [];
  const any = tenants.length > 0 || !!me?.platformAdmin;
  const host = typeof location !== 'undefined' ? location.host : '';
  return (
    <main className="auth">
      <section className="auth__card" aria-labelledby={titleId}>
        <Brand />
        <div className="auth__form">
          <h1 id={titleId} className="auth__title">
            {any ? 'Kam chcete pokračovat?' : 'Žádná provozovna'}
          </h1>
          <p className="auth__lead">
            Přihlášeno jako <strong>{me?.email}</strong>.
          </p>
          {any ? (
            <ul className="hub__list">
              {tenants.map((t) => (
                <li key={t.slug}>
                  <a className="hub__item" href={tenantUrl(t.slug)}>
                    <span className="hub__text">
                      <span className="hub__name">{t.name}</span>
                      <span className="hub__meta">
                        {ROLE_LABEL[t.role]} · {host}
                        {BASE_PATH}
                        {t.slug}
                      </span>
                    </span>
                    <Icon name="chevronRight" size={16} />
                  </a>
                </li>
              ))}
              {me?.platformAdmin && (
                <li>
                  <a className="hub__item" href={tenantUrl('platforma')}>
                    <span className="hub__text">
                      <span className="hub__name">Správa platformy</span>
                      <span className="hub__meta">Provozovny, licence a přístupy majitelů</span>
                    </span>
                    <Icon name="chevronRight" size={16} />
                  </a>
                </li>
              )}
            </ul>
          ) : (
            <Callout tone="info" icon="info">
              K tomuto e-mailu zatím nemáme žádnou provozovnu. Přihlaste se e-mailem, na který vám přišla pozvánka
              {SUPPORT_EMAIL ? (
                <>
                  , nebo napište na <SupportLink />.
                </>
              ) : (
                '.'
              )}
            </Callout>
          )}
          <div className="auth__row">
            <Button type="button" variant="ghost" size="sm" icon="logout" onClick={() => void logout()}>
              Odhlásit se
            </Button>
            {canUsePassword() && (
              <Button type="button" variant="ghost" size="sm" icon="lock" onClick={openPasswordDialog}>
                Heslo
              </Button>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}

/** Identifikace provozovny na její přihlašovací stránce (§ 435 občanského zákoníku). */
function TenantIdentity(): JSX.Element | null {
  const identity = useStore((s) => (s.platform ? undefined : s.tenant?.identity));
  if (!identity?.length) return null;
  return (
    <p className="auth__identity">
      {identity.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </p>
  );
}

export function RegisterScreen(): JSX.Element {
  const session = useStore((s) => s.session);
  const [form, setForm] = useState({ firstName: '', lastName: '', phone: '', birthDate: '' });
  const [consents, setConsents] = useState({ gdpr: false, health: false, marketingEmail: false, sms: false });
  /** Nepovinné heslo pro příští přihlášení (bez něj kódem z e-mailu). */
  const [password, setPasswordValue] = useState('');
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const withPassword = canUsePassword();

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!form.firstName.trim() || !form.lastName.trim()) {
      setError('Vyplňte prosím jméno i příjmení.');
      return;
    }
    const problem = withPassword && password && !passwordSaved ? passwordProblem(password) : null;
    if (problem) {
      setError(problem);
      return;
    }
    if (!consents.gdpr) {
      setError('Bez potvrzení podmínek a zásad ochrany osobních údajů registraci nelze dokončit.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // heslo nejdřív: když ho služba odmítne (slabé, z úniku dat), registrace se nedokončí a jde ho opravit
      if (withPassword && password && !passwordSaved) {
        await setPassword(password);
        setPasswordSaved(true);
      }
      await registerClient({
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        phone: form.phone.trim(),
        birthDate: form.birthDate || null,
        consents,
      });
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <section className="auth__card auth__card--wide" aria-labelledby={titleId}>
        <Brand />
        <form className="auth__form" onSubmit={(e) => void submit(e)} noValidate>
          <h1 id={titleId} className="auth__title">
            Dokončení registrace
          </h1>
          <p className="auth__lead">
            E-mail <strong>{session?.user.email}</strong> zatím u nás nemá kartu klienta. Doplňte prosím pár údajů – pak si můžete
            rovnou rezervovat termín.
          </p>
          <div className="auth__grid">
            <Field label="Jméno">
              <Input autoComplete="given-name" value={form.firstName} onValueChange={(v) => setForm({ ...form, firstName: v })} />
            </Field>
            <Field label="Příjmení">
              <Input autoComplete="family-name" value={form.lastName} onValueChange={(v) => setForm({ ...form, lastName: v })} />
            </Field>
            <Field label="Telefon" optional hint="Pro domluvu změn termínu.">
              <Input type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onValueChange={(v) => setForm({ ...form, phone: v })} placeholder="777 123 456" />
            </Field>
            <Field label="Datum narození" optional>
              <Input type="date" autoComplete="bday" value={form.birthDate} onValueChange={(v) => setForm({ ...form, birthDate: v })} />
            </Field>
          </div>
          {withPassword && (
            <Field label="Heslo" optional hint="Pro příští přihlášení: aspoň 10 znaků, písmena i číslice. Bez hesla se přihlásíte kódem z e-mailu.">
              <Input
                type="password"
                autoComplete="new-password"
                value={password}
                onValueChange={(v) => {
                  setPasswordValue(v);
                  setPasswordSaved(false);
                }}
              />
            </Field>
          )}
          <fieldset className="auth__consents">
            <legend className="auth__legend">Souhlasy</legend>
            <Checkbox
              checked={consents.gdpr}
              onChange={(v) => setConsents({ ...consents, gdpr: v })}
              label={
                <>
                  Souhlasím s{' '}
                  <LegalLink doc="terms">obchodními podmínkami</LegalLink>{' '}
                  a beru na vědomí{' '}
                  <LegalLink doc="privacy">zásady ochrany osobních údajů</LegalLink>
                  .
                </>
              }
              description="Povinné – bez toho nelze vést rezervace."
            />
            <Checkbox
              checked={consents.health}
              onChange={(v) => setConsents({ ...consents, health: v })}
              label="Souhlasím se zpracováním údajů o mém zdravotním stavu pro účely terapie."
              description="Nepovinné. Terapeutovi pomůže znát vaše obtíže předem; souhlas můžete kdykoli odvolat v účtu."
            />
            {SMS_ENABLED && (
              <Checkbox
                checked={consents.sms}
                onChange={(v) => setConsents({ ...consents, sms: v })}
                label="Chci dostávat SMS připomínky termínů."
                description="Nepovinné. Připomínky e-mailem chodí vždy."
              />
            )}
            <Checkbox
              checked={consents.marketingEmail}
              onChange={(v) => setConsents({ ...consents, marketingEmail: v })}
              label="Chci dostávat novinky a nabídky e-mailem."
              description="Nepovinné. Odhlásit se můžete jedním kliknutím v každém e-mailu nebo v účtu."
            />
          </fieldset>
          {error && (
            <p className="auth__error" role="alert">
              <Icon name="alertCircle" size={16} /> {error}
            </p>
          )}
          <Button type="submit" variant="primary" size="lg" full loading={busy}>
            Dokončit registraci
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => void logout()} disabled={busy}>
            Přihlásit se jiným e-mailem
          </Button>
        </form>
      </section>
    </main>
  );
}
