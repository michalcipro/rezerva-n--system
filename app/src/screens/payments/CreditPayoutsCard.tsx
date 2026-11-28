import { useMemo, useState } from 'react';
import type { Client, Id } from '../../domain/types';
import { countLabel, formatMoney } from '../../engine/format';
import { moduleOn } from '../../engine/modules';
import { clientName } from '../../engine/selectors';
import { useActor, useClinic } from '../../store/hooks';
import { navigate } from '../../store/session';
import { Button, Card, CardHeader, cx } from '../../ui';
import { PayOutCreditDialog } from '../clients/dialogs';
import './payments.css';

/**
 * Peníze k vrácení, když je kredit vypnutý: klientovi zůstaly peníze (zaplacený termín zrušený zdarma nebo námi,
 * platba za výzvu, která už neplatí). Kredit je nejde použít, takže je recepce vrátí – obchodní podmínky to slibují.
 */
export function CreditPayoutsCard({ className }: { className?: string }): JSX.Element | null {
  const clinic = useClinic();
  const actor = useActor();
  const [paying, setPaying] = useState<Client | null>(null);
  const creditOn = moduleOn(clinic, 'credit');
  const owed = useMemo(() => {
    if (creditOn) return [];
    const sums = new Map<Id, number>();
    for (const e of clinic.ledger) sums.set(e.clientId, (sums.get(e.clientId) ?? 0) + e.amount);
    return clinic.clients
      .map((c) => ({ client: c, amount: Math.round(sums.get(c.id) ?? 0) }))
      .filter((x) => x.amount > 0)
      .sort((a, b) => b.amount - a.amount);
  }, [clinic.ledger, clinic.clients, creditOn]);
  if (actor.role !== 'owner' && actor.role !== 'reception') return null;
  if (!owed.length) return null;

  return (
    <Card as="section" aria-label="Vrátit peníze klientům" className={cx('pay-card', className)}>
      <CardHeader title="Vrátit peníze klientům" meta={countLabel(owed.length, ['klient', 'klienti', 'klientů'])} />
      <p className="pay-card__lead">Kredit je vypnutý, těmto klientům ale zůstaly peníze – např. za zaplacený termín, který se zrušil.</p>
      <ul className="pay-refunds">
        {owed.map(({ client, amount }) => (
          <li key={client.id} className="pay-refunds__row">
            <div className="pay-refunds__who">
              <button type="button" className="link pay-refunds__name" onClick={() => navigate({ name: 'klient', clientId: client.id })}>
                {clientName(client)}
              </button>
            </div>
            <div className="pay-refunds__amount">
              <strong className="tnum">{formatMoney(amount)}</strong>
            </div>
            <Button size="sm" variant="secondary" onClick={() => setPaying(client)}>
              Vrátit
            </Button>
          </li>
        ))}
      </ul>
      {paying && <PayOutCreditDialog client={paying} open onClose={() => setPaying(null)} />}
    </Card>
  );
}
