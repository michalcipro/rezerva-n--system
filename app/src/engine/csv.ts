/**
 * Buňky CSV pro Excel, LibreOffice a Google Tabulky. Text začínající =, +, -, @, tabulátorem nebo CR by
 * tabulka vzala jako vzorec (CSV / formula injection): klient se zapsaným jménem „=HYPERLINK(…)“ by
 * po otevření exportu odeslal údaje z dalších buněk jinam. Takový text dostane na začátek apostrof
 * a zůstane textem; čísla (částky, i záporné) zůstávají čísly.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvText(value: string | number): string {
  return typeof value === 'string' && FORMULA_START.test(value) ? `'${value}` : String(value);
}

/** Opak csvText při importu: apostrof před znakem vzorce zahodí („'+420 777 …“ → „+420 777 …“). */
export function csvUnescape(value: string): string {
  return value.startsWith("'") && FORMULA_START.test(value.slice(1)) ? value.slice(1) : value;
}
