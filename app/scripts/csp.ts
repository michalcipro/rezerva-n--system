/**
 * Content-Security-Policy ostré aplikace (index.html, na GitHub Pages i 404.html). GitHub Pages neumí
 * vlastní hlavičky, proto jde politika do <meta> – vite.config.ts ji vloží jen do sestavení se serverem
 * (prod, live). Testovací verze v jednom souboru má vložený skript i styly a CSP z <meta> by ji rozbila.
 *
 *  - skripty jen z vlastního webu (žádné inline skripty, eval ani cizí CDN),
 *  - styly z vlastního webu + 'unsafe-inline' kvůli barvě provozovny (<style> v app/branding.ts, barva je
 *    ověřená #RRGGBB),
 *  - obrázky z webu a data: (logo provozovny je data URL, ikona záložky z písmene),
 *  - síť jen na vlastní web a na adresu API / Supabase z VITE_API_URL a VITE_SUPABASE_URL.
 * frame-ancestors v <meta> neplatí – správu chrání kontrola rámu v app/App.tsx.
 */

type Env = Record<string, string | undefined>;

/** Původy (schéma + doména), na které aplikace volá: API a Supabase Auth; relativní adresa = vlastní web. */
export function connectOrigins(env: Env): string[] {
  const out = new Set<string>();
  for (const name of ['VITE_API_URL', 'VITE_SUPABASE_URL']) {
    const raw = env[name]?.trim();
    if (!raw || raw.startsWith('/')) continue;
    let origin: string;
    try {
      origin = new URL(raw).origin;
    } catch {
      throw new Error(`${name} není platná adresa (${raw}).`);
    }
    out.add(origin);
  }
  return [...out];
}

export function appCsp(env: Env): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${["'self'", ...connectOrigins(env)].join(' ')}`,
    "manifest-src 'self'",
    "worker-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

/** Značky do <head> hned za <meta charset> (platí jen pro to, co se načte po nich). */
export function securityMetaTags(env: Env): string {
  return `<meta http-equiv="Content-Security-Policy" content="${appCsp(env)}">\n<meta name="referrer" content="strict-origin-when-cross-origin">`;
}
