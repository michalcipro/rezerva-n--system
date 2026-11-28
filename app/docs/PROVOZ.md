# Ostrý provoz – kde a jak běží

Stav k 28. 11. 2026. Systém se jmenuje **Bookáček**, provozovatel je **Open tennis group s.r.o.** Tajné hodnoty tu nejsou. Jsou jen v nastavení Supabase (Edge Functions → Secrets)
a nikam se nekopírují.

## Adresy

| Co | Adresa |
|---|---|
| Úvodní stránka (funkce, dashboard, ukázky, přihlášení) | https://bookacek.cz |
| Centrální přihlášení (výběr provozovny po přihlášení) | https://bookacek.cz/prihlaseni |
| Konzole vlastníka platformy | https://bookacek.cz/platforma |
| Provozovna zákazníka | https://bookacek.cz/`<adresa provozovny>` |
| Testovací verze (ukázková data v prohlížeči) | https://bookacek.cz/demo/ |
| Server (API) | https://bnhsgyhchrcrzyshodzz.supabase.co/functions/v1/api (kontrola `…/api/health`) |

Hosting: GitHub Pages (větev `gh-pages`, vlastní doména přes `CNAME`), viz [DEPLOY.md](DEPLOY.md), krok 12 –
*Vlastní doména přímo na GitHub Pages*. Úvodní stránka je ve složce `app/landing` (logo, snímky obrazovek
z testovací verze, písmo Instrument Sans z vlastního webu). Starší odkazy `…github.io/rezerva-n--system/app/<slug>`
GitHub přesměruje na doménu a aplikace je obslouží.

## Supabase

- **Projekt:** `bookacek` (`bnhsgyhchrcrzyshodzz`), region **Central EU (Frankfurt)**, organizace **Sensotrix**
  (tarif **Pro**: denní zálohy, žádné uspávání). Projekt je samostatný, se Sensotrixem nesdílí data ani klíče.
  Dočasný projekt zdarma (`akolmmdquvslzzewkjrs`) byl prázdný a je smazaný.
- **Databáze:** migrace `supabase/migrations/*` jsou použité. Historie je v
  `supabase_migrations.schema_migrations`, takže na ni navazuje i `supabase db push`. Tabulky jsou ve
  schématu `app`, které API nevystavuje.
- **Server:** Edge Function `api` (bez kontroly JWT na bráně, ověřuje sám server).
- **Klíče Supabase:** nové klíče – web `sb_publishable_…` (`VITE_SUPABASE_ANON_KEY`), server `sb_secret_…`
  (`APP_SERVICE_KEY`, k tomu `APP_ANON_KEY` = publishable). Uživatelské tokeny podepisuje asymetrický klíč ES256.
  Starý JWT klíč (HS256) je od 28. 11. 2026 **zneplatněný** a staré klíče `anon` / `service_role` jsou
  **vypnuté** (při auditu se omylem objevil ve výpisu relace).
- **Tajné hodnoty (nastavené):** `PLATFORM_ADMIN_EMAILS`, `SECRETS_KEY`, `CRON_SECRET`, `UNSUBSCRIBE_SECRET`,
  `ALLOWED_ORIGINS` (jen bookacek.cz a www.bookacek.cz), `PUBLIC_API_URL`, `PUBLIC_APP_URL` = https://bookacek.cz,
  `SUPPORT_EMAIL` = hello@bookacek.cz, `PLATFORM_NAME` = Bookáček, `APP_ANON_KEY`, `APP_SERVICE_KEY`,
  `BREVO_API_KEY`, `MAIL_FROM` = hello@bookacek.cz, `MAIL_FROM_NAME` = Bookáček
  (web: `VITE_PLATFORM_NAME`, `VITE_SUPPORT_EMAIL`, `VITE_PLATFORM_LOGO`, `VITE_PLATFORM_ICON`).
  - `SECRETS_KEY` se nesmí měnit: šifruje tokeny bank provozoven (AES-GCM vázané na provozovnu).
- **Automatika:** `pg_cron` úloha `rezervace-automatika` každých 5 minut volá `/api/cron`. Tajemství a adresa
  jsou ve Vault (`rezervace_cron_secret`, `rezervace_cron_url`). Výsledky posledních volání: tabulka
  `net._http_response` (drží se asi 6 hodin).
- **Přihlašovací odkaz pro majitele:** konzole → Upravit → Přístup pro majitele → Vytvořit přihlašovací odkaz
  (Supabase admin `generate_link`, bez odesílání e-mailu). **Platí 1 hodinu** – vytvořte ho, až ho majitel
  hned použije.
- **Přihlašování:**
  - **E-mail a heslo** na úvodní stránce i na `/prihlaseni`. Heslo: aspoň 10 znaků, písmena i číslice, hesla
    z úniků dat Supabase odmítne. Heslo si uživatel nastaví po prvním přihlášení kódem nebo odkazem
    (aplikace to nabídne sama), později v účtu („Heslo“).
  - **Kód nebo odkaz e-mailem** (první přihlášení, zapomenuté heslo): česká šablona s kódem i odkazem,
    **kód má 8 číslic, kód i odkaz platí 1 hodinu**. Povolené návratové adresy `https://bookacek.cz/**`
    a `https://www.bookacek.cz/**`, *Site URL* `https://bookacek.cz/prihlaseni`.
  - **Odhlášení po 7 dnech nečinnosti** (Supabase: sessions inactivity timeout 168 h). Změna hesla vyžaduje
    přihlášení mladší 24 hodin (jinak se uživatel přihlásí znovu kódem).
  - **Heslo zadané před ověřením e-mailu se zahodí** (spouštěč `app_clear_unverified_password` na `auth.users`,
    migrace `20261128000000_security`): nikdo si nemůže předem zaregistrovat cizí e-mail s vlastním heslem a po
    prvním přihlášení majitele schránky se dostat do jeho účtu. Proto se heslo nastavuje až po přihlášení.
- **E-maily (Brevo, nastaveno 28. 11. 2026):**
  - **Doména `bookacek.cz` je v Brevu ověřená:** DNS u Webglobe – TXT `brevo-code:…`, CNAME
    `brevo1._domainkey` a `brevo2._domainkey` (DKIM), TXT `_dmarc` = `v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com`.
    Odesílatel **Bookáček <hello@bookacek.cz>**. Záznamy SPF a `default._domainkey` patří schránce u Webglobe.
  - **Přihlašovací e-maily** (kód, odkaz): Supabase Auth přes SMTP Breva (`smtp-relay.brevo.com`, port 587,
    Authentication → Emails → SMTP Settings). Limit 30 e-mailů za hodinu, stejné adrese nejdřív po 60 s.
  - **E-maily aplikace** (pozvánky, potvrzení, připomínky): API Breva, klíč `BREVO_API_KEY` jen s právem
    „Transactional email“. Že server odesílání vidí, pozná se na odpovědi automatiky: `licenseDigest` není „vypnuto“.
  - **Klíče jsou bez data vypršení:** SMTP i API klíč byly 28. 11. 2026 nahrazeny novými (původní roční klíče
    v Brevu smazat, pokud tam ještě jsou).
    API klíč Brevo ruší po 90 dnech bez použití, proto ho **automatika jednou denně ověří** (`mail` ve zprávě
    automatiky: „v pořádku“ / „chyba: …“) a správa platformy ukáže červený pruh, když e-maily neodcházejí
    (vypršelý nebo smazaný klíč, blokované IP adresy, neaktivní účet). SMTP klíč takto hlídaný není – používá
    ho přímo Supabase Auth; při jeho výpadku nechodí přihlašovací kódy, přihlášení heslem funguje dál.
  - V Brevu **nezapínat** „Activate for API keys“ (blokování neznámých IP adres): server volá z proměnlivých adres.
  - Tarif zdarma: 300 e-mailů denně dohromady. Stav účtu: Brevo → Deliverability Center.

## Co zbývá před prvním zákazníkem

0. **Údaje provozovatele:** Open tennis group s.r.o. (IČO 04153235, neplátce DPH) je doplněná ve smlouvách a vzorech,
   e-mail hello@bookacek.cz a web https://bookacek.cz také. Zbývá telefon a číslo účtu provozovatele.
1. ~~Brevo~~ – hotovo (viz E-maily výše). Zbývá jen schválení účtu Brevem („Pending validation“), pokud ještě trvá.
2. ~~Tarif Supabase Pro~~ – hotovo (projekt `bookacek` v organizaci Sensotrix).
3. ~~Vlastní doména~~ – hotovo: bookacek.cz (DNS u Webglobe na GitHub Pages). V GitHub → Settings → Pages
   po vydání certifikátu zapnout **Enforce HTTPS**.

## Nasazení změn

- **Web:** v `app/` spustit `node scripts/deploy-pages.mjs --domain bookacek.cz --push` (úvodní stránka, aplikace i testovací verze). Hodnoty `VITE_*` jsou v
  `app/.env.prod.local` (není v gitu): adresa API, adresa Supabase, veřejný klíč a název platformy.
- **Server:**
  ```bash
  npm run build:edge
  supabase functions deploy api --remote=bnhsgyhchrcrzyshodzz --use-api --no-verify-jwt
  ```
  Nebo GitHub Actions → *Nasazení serveru*.
- **Databáze:** nové soubory v `supabase/migrations/` přes `supabase db push`, nebo přes Management API.
