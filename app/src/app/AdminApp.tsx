import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ActorRole, ClinicState } from '../domain/types';
import { MODULE_OFF, moduleOn } from '../engine/modules';
import { clientName } from '../engine/selectors';
import type { Terms } from '../engine/terms';
import { CalendarScreen, NewBookingDialog } from '../screens/calendar';
import { ClientDetailScreen, ClientsScreen } from '../screens/clients';
import { CommsScreen } from '../screens/comms';
import { GroupsScreen } from '../screens/groups';
import { PackagesScreen, ServicesScreen, SettingsScreen, TeamScreen } from '../screens/settings';
import { DashboardScreen, StatsScreen } from '../screens/stats';
import { VisitsScreen } from '../screens/visits';
import { useClinic, useTerms } from '../store/hooks';
import { navigate, useSession, type AdminRoute } from '../store/session';
import { SERVER_MODE } from '../api/config';
import { useStore } from '../store/hooks';
import { logout } from '../store/server';
import { AppShell, Avatar, Button, EmptyState, Icon, IconButton, Kbd, cx, type IconName } from '../ui';
import { TenantBrand } from '../components/TenantBrand';
import { LicenseBanner } from './LicenseBanner';
import { canUsePassword } from '../api/auth';
import { openPasswordDialog } from './PasswordDialog';
import { TestBar, useTestPersonName } from './TestBar';

/** Ostrý provoz: upozornění na výpadek spojení se serverem. */
export function SyncBanner(): JSX.Element | null {
  const sync = useStore((s) => s.sync);
  const pending = useStore((s) => s.pending);
  if (sync !== 'offline') return null;
  return (
    <div className="sync-banner" role="status">
      <Icon name="alert" size={16} />
      <span>
        Bez spojení se serverem.{' '}
        {pending ? `Neuložené změny (${pending}) se odešlou, jakmile bude spojení zpět.` : 'Zobrazená data nemusí být aktuální.'}
      </span>
    </div>
  );
}

type NavId = Exclude<AdminRoute['name'], 'klient'>;

const NAV: { id: NavId; label: string; icon: IconName }[] = [
  { id: 'prehled', label: 'Přehled', icon: 'home' },
  { id: 'kalendar', label: 'Kalendář', icon: 'calendar' },
  { id: 'skupiny', label: 'Skupinové lekce', icon: 'dumbbell' },
  { id: 'klienti', label: 'Klienti', icon: 'users' },
  { id: 'vstupy', label: 'Vstupy a platby', icon: 'receipt' },
  { id: 'permanentky', label: 'Permanentky a kredity', icon: 'ticket' },
  { id: 'sluzby', label: 'Služby a ceník', icon: 'briefcase' },
  { id: 'tym', label: 'Tým a směny', icon: 'clock' },
  { id: 'komunikace', label: 'Komunikace', icon: 'mail' },
  { id: 'statistiky', label: 'Statistiky', icon: 'chart' },
  { id: 'nastaveni', label: 'Nastavení', icon: 'settings' },
];

const ACCESS: Record<ActorRole, NavId[]> = {
  owner: NAV.map((n) => n.id),
  reception: ['prehled', 'kalendar', 'skupiny', 'klienti', 'vstupy', 'permanentky', 'sluzby', 'tym', 'komunikace'],
  therapist: ['prehled', 'kalendar', 'skupiny', 'klienti', 'vstupy'],
  client: [],
};

/** Položky patřící k vypnutelnému modulu (Nastavení → Moduly) – vypnutý modul v menu není. */
function navModuleOn(clinic: ClinicState, id: NavId): boolean {
  if (id === 'skupiny') return moduleOn(clinic, 'groups');
  if (id === 'permanentky') return moduleOn(clinic, 'packages') || moduleOn(clinic, 'credit');
  return true;
}

const roleLabels = (words: Terms): Record<ActorRole, string> => ({ owner: 'majitel', reception: 'recepce', therapist: words.staff.nom, client: 'klient' });

/**
 * Hledání klienta. Na počítači pole v horní liště (⌘K). Varianta `bar` je v jedné liště s menu na telefonu
 * a tabletu: na tabletu pole, na telefonu ikona, která pole rozbalí přes lištu.
 */
function GlobalSearch({ bar = false }: { bar?: boolean }): JSX.Element {
  const clinic = useClinic();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const uid = useId();
  const inputId = `gs-input${uid}`;
  const resultsId = `gs-results${uid}`;

  useEffect(() => {
    if (bar) return;
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bar]);

  useEffect(() => {
    if (expanded) inputRef.current?.focus();
  }, [expanded]);

  const results = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (term.length < 2) return [];
    const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const t = norm(term);
    return clinic.clients
      .filter((c) => norm(c.firstName + ' ' + c.lastName).includes(t) || norm(c.lastName + ' ' + c.firstName).includes(t) || c.email.includes(term) || c.phone.replace(/\s/g, '').includes(term.replace(/\s/g, '')))
      .slice(0, 7);
  }, [q, clinic.clients]);

  const close = (): void => {
    setOpen(false);
    setExpanded(false);
  };

  const go = (id: string): void => {
    navigate({ name: 'klient', clientId: id });
    setQ('');
    close();
    inputRef.current?.blur();
  };

  return (
    <div className={cx('gs', bar && 'gs--bar', expanded && 'is-open')} role="search">
      {bar && <IconButton icon="search" label="Hledat klienta" className="gs__toggle" onClick={() => setExpanded(true)} />}
      <div className="gs__field">
        <label htmlFor={inputId} className="visually-hidden">Hledat klienta</label>
        <span className="gs__icon" aria-hidden="true"><Icon name="search" size={16} /></span>
        <input
          ref={inputRef}
          id={inputId}
          className="gs__input"
          placeholder={bar ? 'Hledat klienta' : 'Hledat klienta nebo rezervaci'}
          value={q}
          autoComplete="off"
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls={resultsId}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => {
            setOpen(false);
            if (!inputRef.current?.value) setExpanded(false);
          }, 150)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && results[active]) {
              e.preventDefault();
              go(results[active].id);
            } else if (e.key === 'Escape') {
              close();
            }
          }}
        />
        {!bar && <span className="gs__kbd" aria-hidden="true"><Kbd>⌘K</Kbd></span>}
        {bar && (
          <IconButton
            icon="x"
            size="sm"
            label="Zavřít hledání"
            className="gs__close"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQ('');
              close();
            }}
          />
        )}
        {open && q.trim().length >= 2 && (
          <ul id={resultsId} className="gs__results" role="listbox">
            {results.length === 0 && <li className="gs__empty">Žádný klient neodpovídá „{q}".</li>}
            {results.map((c, i) => (
              <li key={c.id} role="option" aria-selected={i === active}>
                <button type="button" className={'gs__result' + (i === active ? ' is-active' : '')} onMouseDown={(e) => e.preventDefault()} onClick={() => go(c.id)}>
                  <Avatar initials={(c.firstName[0] + c.lastName[0]).toUpperCase()} size="sm" tone="slate" />
                  <span className="gs__result-name">{clientName(c)}</span>
                  <span className="gs__result-meta">{c.phone || c.email}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function AdminApp(): JSX.Element {
  const clinic = useClinic();
  const session = useSession();
  const words = useTerms();
  const person = useTestPersonName();
  const [newBooking, setNewBooking] = useState(false);
  const allowed = ACCESS[session.role] ?? [];
  const route = session.route;
  const activeNav: NavId = route.name === 'klient' ? 'klienti' : route.name;
  const canSee = allowed.includes(activeNav);
  const moduleOff = !navModuleOn(clinic, activeNav);

  const nav = NAV.filter((n) => allowed.includes(n.id) && navModuleOn(clinic, n.id)).map((n) => ({
    ...n,
    // jen jedna ze dvou částí zapnutá: „Permanentky“, nebo „Kredit“
    label: n.id === 'permanentky' && !moduleOn(clinic, 'credit') ? 'Permanentky' : n.id === 'permanentky' && !moduleOn(clinic, 'packages') ? 'Kredit' : n.label,
    count: n.id === 'klienti' ? clinic.clients.length : undefined,
  }));

  let screen: JSX.Element;
  if (!canSee) {
    screen = (
      <div className="page">
      <EmptyState
        icon="lock"
        title="Sem tato role nemá přístup"
        text={SERVER_MODE ? `Statistiky a nastavení vidí jen majitel ${words.business.gen}.` : 'Statistiky a nastavení vidí jen majitel. Přepněte roli v testovacím panelu nebo pokračujte do kalendáře.'}
        action={<Button variant="primary" onClick={() => navigate({ name: 'kalendar' })}>Otevřít kalendář</Button>}
      />
      </div>
    );
  } else if (moduleOff) {
    screen = (
      <div className="page">
        <EmptyState
          icon="layers"
          title="Tato část je vypnutá"
          text={`${activeNav === 'skupiny' ? MODULE_OFF.groups : 'Permanentky i kredit jsou v nastavení vypnuté.'} Zapnout je lze v Nastavení → Moduly.`}
          action={<Button variant="primary" onClick={() => navigate({ name: 'kalendar' })}>Otevřít kalendář</Button>}
        />
      </div>
    );
  } else {
    switch (route.name) {
      case 'prehled':
        screen = <DashboardScreen />;
        break;
      case 'kalendar':
        screen = <CalendarScreen />;
        break;
      case 'skupiny':
        screen = <GroupsScreen />;
        break;
      case 'vstupy':
        screen = <VisitsScreen />;
        break;
      case 'klienti':
        screen = <ClientsScreen />;
        break;
      case 'klient':
        screen = <ClientDetailScreen clientId={route.clientId} />;
        break;
      case 'permanentky':
        screen = <PackagesScreen />;
        break;
      case 'sluzby':
        screen = <ServicesScreen />;
        break;
      case 'tym':
        screen = <TeamScreen />;
        break;
      case 'komunikace':
        screen = <CommsScreen />;
        break;
      case 'statistiky':
        screen = <StatsScreen />;
        break;
      case 'nastaveni':
        screen = <SettingsScreen />;
        break;
      default:
        screen = <CalendarScreen />;
    }
  }

  const initials = person
    .split(' ')
    .filter(Boolean)
    .slice(-2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();

  return (
    <>
      <AppShell
        banner={
          SERVER_MODE ? (
            <>
              <LicenseBanner audience="staff" />
              <SyncBanner />
            </>
          ) : (
            <TestBar />
          )
        }
        brand={SERVER_MODE ? <TenantBrand /> : undefined}
        mobileBrand={SERVER_MODE ? <TenantBrand compact /> : undefined}
        mobileActions={
          <>
            <GlobalSearch bar />
            <Button variant="primary" icon="plus" className="mbar-new mbar-new--full" onClick={() => setNewBooking(true)}>
              Nová rezervace
            </Button>
            <IconButton variant="primary" icon="plus" label="Nová rezervace" className="mbar-new mbar-new--icon" onClick={() => setNewBooking(true)} />
          </>
        }
        nav={nav}
        active={activeNav}
        onNavigate={(id) => navigate({ name: id as NavId } as AdminRoute)}
        topbar={
          <div className="topbar">
            <GlobalSearch />
            <div className="topbar__actions">
              <Button variant="primary" icon="plus" onClick={() => setNewBooking(true)}>
                Nová rezervace
              </Button>
            </div>
          </div>
        }
        sidebarFooter={
          <div className="sb-user">
            <Avatar initials={initials || 'TM'} tone="teal" size="sm" />
            <div className="sb-user__text">
              <span className="sb-user__name">{person}</span>
              <span className="sb-user__role">{roleLabels(words)[session.role]}</span>
            </div>
            {SERVER_MODE && canUsePassword() && <IconButton icon="lock" size="sm" variant="ghost" label="Heslo pro přihlášení" onClick={openPasswordDialog} />}
            {SERVER_MODE && (
              <IconButton icon="logout" size="sm" variant="ghost" label="Odhlásit se" className="sb-user__logout" onClick={() => void logout()} />
            )}
          </div>
        }
      >
        {screen}
      </AppShell>
      <NewBookingDialog open={newBooking} onClose={() => setNewBooking(false)} />
    </>
  );
}
