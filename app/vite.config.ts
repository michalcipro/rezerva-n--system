/// <reference types="vitest" />
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { connectOrigins, securityMetaTags } from './scripts/csp';

/**
 * Režimy sestavení:
 *  - výchozí (npm run dev / build): testovací verze, data v prohlížeči, jeden HTML soubor pro artefakt
 *  - live (npm run dev:live):       aplikace proti lokálnímu vývojovému serveru (npm run dev:server)
 *  - prod (npm run build:prod):     ostrý provoz se serverem, běžné soubory pro hosting (dist-prod)
 *
 * Písmo je vždy z vlastního webu, žádné Google Fonts (IP adresy návštěvníků třetím stranám): v ostrém provozu
 * soubory v assets/, v testovací verzi vložené do jednoho souboru (jen woff2).
 */
const fontsFile = (singleFile: boolean): string =>
  fileURLToPath(new URL(singleFile ? './src/styles/fonts-inline.css' : './src/styles/fonts-selfhosted.css', import.meta.url));

/**
 * Podadresář webu, ve kterém běží ostrý provoz a live (VITE_BASE, výchozí „/“), např. /rezerva-n--system/app/
 * na GitHub Pages. Aplikace z něj počítá adresy provozoven, správy platformy i statických souborů
 * (import.meta.env.BASE_URL). Testovací verze (jeden soubor) běží vždy z kořene.
 */
function appBase(raw: string | undefined): string {
  const segments = (raw ?? '').trim().split('/').filter(Boolean);
  if (segments.some((s) => s === '.' || s === '..' || !/^[A-Za-z0-9._~-]+$/.test(s)))
    throw new Error(`VITE_BASE musí být cesta na webu, např. /rezerva-n--system/app/ (zadáno „${raw}“).`);
  return segments.length ? `/${segments.join('/')}/` : '/';
}

/**
 * Ostrý provoz: Content-Security-Policy a Referrer-Policy jako <meta> v index.html (GitHub Pages neumí vlastní
 * hlavičky; politika je v scripts/csp.ts). Jen při sestavení – vývojový server Vite potřebuje inline skripty.
 * V _headers (Cloudflare Pages) se místo libovolného projektu Supabase (*.supabase.co) doplní adresa API.
 */
function securityHeaders(env: Record<string, string>): Plugin {
  let outDir = '';
  return {
    name: 'security-headers',
    apply: 'build',
    configResolved: (config) => {
      outDir = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: (html) => {
      if (!html.includes('<meta charset="utf-8">')) throw new Error('index.html: CSP patří hned za <meta charset="utf-8">, ten chybí.');
      let out = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n${securityMetaTags(env)}`);
      // ostrý provoz: titulek a popis s názvem platformy (náhled odkazu, záložka před načtením aplikace)
      const platform = (env.VITE_PLATFORM_NAME ?? '').trim();
      if (platform) {
        const esc = (t: string): string => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
        const title = `${esc(platform)} – online rezervace`;
        const description = 'Online rezervace termínů, správa vlastních rezervací, plateb a permanentek.';
        out = out.replace(
          /<title>[^<]*<\/title>/,
          `<title>${title}</title>\n<meta name="description" content="${description}">\n<meta property="og:title" content="${title}">\n<meta property="og:description" content="${description}">`,
        );
      }
      return out;
    },
    closeBundle: () => {
      const file = join(outDir, '_headers');
      if (!existsSync(file)) return;
      const connect = ["'self'", ...connectOrigins(env)].join(' ');
      writeFileSync(file, readFileSync(file, 'utf8').replace("connect-src 'self' https://*.supabase.co", `connect-src ${connect}`));
    },
  };
}

export default defineConfig(({ mode }) => {
  const server = mode === 'prod' || mode === 'live';
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'VITE_');
  return {
    base: server ? appBase(env.VITE_BASE) : '/',
    plugins: server ? [react(), securityHeaders(env)] : [react(), viteSingleFile()],
    resolve: { alias: [{ find: /^app-fonts$/, replacement: fontsFile(!server) }] },
    publicDir: server ? 'public-prod' : false,
    build: server
      ? { target: 'es2020', outDir: 'dist-prod', sourcemap: false }
      : { target: 'es2020', cssCodeSplit: false, assetsInlineLimit: 100_000_000 },
    server: { proxy: { '/api': 'http://localhost:8787' } },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.ts'],
    },
  };
});
