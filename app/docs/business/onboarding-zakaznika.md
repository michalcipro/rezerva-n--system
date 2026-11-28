# Onboarding nového zákazníka – kontrolní seznam

> **Interní postup provozovatele platformy** pro zavedení nové provozovny na platformu Bookáček. Stav k 15. 11. 2026.
> Smlouvy: [`../legal/licencni-smlouva.md`](../legal/licencni-smlouva.md), [`../legal/smlouva-o-zpracovani.md`](../legal/smlouva-o-zpracovani.md). Ceny: [`cenik-a-licence.md`](cenik-a-licence.md). Technické kroky v účtech poskytovatelů: [`../DEPLOY.md`](../DEPLOY.md).
>
> **PP** = úkol provozovatele platformy, **Z** = úkol zákazníka (provozovny). Odhad celkového času provozovatele platformy: 4–8 hodin (základní onboarding), 8–16 hodin (s importem dat a vlastní doménou); počítejte i s čekáním na změny DNS.

## Přehled

| Fáze | Kroky | Kdy |
|---|---|---|
| Příprava | 0 Kvalifikace a nabídka · 1 Smlouvy · 2 Faktura | 2–3 týdny před spuštěním |
| Zřízení | 3 Prostředí · 4 Šablona oboru a moduly · 5 Vzhled · 6 Adresa | po zaplacení onboardingu |
| Nastavení | 7 Služby a pravidla · 8 Import dat · 9 Právní texty · 10 E-maily · 11 Bez SMS · 12 Fio · 13 Přístupy týmu | souběžně, 1–2 týdny |
| Spuštění | 14 Test · 15 Školení · 16 Spuštění | 1–2 týdny jen tým, potom klienti |
| Provoz | 17 Po spuštění · 18 Obnova licence a připomínky · 19 Ukončení spolupráce | průběžně |

## 0. Kvalifikace a nabídka

- [ ] **PP** Obor a druh služeb: **zdravotní** (provozovna je poskytovatelem zdravotních služeb s oprávněním krajského úřadu), **nezdravotní** (živnost – masáže, wellness, fitness, kosmetika), nebo obojí. Určuje variantu Z / N právních textů a nastavení odstoupení u permanentek.
- [ ] **PP** Počet provozoven a Pracovníků s vlastním rozvrhem, počet lidí na recepci → tarif.
- [ ] **PP** Moduly: skupinové lekce, permanentky, kredit, kampaně; platby (na místě, QR; platba kartou online se nenabízí); párování plateb Fio. Zprávy klientům jen e-mailem – SMS Platforma neposílá.
- [ ] **PP** Odkud jsou data: stávající systém (Reservio, Reservanto, Excel…), formát exportu, počet klientů, permanentky a kredity v běhu.
- [ ] **PP** Adresa: vlastní doména (např. `rezervace.provozovna.cz`), nebo `bookacek.cz/<označení>`.
- [ ] **PP** Varianta licence: A (měsíčně / ročně), nebo B (B1 / B2); zkouška – cesta A (ukázková data) nebo B (zkušební období ve smlouvě); cílové datum spuštění.
- [ ] **PP** Nabídka s cenami bez DPH i s DPH (pro neplátce a pro zdravotní služby osvobozené od DPH je DPH náklad) – podle `cenik-a-licence.md`.

## 1. Smlouvy

- [ ] **PP** Licenční smlouva: zvolená varianta, smazané nevybrané varianty a poznámky, vyplněná **Příloha 1** (tarif, provozovny, Pracovníci, moduly, ceny, slevy s datem konce, kontaktní osoby). Příloha 3 (SLA) beze změn, nebo s dohodnutými odchylkami.
- [ ] **PP + Z** Smlouva o zpracování: varianta Z / N v článku 3.3, **Příloha 2** (oprávněná osoba k pokynům, kontakt pro incidenty, případně pověřenec), aktuální Příloha 1 (další zpracovatelé).
- [ ] **PP** Ověřit oprávnění k podpisu v obchodním nebo živnostenském rejstříku; u veřejných subjektů registr smluv.
- [ ] **PP + Z** Podpis obou smluv (elektronicky), archivace podepsaných PDF, zápis do evidence zákazníků (konec dokumentu).
- [ ] **Bez podepsané smlouvy o zpracování se do Platformy nevkládají skutečná data klientů** – ani ve zkoušce.

## 2. Faktura

- [ ] **PP** Faktura za onboarding a podle varianty za první období (A) nebo licenční poplatek či jeho první splátku (B). Splatnost 14 dní, variabilní symbol = číslo faktury, DPH.
- [ ] **PP** Ostrý provoz spustit až po připsání platby za onboarding (článek 6.1 licenční smlouvy).

## 3. Zřízení prostředí v konzoli platformy

- [ ] **PP** Založit provozovnu: název, jak ho uvidí klienti; **označení pro adresu `/<označení>`** (malá písmena bez diakritiky, číslice a pomlčky; po spuštění neměnit – je v odkazech v e-mailech); jméno a e-mail majitele; šablona oboru (krok 4).
- [ ] **PP** Licence: plán (`trial` / `monthly` / `yearly` / `lifetime`), **Platnost licence** (konec zaplaceného nebo zahrnutého období; u `lifetime` konec zaplaceného roku provozu), tarif (počet Pracovníků, moduly).
- [ ] **PP** Ověřit, že se majitel přihlásí kódem z e-mailu a vidí Platnost licence v administraci.

> **Pro provozovatele platformy:** Dokud konzole neumí zakládat další provozovny na jednom nasazení, zakládá se každý zákazník jako **samostatné nasazení** podle `DEPLOY.md`: projekt Supabase v regionu EU (Frankfurt), migrace, Edge Function `api`, tajné proměnné, `POST /api/admin/bootstrap` s názvem provozovny a e-mailem majitele (potom `ADMIN_SECRET` smazat), plánovač automatiky každých 5 minut, Cloudflare Pages. `bootstrap` dnes zakládá výchozí katalog služeb a tým (s vypnutými klinickými poznámkami a platbami kartou) a šablonu oboru (`app/src/engine/presets.ts`) nepoužívá – katalog a tým pak upravte ručně nebo šablonou, až to konzole umožní.

## 4. Šablona oboru, názvosloví a moduly

- [ ] **PP** Šablona: Fyzioterapie a rehabilitace / Masáže a wellness / Fitness a osobní trenéři / Kosmetika a beauty / Prázdná provozovna.
- [ ] **PP** Názvosloví: jak se jmenuje provozovna (klinika, studio, salon, centrum) a Pracovník (terapeut, trenér, lektor, kosmetička) – všechny pády jednotného i množného čísla (`settings.terms`).
- [ ] **PP** Moduly podle tarifu (skupinové lekce, permanentky, kredit, kampaně) – vypnuté se v administraci ani v portálu neukazují (`settings.modules`).
- [ ] **PP** Zdravotní služby: klinické poznámky vypnuté (`settings.features.clinicalNotes = false`); u permanentek na zdravotní služby vypnuté odstoupení (`withdrawalAllowed = false`). Nezdravotní služby: odstoupení u permanentek koupených online zapnuté.

## 5. Vzhled

- [ ] **Z** Logo: PNG, SVG, WebP nebo JPEG **do 200 kB**, nejlépe s průhledným pozadím.
- [ ] **Z** Barva značky ve tvaru **#RRGGBB**; název a krátký podtitul provozovny.
- [ ] **PP** Nastavit (`settings.branding`) a zkontrolovat na telefonu v portálu i v e-mailech; ověřit čitelnost textu na barvě značky.
- [ ] **PP** Označení „Provozováno na platformě Bookáček“ podle tarifu.

## 6. Adresa

**Varianta 1 – adresa platformy** `bookacek.cz/<označení>`: nic dalšího se nenastavuje.

**Varianta 2 – vlastní doména zákazníka:**

- [ ] **Z** U registrátora domény vytvořit záznam CNAME (např. `rezervace.provozovna.cz`) na cíl, který dodá provozovatel platformy.
- [ ] **PP** Cloudflare Pages → Custom domains, ověřit certifikát HTTPS.
- [ ] **PP** Doplnit adresu do povolených původů serveru (`ALLOWED_ORIGINS`) a do nastavení přihlašování Supabase (Authentication → URL Configuration).
- [ ] **PP** Doplnit adresu do monitoringu dostupnosti (`/api/health`).

V obou variantách:

- [ ] **Z** Odkaz na rezervace na webu provozovny, v profilu na Google Mapách, na sociálních sítích a na recepci (QR kód).

## 7. Služby, ceník, tým a pravidla

- [ ] **Z** Podklady: služby (název, délka, cena, rezerva po službě, kdo je poskytuje, zda jen pro nové klienty), permanentky (vstupy, služby, cena, platnost, omluvenky), skupinové lekce (rozvrh, kapacita), místnosti, tým, pracovní doba, pauzy a nepřítomnosti.
- [ ] **PP** U zdravotních služeb neutrální názvy, které se objeví ve zprávách (údaje o zdraví – `../legal/texty-v-aplikaci.md`, část E4).
- [ ] **Z + PP** Storno podmínky, omluvenky, čekací listina, pravidla online rezervací (předstih, horizont, počet rezervací), připomínky a platby (číslo účtu pro QR, splatnost). **Každé číslo musí odpovídat obchodním podmínkám provozovny** – tabulka „Nastavitelné hodnoty“ v `../legal/README.md`.
- [ ] **PP** Komunikace → Šablony: projít texty e-mailů se zákazníkem; kampaně jen se souhlasy.

## 8. Import dat

- [ ] **PP** Ověřit, že je podepsaná smlouva o zpracování (krok 1).
- [ ] **Z** Export ze stávajícího systému (CSV nebo Excel): klienti, permanentky v běhu (zbývající vstupy, platnost), zůstatky kreditu – podle šablon v Nastavení → Import dat.
- [ ] **PP** Minimalizace: neimportovat diagnózy, zdravotní údaje ani poznámky, které nejsou k objednávání potřeba; rodná čísla nikdy.
- [ ] **PP** Souhlasy s obchodními sděleními importovat jen tehdy, když je provozovna umí doložit (kdy a jak byly uděleny); jinak klienty importovat bez souhlasu.
- [ ] **PP** Náhled importu (kontrola chyb), import, kontrola vzorku asi 10 klientů se zákazníkem (permanentky, kredit), potvrzení e-mailem.
- [ ] **PP** Zdrojové soubory po importu smazat ze svých úložišť a e-mailu – kopie dat se neuchovávají.

## 9. Právní texty provozovny

- [ ] **PP** Předat vzory `../legal/obchodni-podminky.md` a `../legal/zasady-ochrany-osobnich-udaju.md` ve správné variantě (Z / N) a `../legal/texty-v-aplikaci.md`, s upozorněním, že nejde o právní radu a texty vydává provozovna svým jménem.
- [ ] **Z** Doplnit údaje, vybrat varianty, vypustit nepoužívané moduly, sladit čísla s nastavením (krok 7) a nechat texty **zkontrolovat svým advokátem**.
- [ ] **PP** Zveřejnit schválené texty v Platformě – jen bez poznámek („K ověření právníkem“, „Pro Provozovnu“, „Pro provozovatele platformy“) a bez údajů v [hranatých závorkách]; u samostatného nasazení přes `docs/legal/zverejnit/` a `npm run build:prod`.
- [ ] **PP** Ověřit odkazy u registrace a u potvrzení rezervace; uložit zveřejněnou verzi s datem účinnosti.
- [ ] **Z** Zdravotní služby: zdravotnická dokumentace se vede mimo Platformu.

> **Pro provozovatele platformy:** Právní texty provozovny (`settings.legal`) se zatím v portálu nezobrazují – odkazy vedou na stránky z `docs/legal/zverejnit/` jednoho nasazení. Kontrola konceptu v `app/scripts/build-legal.mjs` hledá „PRACOVNÍ NÁVRH“, „K ověření právníkem“, „Pro kliniku:“ a údaje v [VELKÝCH PÍSMENECH]; poznámky „Pro Provozovnu:“ a „Pro provozovatele platformy:“ zatím nezachytí – do doplnění kontroly je hledejte ručně.

## 10. E-maily (odesílatel)

- [ ] **PP** Rozhodnout o odesílateli: z domény provozovny (doporučeno – lepší doručitelnost a důvěra klientů), nebo z domény Platformy s adresou pro odpovědi provozovny.
- [ ] **Z** U registrátora domény nastavit záznamy, které zobrazí Brevo (ověřovací kód, **DKIM**, **DMARC**, případně SPF).
- [ ] **PP** Ověřit doménu v Brevo, nastavit odesílací adresu a jméno odesílatele a adresu pro odpovědi v nastavení provozovny.
- [ ] **PP** Přihlašovací kódy (Supabase Auth, SMTP Brevo) odcházejí z ověřené domény a obsahují `{{ .Token }}` (`DEPLOY.md`, krok 2).
- [ ] **PP** Test doručení potvrzení rezervace na Gmail, Seznam a Outlook – nesmí padat do spamu.

## 11. Bez SMS

- [ ] **PP** S klienty se komunikuje jen e-mailem – SMS Platforma neposílá (platí pro celou Platformu, nejde zapnout jednomu zákazníkovi). Odesílatel SMS (Sender ID) ani kredit SMS se nezřizují a SMS se neúčtují; telefon klienta slouží jen provozovně k domluvě.

## 12. Párování plateb z účtu (volitelně)

Platby se párují podle variabilního symbolu a podle jména klienta ve zprávě pro příjemce (QR kód ho vyplní sám); co nesedí na výzvu, jde klientovi na kredit.

- [ ] **Z** Fio: internetbanking → Nastavení → API → nový token **„Pouze sledovat účet“** (platnost nejvýše 180 dní).
- [ ] **Z** Předat token bezpečnou cestou – **nikdy e-mailem ani chatem** (jednorázový odkaz nebo zadání přímo v konzoli platformy).
- [ ] **PP** Vložit token v konzoli platformy u provozovny (Upravit → Banka), ověřit párování malou QR platbou.
- [ ] **PP + Z** Připomínka obnovy tokenu do kalendáře 14 dní před koncem jeho platnosti.
- [ ] **Z** Jiná banka než Fio: recepce jednou týdně nahraje výpis (GPC nebo CSV z internetového bankovnictví) ve Vstupech a platbách → Nahrát výpis. Vyzkoušet na jednom výpisu při školení.
- [ ] **Z** Klientům říct (web, recepce): kdo platí převodem bez QR kódu, napíše do zprávy pro příjemce své jméno a příjmení.

## 13. Přístupy týmu

- [ ] **Z** Seznam lidí a jejich rolí (majitel, recepce, Pracovník).
- [ ] **Z / PP** Tým a směny → Přístupy do systému: každý vlastní e-mail, nejnižší nutná role; sdílené účty ne.
- [ ] **Z** Majitel: vícefaktorové ověření, jakmile ho Platforma nabídne.
- [ ] **Z** Pravidlo provozovny: při odchodu pracovníka přístup hned zrušit.

## 14. Test před spuštěním

- [ ] Zkušební rezervace v portálu na telefonu i počítači; zrušení zdarma, pozdní zrušení s poplatkem, omluvenka a náhradní termín, čekací listina.
- [ ] QR platba malou částkou a potvrzení přijaté platby.
- [ ] Připomínka termínu e-mailem (testovací klient).
- [ ] Nákup permanentky online a odstoupení od smlouvy (jen nezdravotní služby).
- [ ] Export údajů klienta a anonymizace na testovacím klientovi.
- [ ] Odkazy na obchodní podmínky a informace o zpracování v registraci a v průvodci rezervací.
- [ ] Smazat nebo anonymizovat testovací klienty a rezervace.

## 15. Školení

- [ ] **Majitel** (60–90 min): nastavení a vazba storno pravidel na obchodní podmínky, přístupy týmu, statistiky, nástroje GDPR (export a anonymizace klienta, souhlasy), právní texty, kde vidí Platnost licence, jak kontaktovat podporu.
- [ ] **Recepce** (60 min): kalendář, rezervace po telefonu (přečíst klientovi storno pravidla, potvrzení e-mailem), zrušení a výjimky z poplatku, omluvenky, potvrzování QR plateb, permanentky a kredit, čekací listina, odstoupení a vrácení peněz.
- [ ] **Pracovníci** (30 min): vlastní kalendář a docházka.
- [ ] Předat krátký návod, kontakty podpory a doby reakce (Příloha 3 licenční smlouvy) a postup při výpadku (rezervace po telefonu, zápis později).

## 16. Spuštění

**Fáze 1 – jen tým (1–2 týdny)**

- [ ] Tým pracuje v administraci, rezervace zapisuje recepce; klientský portál ještě není veřejně odkázaný.
- [ ] Denně kontrolovat Komunikace → Odeslané (neodeslané zprávy) a čekající QR platby.

**Fáze 2 – klienti**

- [ ] Zveřejněné právní texty (krok 9).
- [ ] Odkaz na rezervace na webu, v e-mailech a na recepci (krok 6).
- [ ] **PP** Oznámit zákazníkovi Spuštění e-mailem (článek 6.3 licenční smlouvy) – od tohoto dne běží Fakturační období (A), resp. první rok provozu (B).
- [ ] První týden denně kontrolovat odeslané zprávy a platby.

## 17. Po spuštění

- [ ] **Den 14:** kontrolní hovor – co nefunguje, doručitelnost e-mailů, dotazy recepce.
- [ ] **Den 30:** projít statistiky a nastavení, sebrat zpětnou vazbu a náměty na úpravy (Příloha 4), požádat o referenci (jen se souhlasem).
- [ ] Potvrdit dokončení onboardingu e-mailem (článek 6.3).

## 18. Obnova licence a pravidelné připomínky

| Kdy | Co | Kdo |
|---|---|---|
| 14 dní před koncem Platnosti licence (A měsíčně) | faktura na další měsíc; po úhradě prodloužit Platnost licence | PP |
| 60 dní před koncem roku (A ročně, B) | upozornění na obnovu; změny ceny oznámit nejméně 30 dní (inflace), resp. 60 dní (jiné změny) předem | PP |
| 30 dní před koncem roku provozu (B) | faktura Poplatku za provoz | PP |
| po splatnosti | upomínky a omezení podle `cenik-a-licence.md`, část 10 (ochranná lhůta → jen pro čtení → pozastavení) | PP |
| 7 dní před koncem zkoušky | připomínka konce zkušebního období | PP |
| měsíčně | vyúčtování e-mailů nad limit | PP |
| zhruba každých 5 měsíců | obnova tokenu Fio (platí nejvýše 180 dní) | Z, připomíná PP |
| 30 dní před změnou | oznámení nového dalšího zpracovatele (smlouva o zpracování, článek 7.2) | PP |
| při změně storno pravidel nebo ceníku | nová verze obchodních podmínek s datem účinnosti, archiv starých verzí | Z |
| ročně | revize přístupů týmu, kontrola právních textů po změnách zákonů, obnova domény (registrátor) | Z |
| každých 6 měsíců | test obnovy ze zálohy, aktualizace úschovy zdrojového kódu (je-li sjednána) | PP |

## 19. Ukončení spolupráce

- [ ] Potvrdit přijetí výpovědi nebo odstoupení e-mailem s datem skončení smlouvy.
- [ ] Nabídnout pomoc s přechodem (přechodné období) a **úplný export zdarma** (JSON a CSV s popisem struktury) do 10 pracovních dnů od žádosti (článek 18 licenční smlouvy).
- [ ] Po skončení **exportní lhůta 60 dní**: majitel má přístup jen pro čtení, portál ukazuje kontakt na provozovnu.
- [ ] Odebrat vlastní doménu z nastavení; zákazník zneplatní token Fio a upraví DNS.
- [ ] **Výmaz** do 30 dní po exportní lhůtě, ze záloh nejpozději po 30 dnech; poslat potvrzení o výmazu.
- [ ] Označení `/<označení>` nepřidělovat jinému zákazníkovi 12 měsíců.

## Evidence zákazníka

Co si o každém zákazníkovi vést (např. v tabulce zákazníků):

| Údaj | Příklad |
|---|---|
| zákazník, IČO, provozovny | [NÁZEV], [IČO], [ADRESY] |
| varianta, tarif, Platnost licence | A měsíčně · Standard · do [DATUM] |
| smlouvy | licenční smlouva č. [ČÍSLO] ze dne [DATUM]; smlouva o zpracování ze dne [DATUM], verze Přílohy 1 [DATUM] |
| kontakty | oprávněná osoba k pokynům, kontakt pro incidenty, fakturace |
| druh služeb | zdravotní / nezdravotní / obojí (varianta Z / N) |
| adresa a odesílatel | doména nebo `/<označení>`; odesílací e-mail |
| Fio | ano / ne; konec platnosti tokenu |
| právní texty | verze a datum účinnosti zveřejněných obchodních podmínek a informací o zpracování |
| slevy | výše a datum konce |
| onboarding | dokončen dne [DATUM]; Spuštění dne [DATUM] |
