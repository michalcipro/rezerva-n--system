import { useEffect } from 'react';
import { SERVER_MODE } from '../api/config';
import { isPlatformRoute } from '../api/tenant';
import { Button, Spinner, Toaster } from '../ui';
import { useStore } from '../store/hooks';
import { useSession } from '../store/session';
import { initStore, runSystemProcesses } from '../store/store';
import { logout } from '../store/server';
import { PlatformConsole } from '../platform/PlatformConsole';
import { AdminApp } from './AdminApp';
import { applyBranding } from './branding';
import { HubScreen, RegisterScreen, SignedOutScreen } from './Auth';
import { ClientApp } from './ClientApp';
import { Onboarding } from './Onboarding';
import { PasswordDialog, PasswordOffer } from './PasswordDialog';

/** Běží stránka v rámu (iframe) jiné stránky? */
function isFramed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Správa (personál provozovny, konzole platformy) se v rámu cizí stránky neotevře – proti clickjackingu.
 * GitHub Pages neumí hlavičky X-Frame-Options ani CSP frame-ancestors (v <meta> neplatí). Přihlášení
 * a rezervace klientů se do rámu vložit smějí (provozovna si je může dát na svůj web).
 */
function FramedNotice(): JSX.Element {
  return (
    <div className="app-center" role="alert">
      <p className="app-center__title">Správa se uvnitř jiné stránky neotevírá</p>
      <p className="app-center__text">Z bezpečnostních důvodů ji otevřete v samostatném okně prohlížeče.</p>
      <div className="app-center__actions">
        <a className="btn btn--primary btn--md" href={location.href} target="_blank" rel="noopener noreferrer">
          Otevřít v novém okně
        </a>
      </div>
    </div>
  );
}

function useThemeAttribute(theme: 'system' | 'light' | 'dark'): void {
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = theme;
  }, [theme]);
}

export function App(): JSX.Element {
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const error = useStore((s) => s.error);
  const notFound = useStore((s) => s.notFound);
  const simulatedNow = useStore((s) => s.clinic?.settings.simulatedNow ?? null);
  const session = useSession();
  useThemeAttribute(session.theme);
  // vzhled provozovny (ostrý provoz): barva, název v záložce, ikona – i po změně v nastavení
  const branding = useStore((s) => s.clinic?.settings.branding ?? null);
  const clinicName = useStore((s) => s.clinic?.settings.clinicName ?? '');
  useEffect(() => {
    // testovací verze bez vlastního vzhledu zůstává beze změny
    if (clinicName && (SERVER_MODE || branding?.accent || branding?.logo)) applyBranding(branding, clinicName);
  }, [branding, clinicName]);

  useEffect(() => {
    void initStore();
  }, []);

  // automatické procesy: každou minutu a po posunu testovacích hodin (v ostrém provozu je spouští server)
  useEffect(() => {
    if (status !== 'ready' || SERVER_MODE) return undefined;
    runSystemProcesses();
    const id = setInterval(runSystemProcesses, 60_000);
    return () => clearInterval(id);
  }, [status, simulatedNow]);

  let body: JSX.Element;
  if (SERVER_MODE && isFramed() && (isPlatformRoute() || (status === 'ready' && session.role !== 'client'))) {
    body = <FramedNotice />;
  } else if (status === 'loading') {
    body = (
      <div className="app-center" role="status" aria-live="polite">
        <Spinner />
        <p className="app-center__text">Načítám data kliniky…</p>
      </div>
    );
  } else if (status === 'platform') {
    body = <PlatformConsole />;
  } else if (status === 'hub') {
    body = <HubScreen />;
  } else if (status === 'signed-out') {
    body = <SignedOutScreen />;
  } else if (status === 'register') {
    body = <RegisterScreen />;
  } else if (status === 'error') {
    body = (
      <div className="app-center" role="alert">
        <p className="app-center__title">{notFound ? 'Provozovna nenalezena' : 'Data se nepodařilo načíst'}</p>
        <p className="app-center__text">{error ?? 'Obnovte prosím stránku.'}</p>
        {SERVER_MODE && !notFound && (
          <div className="app-center__actions">
            <Button variant="primary" onClick={() => location.reload()}>
              Zkusit znovu
            </Button>
            <Button variant="ghost" onClick={() => void logout()}>
              Odhlásit se
            </Button>
          </div>
        )}
      </div>
    );
  } else if (status === 'empty') {
    body = <Onboarding />;
  } else {
    body = session.role === 'client' ? <ClientApp /> : <AdminApp />;
  }

  // heslo se samo nabídne personálu a vlastníkovi platformy; klient ho má v registraci a v účtu
  const me = useStore((s) => s.me);
  const offerPassword =
    SERVER_MODE &&
    (status === 'platform' ||
      (status === 'ready' && session.role !== 'client') ||
      (status === 'hub' && !!me && (me.platformAdmin || me.tenants.some((t) => t.role !== 'client'))));

  return (
    <>
      {body}
      {SERVER_MODE && <PasswordDialog />}
      {offerPassword && <PasswordOffer />}
      {busy && (
        <div className="app-busy" role="status" aria-live="polite">
          <div className="app-busy__card">
            <Spinner />
            <span>{busy}</span>
          </div>
        </div>
      )}
      <Toaster />
    </>
  );
}
