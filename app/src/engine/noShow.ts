import type { Booking, ClinicState, LocalDateTime } from '../domain/types';
import { isAutoSettled } from './commands';
import { formatMoney, formatPercent } from './format';
import { moduleOn } from './modules';
import { bookingPolicy } from './policy';
import { bookingsOfClient, clientCredit, getClient, getPackage } from './selectors';
import { addDays } from './time';

/**
 * Co udělá zápis „Nedostavil se“ – přesně podle markNoShow: storno podmínky platné v době rezervace
 * (bookingPolicy), kredit jen se zapnutým modulem, zrušení platby z automatické docházky, pozastavení
 * online rezervací. Stejný text ukazuje dialog na Přehledu i v kalendáři.
 */
export function noShowPreview(s: ClinicState, b: Booking, now: LocalDateTime): string {
  const pct = bookingPolicy(s, b).noShowFeePct;
  const credit = moduleOn(s, 'credit');
  const parts: string[] = [];
  if (b.payment.method === 'package') {
    const p = b.payment.packageId ? getPackage(s, b.payment.packageId) : undefined;
    parts.push(`Vstup z permanentky${p ? ' ' + p.name : ''} propadne.`);
  } else if (b.payment.method === 'makeup') {
    parts.push('Náhradní termín propadne.');
  } else if (b.payment.paid && b.payment.paidAmount > 0 && !isAutoSettled(s, b)) {
    const fee = Math.round((b.payment.paidAmount * pct) / 100);
    const back = b.payment.paidAmount - fee;
    parts.push(
      `Z uhrazené částky propadne ${formatMoney(fee)} (${formatPercent(pct)})` +
        (back > 0 ? (credit ? `, ${formatMoney(back)} se vrátí na kredit.` : `, ${formatMoney(back)} se klientovi vrátí.`) : '.'),
    );
  } else {
    const fee = Math.round((b.price * pct) / 100);
    if (isAutoSettled(s, b)) parts.push('Platba kartou zapsaná automatickou docházkou se zruší.');
    if (fee <= 0) parts.push('Bez poplatku.');
    else if (credit && clientCredit(s, b.clientId) >= fee) parts.push(`Poplatek ${formatMoney(fee)} (${formatPercent(pct)}) se strhne z kreditu klienta.`);
    else parts.push(`Vznikne poplatek ${formatMoney(fee)} (${formatPercent(pct)}) k úhradě.`);
  }
  const limit = s.settings.policy.blockAfterNoShows;
  const client = getClient(s, b.clientId);
  if (limit > 0 && client && !client.blocked) {
    const since = addDays(now, -90);
    const count = bookingsOfClient(s, b.clientId).filter((x) => x.id !== b.id && x.status === 'no_show' && x.start >= since).length + (b.start >= since ? 1 : 0);
    if (count >= limit) parts.push(`Bude to ${count}. nedostavení za 90 dní – online rezervace klienta se pozastaví.`);
  }
  return parts.join(' ');
}
