# Texty ke zveřejnění na webu platformy

Tady jsou **vlastní dokumenty platformy Bookáček** (provozovatel Open tennis group s.r.o.):

- `ochrana-osobnich-udaju.md` – ochrana osobních údajů (web bookacek.cz, uživatelé a zákazníci z provozoven; pro klienty provozoven vysvětluje, že správcem je provozovna),
- `obchodni-podminky.md` – podmínky používání Bookáčku (klienti provozoven, provozovny).

`npm run build:prod` z nich vytvoří stránky `/ochrana-osobnich-udaju.html` a `/obchodni-podminky.html`. Odkazuje na ně patička a přihlášení na úvodní stránce
a aplikace je ukáže tam, kde provozovna ještě nemá vlastní texty. Sestavení odmítne soubor, který obsahuje „PRACOVNÍ NÁVRH“, poznámky pro právníka nebo údaje
v [hranatých závorkách]. Před prvním zveřejněním je doporučeno nechat texty zkontrolovat advokátem.

**Obchodní podmínky a informace o zpracování osobních údajů jednotlivých provozoven** sem nepatří – každá provozovna je má v aplikaci
(Nastavení → Právní texty → Vytvořit podle nastavení). Generátor je skládá ze šablon v `docs/legal/obchodni-podminky.md`
a `docs/legal/zasady-ochrany-osobnich-udaju.md` a z nastavení provozovny (`src/screens/settings/legalGenerator.ts`).
