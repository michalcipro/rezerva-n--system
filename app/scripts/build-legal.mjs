// Vytvoří stránky s právními dokumenty pro ostrý provoz (dist-prod/*.html) ze schválených textů
// v docs/legal/zverejnit/. Koncepty (s [doplněním] nebo „PRACOVNÍ NÁVRH“) zveřejnit nedovolí.
// Stránky leží vedle index.html, odkaz zpět je proto relativní – funguje i v podadresáři (VITE_BASE).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist-prod');
const DOCS = [
  { file: 'ochrana-osobnich-udaju', title: 'Ochrana osobních údajů – Bookáček' },
  { file: 'obchodni-podminky', title: 'Podmínky používání – Bookáček' },
];

const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// CSP jako <meta> (GitHub Pages neumí hlavičky): stránka nemá žádný skript – ani z HTML v Markdownu
const page = (title, body) => `<!doctype html>
<html lang="cs">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--bg:#f4f6f6;--text:#16262b;--muted:#5b6b70;--border:#dfe5e6;--accent:#0b6e6e}
@media (prefers-color-scheme:dark){:root{--bg:#0d181b;--text:#e6eeef;--muted:#9fb0b4;--border:#24363a;--accent:#5cc8c0}}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:32px 16px 64px}
h1{font-size:1.8rem;line-height:1.2}h2{margin-top:2em;font-size:1.25rem}h3{font-size:1.05rem}
a{color:var(--accent)}table{border-collapse:collapse;width:100%;display:block;overflow-x:auto}
th,td{border:1px solid var(--border);padding:6px 10px;text-align:left;vertical-align:top}
blockquote{margin:1em 0;padding:.5em 1em;border-left:3px solid var(--border);color:var(--muted)}
.back{display:inline-block;margin-bottom:16px}
</style>
</head>
<body><main><a class="back" href="./">← Zpět na rezervace</a>
${body}
</main></body>
</html>
`;

let missing = 0;
for (const d of DOCS) {
  const src = join(root, 'docs/legal/zverejnit', `${d.file}.md`);
  if (!existsSync(src)) {
    missing++;
    writeFileSync(
      join(out, `${d.file}.html`),
      page(d.title, `<h1>${esc(d.title)}</h1><p>Dokument se připravuje. Informace vám rádi poskytneme na recepci nebo e-mailem.</p>`),
    );
    continue;
  }
  const md = readFileSync(src, 'utf8');
  const problems = [];
  // „Pro Nexum Care:“ je dřívější znění poznámky „Pro provozovatele platformy:“.
  if (/PRACOVNÍ NÁVRH|K ověření právníkem|Pro kliniku:|Pro Provozovnu:|Pro provozovatele platformy:|Pro Nexum Care:/i.test(md)) problems.push('obsahuje poznámky konceptu');
  const placeholders = md.match(/\[(?:VARIANTA|MODUL)[^\]]*\](?!\()|\[[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ0-9 …,./-]{2,}\](?!\()/g);
  if (placeholders) problems.push(`nevyplněné údaje: ${[...new Set(placeholders)].slice(0, 5).join(', ')}`);
  if (problems.length) {
    console.error(`✗ ${d.file}.md nejde zveřejnit – ${problems.join('; ')}.`);
    process.exit(1);
  }
  writeFileSync(join(out, `${d.file}.html`), page(d.title, marked.parse(md)));
  console.log(`✓ ${d.file}.html`);
}
if (missing) console.warn(`! ${missing} právní dokument(y) zatím nejsou schválené – stránky ukazují „Dokument se připravuje“. Viz docs/legal/README.md.`);

// Odhlášení z novinek: odkaz v e-mailu vede na API, které přesměruje sem (Supabase u Edge Function ukazuje HTML
// jako prostý text). Stránka pošle POST na API; adresa API se vezme ze sestavení (VITE_API_URL).
{
  const { loadEnv } = await import('vite');
  const env = { ...loadEnv('prod', root, 'VITE_'), ...process.env };
  const api = String(env.VITE_API_URL ?? '').trim().replace(/\/+$/, '');
  let apiOrigin = "'self'";
  try {
    if (/^https:\/\//i.test(api)) apiOrigin = new URL(api).origin;
  } catch {
    /* relativní adresa API – stejný původ */
  }
  const csp = `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src ${apiOrigin}; img-src 'self' data:; base-uri 'none'; form-action 'none'`;
  const html = page('Odhlášení z novinek', `<h1>Odhlášení z novinek</h1>
<p id="stav">Opravdu už nechcete dostávat novinky a nabídky e-mailem? Zprávy k vašim rezervacím (potvrzení, připomínky) budou chodit dál.</p>
<p><button id="odhlasit" type="button" style="font:inherit;padding:10px 18px;border-radius:8px;border:0;background:var(--accent);color:#fff;cursor:pointer">Odhlásit odběr</button></p>
<script src="odhlaseni.js"></script>`)
    .replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, `<meta http-equiv="Content-Security-Policy" content="${csp}">`)
    .replace('<html lang="cs">', `<html lang="cs" data-api="${esc(api)}">`);
  writeFileSync(join(out, 'odhlaseni.html'), html);
  writeFileSync(
    join(out, 'odhlaseni.js'),
    `(function () {
  var params = new URLSearchParams(location.search);
  var api = document.documentElement.getAttribute('data-api') || '';
  var stav = document.getElementById('stav');
  var btn = document.getElementById('odhlasit');
  var account = ' Odběr můžete vypnout i ve svém účtu v sekci Souhlasy a soukromí.';
  if (!params.get('c') || !params.get('k') || !params.get('s')) {
    stav.textContent = 'Odkaz pro odhlášení je neplatný nebo neúplný.' + account;
    btn.hidden = true;
    return;
  }
  btn.addEventListener('click', function () {
    btn.disabled = true;
    stav.textContent = 'Odhlašuji…';
    fetch(api + '/unsubscribe?' + params.toString(), { method: 'POST' })
      .then(function (r) {
        if (r.ok) {
          stav.textContent = 'Hotovo. Novinky a nabídky vám už posílat nebudeme. Souhlas můžete kdykoli znovu zapnout ve svém účtu.';
          btn.hidden = true;
        } else if (r.status === 400) {
          stav.textContent = 'Odkaz pro odhlášení není platný.' + account;
          btn.hidden = true;
        } else {
          stav.textContent = 'Odhlášení se nepovedlo. Zkuste to prosím za chvíli znovu.' + account;
          btn.disabled = false;
        }
      })
      .catch(function () {
        stav.textContent = 'Odhlášení se nepovedlo – zkontrolujte připojení a zkuste to znovu.' + account;
        btn.disabled = false;
      });
  });
})();
`,
  );
  console.log(`✓ odhlaseni.html (API ${apiOrigin})`);
}
