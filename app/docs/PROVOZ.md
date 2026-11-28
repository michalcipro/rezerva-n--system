# Ostrý provoz – kde a jak běží

Stav k 28. 11. 2026. Tajné hodnoty tu nejsou. Jsou jen v nastavení Supabase (Edge Functions → Secrets)
a nikam se nekopírují.

## Adresy

| Co | Adresa |
|---|---|
| Konzole vlastníka platformy | https://michalcipro.github.io/rezerva-n--system/app/platforma |
| Provozovna zákazníka | https://michalcipro.github.io/rezerva-n--system/app/`<adresa provozovny>` |
| Server (API) | https://akolmmdquvslzzewkjrs.supabase.co/functions/v1/api (kontrola `…/api/health`) |
| Testovací verze (ukázková data v prohlížeči) | https://michalcipro.github.io/rezerva-n--system/ |

Adresa je **provizorní** (GitHub Pages v podadresáři `app/`). Přechod na vlastní doménu popisuje
[DEPLOY.md](DEPLOY.md), krok 12.

## Supabase

- **Projekt:** `rezervace` (`akolmmdquvslzzewkjrs`), region **Central EU (Frankfurt)**, organizace
  „michalcipro's Org“, tarif **Free**.
- **Databáze:** migrace `supabase/migrations/*` jsou použité. Historie je v
  `supabase_migrations.schema_migrations`, takže na ni navazuje i `supabase db push`. Tabulky jsou ve
  schématu `app`, které API nevystavuje.
- **Server:** Edge Function `api` (bez kontroly JWT na bráně, ověřuje sám server).
- **Tajné hodnoty (nastavené):** `PLATFORM_ADMIN_EMAILS`, `SECRETS_KEY`, `CRON_SECRET`, `UNSUBSCRIBE_SECRET`,
  `ALLOWED_ORIGINS`, `PUBLIC_API_URL`, `PUBLIC_APP_URL`. Název platformy (`PLATFORM_NAME`, `VITE_PLATFORM_NAME`)
  zatím není nastavený – aplikace i pozvánky používají neutrální „Rezervační platforma“; doplní se podle
  rozhodnutí vlastníka (Michal Cipro).
  - `SECRETS_KEY` se nesmí měnit: šifruje tokeny bank provozoven.
  - **Chybí:** `BREVO_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME`, volitelně `SUPPORT_EMAIL`.
- **Automatika:** `pg_cron` úloha `rezervace-automatika` každých 5 minut volá `/api/cron`. Tajemství a adresa
  jsou ve Vault (`rezervace_cron_secret`, `rezervace_cron_url`).
- **Přihlašovací odkaz pro majitele:** konzole → Upravit → Přístup pro majitele → Vytvořit přihlašovací odkaz
  (Supabase admin `generate_link`, bez odesílání e-mailu). Platnost odkazů a kódů je 24 hodin.
- **Přihlašování:**
  - E-mail s jednorázovým přihlášením. Site URL a povolené návratové adresy jsou `…/rezerva-n--system/app/**`,
    kód má 6 číslic; kód i odkaz platí 24 hodin.
  - **Do nastavení vlastního SMTP:** Supabase posílá výchozí anglický e-mail s odkazem a jen členům
    organizace v Supabase, nejvýš 2 e-maily za hodinu. Aplikace umí přihlášení odkazem i kódem.
  - České šablony s kódem jdou nastavit až s vlastním SMTP (Brevo), na tarifu Free bez SMTP je Supabase
    nepovolí.

## Co zbývá před prvním zákazníkem

0. **Údaje provozovatele:** Open tennis group s.r.o. (IČO 04153235, neplátce DPH) je doplněná ve smlouvách a vzorech. Zbývá název
   systému (konzole, pozvánky) a kontakty a číslo účtu provozovatele (`[E-MAIL PROVOZOVATELE PLATFORMY]` apod.).
1. **Brevo:**
   - Účet a ověřená odesílací adresa nebo doména (DKIM).
   - SMTP klíč do Supabase → Authentication → Emails → SMTP Settings
     (`smtp-relay.brevo.com`, port 587).
   - API klíč do Edge Functions → Secrets jako `BREVO_API_KEY`.
   - Pak nastavit `MAIL_FROM` a `MAIL_FROM_NAME`, české šablony s kódem a vyšší limit e-mailů.
   - Bez toho zákazníkům nepřijde pozvánka ani přihlašovací e-mail.
2. **Tarif Supabase Pro** (zálohy, bez uspání po týdnu nečinnosti) – před ostrým provozem s klienty.
3. **Vlastní doména:** po koupi v DNS záznamy `A @` → 185.199.108.153, 185.199.109.153, 185.199.110.153,
   185.199.111.153 a `CNAME www` → `michalcipro.github.io`. Pak `node scripts/deploy-pages.mjs --domain <doména> --push`
   (aplikace v kořeni, testovací verze v `/demo/`), na serveru doplnit doménu do `ALLOWED_ORIGINS`,
   `PUBLIC_APP_URL` a do Site URL / povolených adres přihlašování, v GitHub → Settings → Pages zapnout Enforce HTTPS.

## Nasazení změn

- **Web:** v `app/` spustit `node scripts/deploy-pages.mjs --push`. Hodnoty `VITE_*` jsou v
  `app/.env.prod.local` (není v gitu): adresa API, adresa Supabase, veřejný klíč a název platformy.
- **Server:**
  ```bash
  npm run build:edge
  supabase functions deploy api --remote=akolmmdquvslzzewkjrs --use-api --no-verify-jwt
  ```
  Nebo GitHub Actions → *Nasazení serveru*.
- **Databáze:** nové soubory v `supabase/migrations/` přes `supabase db push`, nebo přes Management API.
