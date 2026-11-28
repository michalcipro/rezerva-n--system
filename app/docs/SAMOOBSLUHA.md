# Samoobsluha provozoven – koncept

Provozovatel platformy dodává software, provoz, odesílání e-mailů, licence, fakturaci licencí a podporu.
Všechno, co patří konkrétní provozovně, si nastaví její majitel sám v administraci. Konzole `/platforma`
slouží vlastníkovi platformy jen k dohledu, výjimkám a podpoře.

## Rozhodnutí (15. 11. 2026)

| Otázka | Rozhodnutí |
|---|---|
| Veřejná registrace nových zákazníků | **Ne.** Provozovnu zakládá vlastník platformy v konzoli (po uzavření smlouvy). Majitel pak nastaví vše ostatní sám. |
| Fakturace licencí | **Faktury vznikají přímo v aplikaci.** Vystavuje je provozovatel platformy **Open tennis group s.r.o.** (IČO 04153235), který **není plátcem DPH** – faktury jsou bez DPH s větou „Nejsem plátce DPH“ (stane-li se plátcem, připočte se DPH). Splatnost 14 dní. Doporučený postup (čeká na potvrzení): výzva k platbě → po připsání platby faktura označená „Uhrazeno“ (u plátce DPH by to byl daňový doklad k přijaté platbě), viz [rešerše](business/faktury-nalezitosti.md), kap. 3.2. |
| Platební brána (platby kartou online) | Zatím ne. |
| SMS | Zatím ne – s klienty se komunikuje **jen e-mailem**. SMS jsou v rozhraní skryté, kód zůstává vypnutý pro případné pozdější použití. |

## Co si provozovna nastaví sama

**Už hotové:** služby a ceník, tým, přístupy a pracovní doby, storno podmínky, připomínky, číslo účtu
pro QR platby, šablony zpráv, vzhled (barva, logo), názvosloví, moduly, právní texty, import a export dat.

**Doplnit:**

1. **Fakturační údaje a spuštění**
   - **Údaje firmy:** obchodní firma nebo jméno, IČO (načtení z ARES), DIČ, plátce DPH, sídlo, údaj o zápisu
     v rejstříku, adresa provozovny, telefon, e-mail, web.
   - **E-mail pro faktury:** sem provozovatel platformy posílá faktury za licenci.
   - **Kde se údaje použijí:** doklady pro klienty, patička e-mailů, právní texty, faktury od platformy.
   - **Kontrolní seznam spuštění na Přehledu:** fakturační údaje, odesílatel e-mailů, účet, služby,
     pracovní doby, právní texty. Tlačítko „Spustit online rezervace“; do spuštění si klienti online
     nerezervují.
2. **Párování plateb**
   - **Fio:** token si majitel vloží sám (šifrovaně) a vidí stav napojení i upozornění před koncem platnosti.
   - **Ostatní banky:** nahraje výpis z banky (CSV / GPC) a platby se spárují.
3. **E-maily**
   - **Výchozí stav (hotovo):** odesílá se z adresy platformy se jménem provozovny a odpovědí na její e-mail.
   - **Vlastní doména:** majitel zadá doménu, aplikace mu ukáže záznamy pro správce domény a doménu ověří.
   - **Další:** podpis s údaji firmy, tlačítko „poslat zkušební e-mail“, upozornění pro tým (nová rezervace,
     zrušení, denní přehled).
4. **Souhlasy majitele**
   - **Při prvním přihlášení:** majitel kliknutím přijme licenční podmínky a smlouvu o zpracování osobních
     údajů. Uloží se verze, čas a kdo souhlasil, včetně souhlasu s elektronickými fakturami.
   - **Průvodce prvním nastavením:** navazuje na kontrolní seznam.
5. **Předplatné a faktury za licenci** (náležitosti a postup: [business/faktury-nalezitosti.md](business/faktury-nalezitosti.md))
   - **Stránka „Předplatné“ v administraci:** tarif, platnost, využití a faktury ke stažení.
   - **Tarify a limity:** Start / Standard / Profi (počet pracovníků, moduly) hlídá systém. Období je měsíc,
     rok nebo doživotní licence s ročním poplatkem za provoz.
   - **Vystavování:** před začátkem období odejde e-mailem výzva k platbě (VP, není daňový doklad) v PDF
     s QR Platbou. Po připsání platby na účet provozovatele platformy se spáruje podle VS, systém sám
     vystaví daňový doklad k přijaté platbě (DP, datum přijetí úplaty) a prodlouží licenci. DPH tak
     vzniká jen z přijatých peněz. Před splatností a po ní odejdou připomínky.
   - **Opravy:** opravný daňový doklad při změně tarifu, vrácení nebo chybě. Vystavený doklad se nemaže.
   - **Pro účetní:** roční číselné řady bez mezer (VP, DP, OD), neměnný archiv 10 let, export
     (CSV, později ISDOC / účetní programy), data pro kontrolní hlášení.
   - **Smlouva:** souhlas odběratele s elektronickými doklady (§ 26 odst. 3 zákona o DPH) – návrh textu
     v rešerši, kap. 4.5.
   - **Ukončení:** majitel zruší předplatné sám. Následuje export dat, 60 dní jen pro čtení a potom
     automatický výmaz.
6. **Doklady provozoven klientům**
   - **Co vzniká:** faktura nebo doklad o zaplacení za permanentky, termíny a kredit, s údaji provozovny,
     vlastní číselnou řadou, značkou a logem.
   - **Varianty:** plátce a neplátce DPH a osvobozená zdravotní služba. Na požádání klienta (zákon o ochraně
     spotřebitele) i automaticky po platbě.
   - **EET 2.0 od 1. 1. 2027** (zákon č. 180/2026 Sb.): platby na recepci (hotově, kartou, QR) eviduje
     provozovna – zdarma v aplikaci finanční správy MOJE EET, později případně přímo z platformy
     (k rozhodnutí).
7. **Adresa a web:** změna `/adresy` majitelem, vlastní doména s ověřením, tlačítko nebo okno „Rezervovat“
   pro vlastní web.
8. **Bezpečnost:** dvoufázové přihlášení majitele, citlivé údaje jen pro majitele a šifrovaně, přehled
   přístupů podpory platformy.

## Pořadí práce

| Etapa | Obsah | Stav |
|---|---|---|
| 1 | Fakturační údaje, ARES, kontrolní seznam a spuštění online rezervací | rozpracováno |
| – | Komunikace jen e-mailem (skrýt SMS) | rozpracováno |
| – | Náležitosti faktur (rešerše) a návrh vzhledu faktur | rozpracováno |
| 2 | Fakturace licencí: doklady, číselné řady, PDF, e-mail, párování, prodlužování, opravy | po schválení vzhledu |
| 3 | Párování plateb nastavitelné majitelem (Fio, výpisy) | |
| 4 | E-maily: podpis, zkušební e-mail, vlastní doména, upozornění pro tým | |
| 5 | Souhlasy majitele a průvodce | |
| 6 | Předplatné: tarify a limity, ukončení účtu a výmaz | |
| 7 | Doklady provozoven klientům | |
| 8 | Vlastní doména a tlačítko na web, dvoufázové přihlášení | |

Mimo rozsah teď: veřejná registrace, platební brána, SMS.
