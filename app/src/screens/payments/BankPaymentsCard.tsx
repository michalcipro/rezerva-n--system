import { useEffect, useMemo, useRef, useState } from 'react';
import type { BankPayment, Id, LocalDate, PaymentRequest } from '../../domain/types';
import { parseStatement, sameAmount, type StatementResult } from '../../engine/bank';
import { assignBankPayment, bankImportSummary, ignoreBankPayment, importBankPayments, MAX_BANK_IMPORT, type BankImportReport } from '../../engine/commands';
import { countLabel, formatDate, formatMoney } from '../../engine/format';
import { moduleOn } from '../../engine/modules';
import { clientName, getClient } from '../../engine/selectors';
import { addDays, dateOf } from '../../engine/time';
import { useActor, useClinic, useCommand, useNow } from '../../store/hooks';
import { navigate } from '../../store/session';
import { Badge, Button, Callout, Card, CardHeader, Dialog, Field, Input, RadioCards, cx, toast, type SemanticTone } from '../../ui';
import { ClientPicker } from '../calendar/pickers';
import { ImportFileError, readCsvFile } from '../settings/importFile';
import './payments.css';

/**
 * Platby z účtu provozovny (Vstupy a platby): Fio je načítá samo, ostatní banky nahráním výpisu (GPC nebo
 * CSV z internetového bankovnictví). Systém je spáruje podle VS nebo jména klienta ve zprávě pro příjemce;
 * tady recepce přiřadí, co se poznat nedalo, a vidí, co se naposledy zpracovalo.
 */

const PLATBA: [string, string, string] = ['platba', 'platby', 'plateb'];
const RECENT = 8;

const STATUS: Record<BankPayment['status'], { label: string; tone: SemanticTone }> = {
  paired: { label: 'Spárováno', tone: 'success' },
  credited: { label: 'Na kredit', tone: 'info' },
  unassigned: { label: 'K přiřazení', tone: 'warning' },
  ignored: { label: 'Nepatří klientovi', tone: 'neutral' },
};

const newestFirst = (a: BankPayment, b: BankPayment): number => (a.at > b.at ? -1 : a.at < b.at ? 1 : a.importedAt > b.importedAt ? -1 : 1);

/** Kdo a proč platil – zpráva pro příjemce, majitel účtu, VS. */
function payerLine(b: BankPayment): string {
  return [b.message ? `„${b.message}“` : 'bez zprávy', b.counterName, b.vs ? `VS ${b.vs}` : ''].filter(Boolean).join(' · ');
}

interface Parsed {
  name: string;
  result: StatementResult;
}

export function BankPaymentsCard({ className }: { className?: string }): JSX.Element | null {
  const clinic = useClinic();
  const actor = useActor();
  const run = useCommand();
  const fileRef = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [assigning, setAssigning] = useState<BankPayment | null>(null);
  const [showRecent, setShowRecent] = useState(false);
  const all = clinic.bankPayments;
  const unassigned = useMemo(() => all.filter((b) => b.status === 'unassigned').sort(newestFirst), [all]);
  const recent = useMemo(
    () =>
      all
        .filter((b) => b.status !== 'unassigned')
        .sort((a, b) => ((a.resolvedAt ?? a.importedAt) > (b.resolvedAt ?? b.importedAt) ? -1 : 1))
        .slice(0, RECENT),
    [all],
  );
  const lastStatementDate = useMemo(() => all.reduce<LocalDate | null>((max, b) => (b.source === 'statement' && (!max || b.at > max) ? dateOf(b.at) : max), null), [all]);
  if (actor.role !== 'owner' && actor.role !== 'reception') return null;

  const pickFile = (): void => fileRef.current?.click();
  const onFile = async (file: File | undefined): Promise<void> => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    try {
      const { text } = await readCsvFile(file);
      const result = parseStatement(text);
      if (result.format === 'unknown') {
        toast('Soubor nevypadá jako výpis z účtu', {
          tone: 'danger',
          description: 'Nahrajte výpis ve formátu GPC (ABO) nebo CSV z internetového bankovnictví – se záhlavím s datem a částkou.',
        });
        return;
      }
      setParsed({ name: file.name, result });
    } catch (e) {
      toast(e instanceof ImportFileError ? e.message : 'Soubor se nepodařilo načíst.', { tone: 'danger' });
    }
  };

  const importParsed = (from: LocalDate): void => {
    if (!parsed) return;
    const total: BankImportReport = { imported: 0, paired: 0, credited: 0, unassigned: 0, duplicates: 0, skipped: 0 };
    const payments = parsed.result.payments.filter((p) => p.date >= from);
    for (let i = 0; i < payments.length; i += MAX_BANK_IMPORT) {
      const r = run(importBankPayments, { source: 'statement', payments: payments.slice(i, i + MAX_BANK_IMPORT) }, { quiet: true });
      if (!r.ok) break;
      for (const k of Object.keys(total) as (keyof BankImportReport)[]) total[k] += r.value[k];
    }
    setParsed(null);
    toast(bankImportSummary(total), {
      tone: total.unassigned ? 'info' : 'success',
      description: total.unassigned ? 'Platby, které se nepodařilo poznat, přiřaďte v seznamu „K přiřazení“.' : undefined,
    });
  };

  const ignore = (b: BankPayment): void => {
    run(ignoreBankPayment, { bankPaymentId: b.id }, { success: 'Platba odložena – nepatří klientovi' });
  };

  const empty = all.length === 0;
  return (
    <Card as="section" padding="none" aria-label="Platby z účtu" className={cx('vis-card', 'pay-card', className)}>
      <CardHeader
        divided
        title="Platby z účtu"
        subtitle="Párují se podle variabilního symbolu, nebo podle jména klienta ve zprávě pro příjemce. Co nesedí na žádnou výzvu, jde klientovi na kredit."
        meta={unassigned.length ? `${countLabel(unassigned.length, PLATBA)} k přiřazení` : undefined}
        actions={
          <Button size="sm" variant="secondary" icon="upload" onClick={pickFile}>
            Nahrát výpis
          </Button>
        }
      />
      <input
        ref={fileRef}
        type="file"
        accept=".gpc,.abo,.csv,.txt,text/csv,text/plain"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => void onFile(e.target.files?.[0])}
      />
      <div className="card__body pay-bank">
        {empty ? (
          <p className="pay-card__empty">
            <span>
              Zatím žádné platby z účtu. U Fio banky je systém načítá sám (napojení zapíná provozovatel), u ostatních bank nahrajte výpis
              z internetového bankovnictví ve formátu GPC nebo CSV – třeba jednou týdně.
            </span>
          </p>
        ) : unassigned.length === 0 ? (
          <p className="pay-card__empty">
            <span>Všechny platby z účtu jsou spárované.</span>
          </p>
        ) : (
          <ul className="pay-bank__list" aria-label="Platby k přiřazení">
            {unassigned.map((b) => {
              const hint = b.clientId ? getClient(clinic, b.clientId) : undefined;
              return (
                <li key={b.id} className="pay-bank__row">
                  <div className="pay-bank__money">
                    <strong className="tnum">{formatMoney(b.amount)}</strong>
                    <span className="pay-bank__date">{formatDate(b.at)}</span>
                  </div>
                  <div className="pay-bank__what">
                    <span className="pay-bank__payer">{payerLine(b)}</span>
                    <span className="pay-bank__note">
                      {b.note}
                      {hint ? ` Patří asi klientovi ${clientName(hint)}.` : ''}
                    </span>
                  </div>
                  <div className="pay-bank__actions">
                    <Button size="sm" variant="secondary" onClick={() => setAssigning(b)}>
                      Přiřadit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => ignore(b)}>
                      Nepatří klientovi
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {recent.length > 0 && (
          <div className="pay-bank__recent">
            <button type="button" className="link pay-card__toggle" aria-expanded={showRecent} onClick={() => setShowRecent((v) => !v)}>
              {showRecent ? 'Skrýt naposledy zpracované' : 'Naposledy zpracované'}
            </button>
            {showRecent && (
              <ul className="pay-bank__list pay-bank__list--recent" aria-label="Naposledy zpracované platby">
                {recent.map((b) => {
                  const c = b.clientId ? getClient(clinic, b.clientId) : undefined;
                  const st = STATUS[b.status];
                  return (
                    <li key={b.id} className="pay-bank__row">
                      <div className="pay-bank__money">
                        <strong className="tnum">{formatMoney(b.amount)}</strong>
                        <span className="pay-bank__date">{formatDate(b.at)}</span>
                      </div>
                      <div className="pay-bank__what">
                        <span className="pay-bank__payer">
                          {c ? (
                            <button type="button" className="link" onClick={() => navigate({ name: 'klient', clientId: c.id })}>
                              {clientName(c)}
                            </button>
                          ) : (
                            payerLine(b)
                          )}
                        </span>
                        <span className="pay-bank__note">{b.note}</span>
                      </div>
                      <div className="pay-bank__actions">
                        <Badge tone={st.tone} size="sm">
                          {st.label}
                        </Badge>
                        {b.status === 'ignored' && (
                          <Button size="sm" variant="ghost" onClick={() => setAssigning(b)}>
                            Přiřadit
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      <StatementDialog parsed={parsed} lastImported={lastStatementDate} onClose={() => setParsed(null)} onImport={importParsed} />
      {assigning && <AssignDialog payment={assigning} onClose={() => setAssigning(null)} />}
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Nahrání výpisu                                                      */
/* ------------------------------------------------------------------ */

function StatementDialog({
  parsed,
  lastImported,
  onClose,
  onImport,
}: {
  parsed: Parsed | null;
  /** Datum poslední platby z dřív nahraného výpisu (null = první nahrání). */
  lastImported: LocalDate | null;
  onClose: () => void;
  onImport: (from: LocalDate) => void;
}): JSX.Element {
  const today = dateOf(useNow());
  const all = parsed?.result.payments ?? [];
  const dates = all.map((p) => p.date).sort();
  const first = dates[0] ?? today;
  const firstUpload = !lastImported;
  // poprvé jen poslední týden (starší platby má provozovna nejspíš zapsané jinak a na kredit by se připsaly
  // podruhé), potom od posledního nahraného výpisu s týdenní rezervou
  const floor = addDays(lastImported ?? today, -7);
  const suggested = floor > first ? floor : first;
  const [from, setFrom] = useState<LocalDate>(suggested);
  useEffect(() => setFrom(suggested), [parsed, suggested]);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from);
  const payments = valid ? all.filter((p) => p.date >= from) : [];
  const shown = payments.map((p) => p.date).sort();
  const older = all.length - payments.length;
  const total = payments.reduce((sum, p) => sum + p.amount, 0);
  return (
    <Dialog
      open={!!parsed}
      onClose={onClose}
      title="Nahrát výpis z účtu"
      description={parsed ? `${parsed.name} · ${parsed.result.format === 'gpc' ? 'formát GPC' : 'CSV'}` : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Zrušit
          </Button>
          <Button variant="primary" icon="check" disabled={!payments.length} onClick={() => onImport(from)}>
            Načíst platby
          </Button>
        </>
      }
    >
      {all.length ? (
        <div className="pay-assign">
          <Field
            label="Načíst platby od"
            hint={
              firstUpload
                ? 'Při prvním nahrání doporučujeme jen poslední týden – starší platby máte nejspíš zapsané jinak a připsaly by se klientům na kredit podruhé.'
                : 'Předvyplněno od posledního nahraného výpisu. Platby načtené už dřív se nezapíšou podruhé.'
            }
          >
            <Input type="date" value={from} min={first} max={dates[dates.length - 1]} onValueChange={setFrom} />
          </Field>
          <p className="pay-bank__summary">
            Příchozí platby v Kč: <strong>{countLabel(payments.length, PLATBA)}</strong> za <strong className="tnum">{formatMoney(total)}</strong>
            {shown.length ? ` (${formatDate(shown[0])} – ${formatDate(shown[shown.length - 1])})` : ''}.
            {older ? ` ${countLabel(older, ['starší platba se nenačte', 'starší platby se nenačtou', 'starších plateb se nenačte'])}.` : ''} Odchozí platby se přeskočí.
          </p>
        </div>
      ) : (
        <Callout tone="warning" title="Ve výpisu nejsou příchozí platby v Kč">
          Výpis má {countLabel(parsed?.result.rows ?? 0, ['pohyb', 'pohyby', 'pohybů'])}, ale žádný není příchozí platba v korunách.
        </Callout>
      )}
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Ruční přiřazení                                                     */
/* ------------------------------------------------------------------ */

type Target = Id | 'credit';

function AssignDialog({ payment, onClose }: { payment: BankPayment; onClose: () => void }): JSX.Element {
  const clinic = useClinic();
  const run = useCommand();
  const [clientId, setClientId] = useState<Id | null>(payment.clientId ?? null);
  const [target, setTarget] = useState<Target | null>(null);
  const creditOn = moduleOn(clinic, 'credit');
  const open: PaymentRequest[] = useMemo(
    () =>
      clientId
        ? clinic.paymentRequests
            .filter((r) => r.clientId === clientId && r.status === 'pending' && (r.purpose === 'credit_topup' || r.amount <= payment.amount + 0.5))
            .sort((a, b) => (a.at < b.at ? -1 : 1))
        : [],
    [clinic.paymentRequests, clientId, payment.amount],
  );
  const fallback: Target | null = open.find((r) => sameAmount(r.amount, payment.amount))?.id ?? (creditOn ? 'credit' : (open[0]?.id ?? null));
  const chosen = target && (target === 'credit' ? creditOn : open.some((r) => r.id === target)) ? target : fallback;
  const options = [
    ...open.map((r) => ({
      value: r.id,
      title: r.label,
      description: `Výzva ${formatMoney(r.amount)} · VS ${r.vs}${r.amount < payment.amount - 0.5 ? ` · přeplatek ${formatMoney(payment.amount - r.amount)} půjde na kredit` : ''}`,
      aside: formatMoney(r.amount),
    })),
    ...(creditOn ? [{ value: 'credit', title: 'Připsat na kredit', description: 'Klient z kreditu zaplatí další termíny.', aside: formatMoney(payment.amount) }] : []),
  ];
  const submit = (): void => {
    if (!clientId || !chosen) return;
    const r = run(assignBankPayment, { bankPaymentId: payment.id, clientId, ...(chosen === 'credit' ? {} : { requestId: chosen }) }, { success: 'Platba přiřazena' });
    if (r.ok) onClose();
  };
  const nameHint = payment.message ?? payment.counterName ?? '';
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Přiřadit platbu ${formatMoney(payment.amount)}`}
      description={`${formatDate(payment.at)} · ${payerLine(payment)}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Zrušit
          </Button>
          <Button variant="primary" icon="check" disabled={!clientId || !chosen} onClick={submit}>
            Přiřadit
          </Button>
        </>
      }
    >
      <div className="pay-assign">
        <ClientPicker clientId={clientId} onChange={(id) => { setClientId(id); setTarget(null); }} initialQuery={nameHint.length <= 40 ? nameHint : ''} />
        {clientId &&
          (options.length ? (
            <RadioCards legend="Na co platba je" options={options} value={chosen} onChange={(v) => setTarget(v)} />
          ) : (
            <Callout tone="warning" title="Není na co platbu použít">
              Klient nemá otevřenou výzvu, kterou by tato částka pokryla, a kredit je vypnutý. Platbu vyřiďte ručně (vrácení nebo úhrada na recepci) a v seznamu ji
              označte „Nepatří klientovi“.
            </Callout>
          ))}
      </div>
    </Dialog>
  );
}
