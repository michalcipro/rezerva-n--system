import { describe, expect, it } from 'vitest';
import { addDays, addHours, addMinutes, addMonths, daysBetween, diffMinutes, isoWeekKey, weekdayOf } from '../src/engine/time';

/*
 * Čas kliniky se počítá podle hodin na zdi – v prohlížeči (Praha, letní/zimní čas) stejně jako na serveru (UTC).
 * Dřív prohlížeč přes víkend změny času počítal délku intervalu o hodinu jinak než server: klient mohl vidět
 * pozdní zrušení s poplatkem, server ho přitom provedl zdarma (a naopak). CI spouští testy v Europe/Prague.
 */
describe('čas přes změnu letního a zimního času', () => {
  it('délka intervalu podle hodin na zdi (jaro 28. 3. 2027, podzim 31. 10. 2027)', () => {
    expect(diffMinutes('2027-03-28T10:00', '2027-03-27T09:30')).toBe(24 * 60 + 30);
    expect(diffMinutes('2027-03-29T09:00', '2027-03-27T08:30')).toBe(48 * 60 + 30);
    expect(diffMinutes('2027-10-31T10:00', '2027-10-30T09:30')).toBe(24 * 60 + 30);
  });

  it('přičítání času neskáče přes vynechanou hodinu', () => {
    expect(addMinutes('2027-03-28T01:30', 60)).toBe('2027-03-28T02:30');
    expect(addHours('2027-03-29T10:00', -24)).toBe('2027-03-28T10:00');
    expect(addHours('2027-10-31T01:30', 1)).toBe('2027-10-31T02:30');
    expect(addDays('2027-03-27T02:30', 1)).toBe('2027-03-28T02:30');
    expect(addDays('2027-03-28', 1)).toBe('2027-03-29');
  });

  it('kalendářní funkce nezávisí na časovém pásmu zařízení', () => {
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
    expect(daysBetween('2027-10-30', '2027-11-01')).toBe(2);
    expect(weekdayOf('2027-03-28')).toBe(6); // neděle
    expect(weekdayOf('2027-03-29T00:30')).toBe(0); // pondělí
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(isoWeekKey('2027-03-28')).toBe('2027-W12');
    expect(isoWeekKey('2027-03-29')).toBe('2027-W13');
  });
});
