# Informace o zpracování osobních údajů

> **PRACOVNÍ NÁVRH K PRÁVNÍ KONTROLE – NEZVEŘEJŇOVAT BEZ POSOUZENÍ ADVOKÁTEM.**
> Vzor připravil provozovatel platformy Bookáček jako podklad pro provozovny, které platformu používají. Nejde o právní radu. Správcem osobních údajů Klientů je provozovna; informace vydává svým jménem a odpovídá za ně.
> Stav právních předpisů a podmínek poskytovatelů ověřován k 13. 11. 2026; úpravy pro platformní model 15. 11. 2026.
>
> - Údaje v [hranatých závorkách] doplní nebo potvrdí provozovna – zejména doby uchování.
> - **[VARIANTA Z]** – text pro provozovnu, která poskytuje **zdravotní služby** (např. fyzioterapii jako poskytovatel zdravotních služeb). **[VARIANTA N]** – text pro **nezdravotní služby** (masáže, wellness, fitness, kosmetika). Provozovna s oběma druhy služeb ponechá oba texty.
> - [VARIANTA …] bez písmene znamená, že provozovna vybere jednu možnost podle toho, jak skutečně funguje.
> - Bloky „K ověření právníkem“, „Pro Provozovnu“ a „Pro provozovatele platformy“ jsou poznámky k návrhu. Před zveřejněním je odstraňte.

Verze [VERZE] · platné od [DATUM ÚČINNOSTI]

Tento dokument vysvětluje, jak **[NÁZEV PROVOZOVNY]** zpracovává osobní údaje Klientů a zájemců o služby při rezervacích, poskytování služeb, platbách a komunikaci. Informace poskytujeme podle čl. 13 a 14 nařízení (EU) 2016/679 (obecné nařízení o ochraně osobních údajů, „GDPR“) a zákona č. 110/2019 Sb., o zpracování osobních údajů.

## 1. Kdo vaše údaje zpracovává (správce)

**[NÁZEV PROVOZOVNY]**, IČO [IČO], se sídlem [SÍDLO], e-mail [E-MAIL], telefon [TELEFON], web [WEB] (dále „my“).

Pověřenec pro ochranu osobních údajů: [VARIANTA A: Pověřence jsme nejmenovali, protože nám to zákon neukládá. S dotazy se obracejte na [E-MAIL].] [VARIANTA B: [JMÉNO], [E-MAIL], [TELEFON].]

Dotazy a žádosti týkající se osobních údajů posílejte na [E-MAIL] nebo je uplatněte osobně na recepci.

> **K ověření právníkem:** Povinnost jmenovat pověřence (čl. 37 odst. 1 písm. c) GDPR). **[VARIANTA Z]** Podle recitálu 91 není zpracování údajů pacientů jednotlivým zdravotníkem „rozsáhlé“; provozovna s více terapeuty a sdílenou evidencí je ale šedá zóna. Posouzení zdokumentovat a zvážit dobrovolné zjednodušené posouzení vlivu (DPIA), zejména pokud se v systému někdy zapnou klinické poznámky. **[VARIANTA N]** U provozovny bez zdravotních služeb a bez rozsáhlého profilování se povinnost zpravidla nepředpokládá – posouzení zdokumentovat.

## 2. Kdo pro nás údaje zpracovává (zpracovatel)

Rezervační systém (webovou aplikaci a klientský portál, dále „Platforma“, v textu též „systém“ nebo „aplikace“) pro nás provozuje **Open tennis group s.r.o.**, IČO 04153235, se sídlem Majerského 2047/1, Chodov, 149 00 Praha 4 (provozovatel Platformy). Provozovatel Platformy zpracovává osobní údaje jen podle našich pokynů na základě smlouvy o zpracování osobních údajů (čl. 28 GDPR) a nepoužívá je pro své vlastní účely. Platformu poskytuje i dalším provozovnám; vaše údaje jsou od jejich údajů odděleny a jiné provozovny k nim nemají přístup. Poskytovatele, které provozovatel Platformy k jejímu provozu využívá, uvádíme v části 7.

[Pokud jste klientem i jiné provozovny, která používá stejnou Platformu, má tato provozovna vaše údaje jen tehdy, když jste se zaregistrovali i u ní. Údaje si provozovny navzájem nepředávají.]

> **Pro provozovatele platformy:** Ověřit technické řešení přihlašování: jeden přihlašovací účet (e-mail) může být v Supabase Auth propojen s kartami klienta u více provozoven (`client_accounts` po provozovnách). Větu v hranaté závorce ponechat jen tehdy, pokud to tak skutečně funguje a provozovny nevidí, že je Klient registrován i jinde.

## 3. Jaké údaje zpracováváme

- **Identifikační a kontaktní údaje:** jméno a příjmení, e-mail, telefon, [datum narození – nepovinné].
- **Údaje o klientském účtu:** přihlašovací e-mail, údaje o přihlášení (čas, IP adresa, zařízení). Heslo ukládáme jen v podobě, ze které ho nelze zpětně zjistit.
- **Rezervace a docházka:** služba, Pracovník (terapeut, trenér, lektor, kosmetička…), datum a čas, způsob rezervace (online, recepce, telefon), stav termínu (proběhl, zrušen, omluven, nedostavení), čas a způsob zrušení, omluvenky, náhradní termíny, zápisy na čekací listinu, vaše poznámka k rezervaci.
- **Platby a předplacené služby:** ceny, způsob a stav plateb, [kredit a jeho pohyby, bonusy,] [permanentky,] storno poplatky, platební výzvy (variabilní symbol, splatnost). U bankovních převodů údaje z výpisu z našeho účtu: jméno a číslo účtu plátce, částka, variabilní symbol, zpráva pro příjemce a datum platby.
- **Komunikace:** odeslané e-maily a informace o jejich doručení, souhlas s obchodními sděleními a odhlášení (kdy a jakým způsobem).
- **Interní poznámky** personálu k organizaci služeb (např. „preferuje ranní termíny“).
- **Technické a bezpečnostní údaje:** záznamy o tom, kdo, kdy a jakou akci v systému provedl, IP adresa a údaje o prohlížeči při používání aplikace.
- **Údaje o zdraví** – viz část 5.

Do rezervačního systému neukládáme rodné číslo, údaje o zdravotní pojišťovně, údaje o platebních kartách ani zdravotnickou dokumentaci.

> **Pro Provozovnu:** Údaje o kreditu a permanentkách ponechte jen tehdy, máte-li tyto moduly zapnuté (Nastavení → Moduly).

## 4. Proč údaje zpracováváme, na jakém základě a jak dlouho

| Účel | Jaké údaje | Právní základ | Jak dlouho |
|---|---|---|---|
| Vedení klientského účtu, rezervace a poskytnutí služeb, včetně storno pravidel, omluvenek, náhradních termínů a čekací listiny | identifikační a kontaktní údaje, rezervace a docházka, poznámka k rezervaci | plnění smlouvy – čl. 6 odst. 1 písm. b) GDPR; **[VARIANTA Z]** u zdravotních služeb také čl. 9 odst. 2 písm. h) GDPR (část 5) | po dobu trvání účtu; od poslední rezervace nebo platby ještě [3 roky] (obecná promlčecí lhůta), potom údaje anonymizujeme |
| Servisní zprávy – potvrzení, připomínky e-mailem, nabídky z čekací listiny, upozornění na náhrady a permanentky, platební údaje | kontaktní údaje, údaje o termínu | plnění smlouvy – čl. 6 odst. 1 písm. b) GDPR | záznam o odeslané zprávě [12 měsíců] |
| Platby, kredit a permanentky; účetnictví [a daně] | platební údaje, identifikační údaje | plnění smlouvy a právní povinnost – čl. 6 odst. 1 písm. b) a c) GDPR (zákon č. 563/1991 Sb., o účetnictví[; zákon č. 235/2004 Sb., o DPH]) | účetní záznamy 5 let od konce účetního období (§ 31 zákona o účetnictví)[; daňové doklady 10 let od konce zdaňovacího období (§ 35 zákona o DPH)] |
| Párování plateb s výpisem z našeho bankovního účtu – podle variabilního symbolu nebo vašeho jména ve zprávě pro příjemce (QR kód ho vyplní sám) | údaje z bankovního výpisu (část 3) | oprávněný zájem na rychlém a spolehlivém přiřazení plateb – čl. 6 odst. 1 písm. f) GDPR | jako účetní záznamy |
| Vymáhání pohledávek a obrana právních nároků (např. neuhrazené poplatky, spory) | údaje o příslušné rezervaci, platbě a komunikaci | oprávněný zájem – čl. 6 odst. 1 písm. f) GDPR; u údajů o zdraví čl. 9 odst. 2 písm. f) GDPR | [3 roky] od vzniku nároku, popř. do skončení sporu |
| Novinky a nabídky e-mailem (obchodní sdělení) [MODUL KAMPANĚ] | jméno, e-mail, obecné informace o tom, jaké druhy služeb využíváte (bez zdravotních údajů – část 5) | souhlas – čl. 6 odst. 1 písm. a) GDPR a § 7 odst. 2 zákona č. 480/2004 Sb. [VARIANTA – zákaznická výjimka: u stávajících Klientů pro naše vlastní obdobné služby oprávněný zájem – čl. 6 odst. 1 písm. f) GDPR a § 7 odst. 3 zákona č. 480/2004 Sb.] | do odvolání souhlasu nebo odhlášení; záznam o souhlasu a odhlášení ještě [3 roky] jako doklad |
| Údaje o zdraví [a zdravotnická dokumentace] | viz část 5 | viz část 5 | viz část 5 |
| Bezpečnost a provoz systému – přihlašování, auditní záznamy, ochrana proti zneužití, zálohy | technické údaje, záznamy o akcích | oprávněný zájem na bezpečnosti systému a prokazatelnosti změn – čl. 6 odst. 1 písm. f) GDPR | auditní a bezpečnostní záznamy [12 měsíců]; zálohy se přepisují nejpozději po [30 dnech] |
| Vyřizování vašich žádostí, reklamací a stížností | obsah žádosti a komunikace | právní povinnost a oprávněný zájem – čl. 6 odst. 1 písm. c) a f) GDPR | [3 roky] od vyřízení |

**K rezervacím nepotřebujeme váš souhlas.** Údaje potřebné k vedení účtu, rezervacím a poskytnutí služeb zpracováváme proto, že bez nich vám službu nemůžeme poskytnout (plnění smlouvy). Souhlas žádáme jen tam, kde ho vyžaduje zákon – u obchodních sdělení [a **[VARIANTA N]** u zdravotního dotazníku, pokud ho používáme]. Pokud vás zaregistrujeme na recepci nebo po telefonu, zpracováváme údaje ze stejných důvodů.

> **K ověření právníkem:**
> - Doby uchování v hranatých závorkách – zvolit a odůvodnit (promlčení podle § 629 OZ; u nároků z deliktů a u začátku běhu promlčecí lhůty může být potřeba delší doba). Systém zatím automatický výmaz nebo anonymizaci po uplynutí lhůt neprovádí – viz README.
> - Zákaznická výjimka podle § 7 odst. 3 zákona č. 480/2004 Sb. platí jen pro vlastní **obdobné** produkty nebo služby, kontakt musí být získán v souvislosti s prodejem a Klient musí mít možnost zasílání odmítnout při získání kontaktu i v každé zprávě. Zda jsou různé služby provozovny (např. fyzioterapie, masáže a tréninky, nebo různá kosmetická ošetření) vzájemně „obdobnými“ službami, je nejisté – výslovný souhlas je bezpečnější. Systém dnes posílá kampaně jen Klientům se souhlasem.
> - Zákon č. 480/2004 Sb. má nahradit zákon o digitální ekonomice (sněmovní tisk 69): Poslanecká sněmovna ho schválila 4. 11. 2026, projedná ho Senát. Po vyhlášení upravit odkazy.

## 5. Údaje o zdraví

5.1 Údaje o zdraví patří mezi zvláštní kategorie osobních údajů (čl. 9 GDPR). Může jít i o údaje, ze kterých lze zdravotní stav jen odvodit – například už to, že si rezervujete určitou zdravotní službu (třeba fyzioterapii pánevního dna), nebo co napíšete do poznámky k rezervaci (např. úraz, těhotenství, alergie). Proto s takovými údaji zacházíme jako s citlivými: přístup k nim má jen náš personál vázaný mlčenlivostí a do e-mailů dáváme jen nezbytné údaje o termínu.

5.2 **[VARIANTA Z]** U [fyzioterapie] a dalších zdravotních služeb zpracováváme údaje o zdraví za účelem poskytování zdravotní péče a řízení zdravotních služeb – čl. 9 odst. 2 písm. h) a odst. 3 GDPR. Naši zdravotničtí pracovníci jsou vázáni povinnou mlčenlivostí (§ 51 zákona č. 372/2011 Sb., o zdravotních službách).

5.3 **[VARIANTA Z] Zdravotnická dokumentace.** [Zdravotnickou dokumentaci vedeme, protože nám to ukládá zákon – čl. 6 odst. 1 písm. c) a čl. 9 odst. 2 písm. h) GDPR, zákon č. 372/2011 Sb. a vyhláška č. 444/2024 Sb., o zdravotnické dokumentaci. Uchováváme ji po dobu stanovenou touto vyhláškou – obecně 5 let od 1. ledna roku následujícího po posledním zápisu, pro některé druhy péče déle.] Zdravotnickou dokumentaci nevedeme v rezervačním systému, ale v [NÁZEV SYSTÉMU / v listinné podobě]. Funkce klinických poznámek je v rezervačním systému vypnutá.

5.4 **[VARIANTA N]** Naše služby nejsou zdravotní službou a údaje o vašem zdraví k nim zpravidla nepotřebujeme. Pokud před službou potřebujeme znát vaše zdravotní omezení (např. vyplněním dotazníku před masáží, tréninkem nebo kosmetickým ošetřením), zpracováváme je jen s vaším výslovným souhlasem – čl. 9 odst. 2 písm. a) GDPR. Souhlas můžete kdykoli odvolat. Údaje uchováváme po dobu, kdy k nám docházíte, a nejvýše [12 měsíců] po poslední návštěvě. Pokud nám zdravotní omezení sdělíte jen ústně nebo v poznámce k rezervaci, zapíšeme si nejvýše to, co je nezbytné, aby služba byla pro vás bezpečná.

5.5 **Poznámka k rezervaci** je nepovinná. Pište do ní jen to, co je pro objednání opravdu potřeba; podrobnosti o zdravotním stavu probereme osobně. Poznámku vidí jen náš personál.

5.6 **Údaje o zdraví nepoužíváme k marketingu.** Novinky a nabídky necílíme podle toho, jaké zdravotní služby využíváte nebo co jste nám o svém zdraví sdělili, a v e-mailech neuvádíme diagnózy.

> **Pro Provozovnu:** Pokud by se klinické poznámky v systému zapnuly (`settings.features.clinicalNotes`), je nutné předem upravit tento dokument, smlouvu o zpracování (čl. 3.3) a posoudit, zda nejde o zdravotnickou dokumentaci podle vyhlášky č. 444/2024 Sb. (náležitosti zápisů, podpis, doba uchování). Zdravotní dotazníky (varianta N) v systému nevyplňujte do poznámek – vedou se mimo něj.

> **K ověření právníkem:**
> - **[VARIANTA Z]** Zda je provozovna poskytovatelem zdravotních služeb pro všechny fyzioterapeutické a přístrojové služby; pokud ne, chybí pro údaje o zdraví z rezervací právní základ podle čl. 9 odst. 2 písm. h) GDPR a bylo by nutné jiné řešení (výslovný souhlas, minimalizace).
> - **[VARIANTA N]** Nahodilé zdravotní údaje v poznámkách (alergie na kosmetické přípravky, úrazy u tréninku) – zda postačí minimalizace a čl. 9 odst. 2 písm. a) GDPR, nebo je nutné poznámky omezit technicky.
> - Odvozené zdravotní údaje: SDEU C-184/20 (OT, 1. 8. 2022 – údaje, které zvláštní kategorii odhalují nepřímo) a C-21/23 (Lindenapotheke, 4. 10. 2024 – objednávky léčiv jako údaje o zdraví). Dopad na názvy služeb v rezervacích, v e-mailech a ve „zprávě pro příjemce“ u QR platby, kterou zpracovávají banky.
> - Vyhláška č. 444/2024 Sb. nahradila od 1. 1. 2025 vyhlášku č. 98/2012 Sb. Ověřit dobu uchování dokumentace pro ambulantní fyzioterapii v příloze č. 3.

## 6. Odkud údaje máme a které jsou povinné

- Údaje získáváme **od vás** (registrace, rezervace, komunikace), **od našeho personálu** (zápis docházky a plateb), **z výpisu z našeho bankovního účtu** (při platbě převodem) [a od vašeho zákonného zástupce].
- **Povinné** jsou jméno, příjmení a e-mail nebo telefon – bez nich vám rezervaci nemůžeme vytvořit. Telefon použijeme jen k domluvě o vašich termínech. Datum narození a poznámka k rezervaci jsou nepovinné.
- **Datum narození** používáme k rozlišení Klientů se stejným jménem [a – jen pokud jste souhlasili s obchodními sděleními – k zaslání přání k narozeninám].

## 7. Komu údaje předáváme

**Náš personál** (recepce, terapeuti, trenéři, lektoři, kosmetičky a další Pracovníci) vidí údaje v rozsahu, který potřebuje ke své práci.

**Zpracovatelé**, kteří pro nás údaje zpracovávají podle smlouvy:

| Kdo | Co pro nás dělá | Kde jsou údaje uloženy | Přístup mimo EU a záruky |
|---|---|---|---|
| Open tennis group s.r.o. – provozovatel Platformy (viz část 2) | provoz, správa a podpora rezervačního systému | v EU (viz níže) | – |
| Supabase (Supabase Pte. Ltd., Singapur; technická podpora Supabase, Inc., USA) – další zpracovatel provozovatele Platformy | databáze, přihlašování do účtu, zálohy | EU – datové centrum ve Frankfurtu nad Mohanem (Německo) | vzdálený přístup podpory a provozu, technická a provozní data; standardní smluvní doložky |
| Cloudflare, Inc., USA – další zpracovatel provozovatele Platformy | hosting webové aplikace a doručování obsahu; zpracovává IP adresu a technické údaje o požadavku (aplikace sama osobní údaje neobsahuje) | globální síť datových center, včetně USA | EU–US Data Privacy Framework a standardní smluvní doložky |
| Brevo SAS, Francie – další zpracovatel provozovatele Platformy | odesílání e-mailů | EU | případně u dalších zpracovatelů Brevo; standardní smluvní doložky, popř. EU–US Data Privacy Framework |

**Samostatní správci**, kterým údaje předáváme nebo od kterých je získáváme:

- [Je-li zapnuto párování plateb:] **Fio banka, a.s.**, IČO 61858374 – banka, u které máme účet. Z výpisu z našeho účtu přebíráme údaje o přijatých platbách. Banka zpracovává platební údaje jako samostatný správce podle svých podmínek; není naším zpracovatelem.
- Vaše banka – když platíte převodem nebo když vám vracíme peníze.
- [Účetní / daňový poradce [NÁZEV]] a [advokát] v rozsahu nezbytném pro jejich služby.
- Orgány veřejné moci, pokud nám to ukládá zákon (např. Česká obchodní inspekce, [krajský úřad,] živnostenský úřad, finanční úřad, soudy, Policie ČR).
- [Poskytovatel nástroje pro online konzultace: [NÁZEV, SÍDLO] – zpracovatel / samostatný správce.]

Vaše údaje neprodáváme a nepředáváme nikomu pro jeho vlastní marketing.

> **Pro Provozovnu:** Doplňte poskytovatele videohovorů (jen pokud nabízíte online konzultace – služba „Online konzultace“ je ve výchozím katalogu Platformy), účetní firmu a další příjemce. Řádek Fio banky ponechte jen tehdy, pokud skutečně zapnete automatické párování plateb.

## 8. Předávání údajů mimo Evropskou unii

Údaje ukládáme v EU a mimo EU je záměrně nepředáváme. Někteří poskytovatelé ale patří do skupin se sídlem mimo EU (USA, Singapur) a mohou k údajům přistupovat kvůli technické podpoře a provozu, případně zpracovávat technické údaje (IP adresy) ve své celosvětové síti. Takové předání je chráněno:

- rozhodnutím Evropské komise o odpovídající ochraně – rámec ochrany osobních údajů EU–USA (EU–US Data Privacy Framework, prováděcí rozhodnutí (EU) 2023/1795) u certifikovaných společností v USA, nebo
- standardními smluvními doložkami schválenými Evropskou komisí (prováděcí rozhodnutí (EU) 2021/914).

Na požádání vám poskytneme informace o těchto zárukách.

> **K ověření právníkem:** Smluvním partnerem Supabase je Supabase Pte. Ltd. (Singapur), pro Singapur rozhodnutí o odpovídající ochraně neexistuje – předání stojí na standardních smluvních doložkách v DPA Supabase (a jejím posouzení dopadu předání). Supabase podle svých stránek nezaručuje, že určité kategorie dat (údaje o účtu, žádosti o podporu, provozní telemetrie, doručování obsahu) region neopustí. Platnost Data Privacy Framework: Tribunál žalobu zamítl (T-553/23, 3. 9. 2025), odvolání C-703/25 P je u Soudního dvora projednáváno.

## 9. Vaše práva

- **Přístup (čl. 15 GDPR)** – můžete zjistit, jaké údaje o vás máme, a dostat jejich kopii. Systém umožňuje údaje Klienta exportovat.
- **Oprava (čl. 16)** – kontaktní údaje upravíte sami v účtu, ostatní opravíme na požádání.
- **Výmaz (čl. 17)** – na požádání účet zrušíme a vaše údaje vymažeme nebo anonymizujeme (systém umožňuje anonymizaci: záznamy zůstanou jen jako anonymní statistika). Údaje, které musíme uchovat ze zákona (účetní záznamy[, **[VARIANTA Z]** zdravotnická dokumentace]), si ponecháme jen po stanovenou dobu.
- **Omezení zpracování (čl. 18)** – např. po dobu, kdy ověřujeme vaši námitku nebo přesnost údajů.
- **Přenositelnost (čl. 20)** – údaje, které jste nám poskytli a které zpracováváme automatizovaně na základě smlouvy nebo souhlasu, vám předáme ve strojově čitelném formátu (JSON nebo CSV).
- **Námitka (čl. 21)** – proti zpracování na základě oprávněného zájmu. Proti obchodním sdělením můžete vznést námitku kdykoli a bez udání důvodu; pak vám je přestaneme posílat.
- **Odvolání souhlasu (čl. 7 odst. 3)** – kdykoli v účtu (Souhlasy a soukromí), odkazem v e-mailu nebo zprávou na [E-MAIL]. Odvolání nemá vliv na zpracování před ním.
- **Automatizované rozhodování** – systém automaticky pozastaví online rezervace po [3] nedostaveních během [90 dní]. Rezervovat můžete dál přes recepci a na požádání situaci posoudí člověk. Jiné automatizované rozhodování ani profilování s právními nebo obdobně závažnými účinky neprovádíme.

**Jak práva uplatnit:** e-mailem na [E-MAIL], osobně na recepci nebo dopisem na [SÍDLO]. Odpovíme bez zbytečného odkladu, nejpozději do 1 měsíce; ve složitých případech můžeme lhůtu prodloužit o další 2 měsíce, o čemž vás budeme informovat. Uplatnění práv je zdarma. Abychom údaje nevydali nesprávné osobě, můžeme vás požádat o ověření totožnosti.

## 10. Stížnost u dozorového úřadu

Pokud se domníváte, že s vašimi údaji zacházíme v rozporu s předpisy, můžete podat stížnost u **Úřadu pro ochranu osobních údajů**, Pplk. Sochora 27, 170 00 Praha 7, web https://uoou.gov.cz, e-mail posta@uoou.gov.cz, datová schránka qkbaa2n. Budeme rádi, když se nejdřív obrátíte na nás – většinu věcí vyřešíme rychle.

## 11. Jak údaje chráníme

- Data jsou uložena v datovém centru v EU.
- Komunikace mezi vaším zařízením a systémem je šifrovaná (HTTPS), data v databázi i zálohy jsou šifrované.
- Vy v aplikaci vidíte jen své údaje. Náš personál má přístup podle své role (majitel, recepce, Pracovník) a s údaji pracuje jen v rozsahu své práce. Jiné provozovny, které používají stejnou Platformu, k vašim údajům přístup nemají.
- Administrátorské účty jsou chráněny vícefaktorovým ověřením.
- Systém zaznamenává, kdo a kdy údaje změnil.
- Údaje denně zálohujeme.
- Všichni, kdo s údaji pracují, jsou vázáni mlčenlivostí.

## 12. Cookies a úložiště v prohlížeči

Aplikace **nepoužívá analytické, reklamní ani jiné sledovací cookies** a údaje o vašem prohlížení nesdílí s reklamními sítěmi. Do vašeho prohlížeče ukládá jen to, co je technicky nezbytné pro službu, kterou jste si vyžádali:

- údaje o přihlášení – abyste zůstali přihlášeni a mohli bezpečně spravovat své rezervace,
- bezpečnostní údaje – ochrana proti zneužití,
- předvolby rozhraní, které jste sami zvolili (např. barevný motiv nebo naposledy otevřenou obrazovku).

K takovému ukládání podle § 89 odst. 3 zákona č. 127/2005 Sb., o elektronických komunikacích, není potřeba souhlas, proto aplikace nezobrazuje lištu se souhlasem s cookies. Ukládání můžete omezit v nastavení prohlížeče; bez údajů o přihlášení ale aplikace nebude fungovat. Kdybychom v budoucnu chtěli použít analytické nebo marketingové nástroje, nejprve vás požádáme o souhlas a tuto informaci upravíme.

> **K ověření právníkem a provozovatelem platformy:** Před zveřejněním ověřit v ostrém nasazení skutečný seznam cookies a položek místního úložiště (přihlášení Supabase, případné bezpečnostní cookies Cloudflare, předvolby aplikace) a že web nenačítá žádné skripty třetích stran (písma, analytika, mapy, vložená videa). Platí to i pro webové stránky provozovny, na kterých je rezervace vložena nebo odkázána – ty tento dokument nepokrývá.

## 13. Děti

[Rezervace a účet za osoby mladší [18] let zakládá a spravuje zákonný zástupce; zpracováváme proto i jeho kontaktní údaje.] Souhlas s obchodními sděleními (služba informační společnosti) může dítě samo udělit od 15 let (§ 7 zákona č. 110/2019 Sb.); mladším obchodní sdělení posíláme jen se souhlasem zákonného zástupce [nebo vůbec].

## 14. Změny tohoto dokumentu

Tento dokument průběžně aktualizujeme. Aktuální verzi najdete na [WEB] a v aplikaci. O podstatných změnách vás budeme informovat e-mailem.

---

## Zdroje

- Nařízení (EU) 2016/679 (GDPR) – čl. 4, 6, 7, 9, 12–22, 28, 37, recitál 47 a 91: https://eur-lex.europa.eu/eli/reg/2016/679/oj
- Zákon č. 110/2019 Sb., o zpracování osobních údajů (§ 7 – věk 15 let): https://www.zakonyprolidi.cz/cs/2019-110
- Zákon č. 480/2004 Sb., o některých službách informační společnosti (§ 2 písm. f), § 7): https://www.zakonyprolidi.cz/cs/2004-480 · ÚOOÚ – časté otázky: https://uoou.gov.cz/cinnost/obchodni-sdeleni/casto-kladene-otazky-k-zakonu-c-4802004-sb · ÚOOÚ – kontrolní plán 2026 (hodnotící dotazníky jako obchodní sdělení): https://uoou.gov.cz/media/clanky/dokumenty/kontrolni-plan-2026.pdf
- Zákon o digitální ekonomice (sněmovní tisk 69): https://psp.cz/sqw/text/historie.sqw?o=10&T=69 · schválení Sněmovnou 4. 11. 2026: https://www.lupa.cz/aktuality/poslanci-schvalili-zakon-o-digitalni-ekonomice-navrh-na-snizeni-pokut-pro-online-platformy-neprosel/
- Zákon č. 127/2005 Sb., o elektronických komunikacích (§ 89 odst. 3 – cookies): https://www.zakonyprolidi.cz/cs/2005-127 · ÚOOÚ – praxe v oblasti cookies (2024): https://uoou.gov.cz/media/seminare-uoou/prezentace/2024-06-12-p04-praxe-uoou-v-oblasti-cookies.pdf
- Zákon č. 372/2011 Sb., o zdravotních službách (§ 51 mlčenlivost, §§ 53 an. dokumentace): https://www.zakonyprolidi.cz/cs/2011-372
- Vyhláška č. 444/2024 Sb., o zdravotnické dokumentaci (účinnost od 1. 1. 2025, nahradila vyhlášku č. 98/2012 Sb.): https://www.zakonyprolidi.cz/cs/2024-444 · https://www.epravo.cz/top/zakony/sbirka-zakonu/sb/2024/444 · VZP – doba uchování dokumentace: https://www.vzp.cz/o-nas/tiskove-centrum/otazky-tydne/doba-uchovani-zdravotnicke-dokumentace
- Zákon č. 563/1991 Sb., o účetnictví (§ 31): https://www.zakonyprolidi.cz/cs/1991-563 · Zákon č. 235/2004 Sb., o DPH (§ 35): https://www.zakonyprolidi.cz/cs/2004-235
- Občanský zákoník č. 89/2012 Sb. (§ 629 – promlčecí lhůta): https://www.zakonyprolidi.cz/cs/2012-89
- ÚOOÚ – kontakty: https://uoou.gov.cz
- SDEU C-184/20 OT (1. 8. 2022) a C-21/23 Lindenapotheke (4. 10. 2024, tisková zpráva): https://curia.europa.eu/jcms/upload/docs/application/pdf/2024-10/cp240159en.pdf
- Standardní smluvní doložky – prováděcí rozhodnutí (EU) 2021/914: https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj · EU–US Data Privacy Framework – prováděcí rozhodnutí (EU) 2023/1795: https://eur-lex.europa.eu/eli/dec_impl/2023/1795/oj · odvolání C-703/25 P: https://www.wilmerhale.com/en/insights/blogs/wilmerhale-privacy-and-cybersecurity-law/20251201-european-court-of-justice-to-review-challenge-to-eu-us-data-privacy-framework
- Supabase – DPA: https://supabase.com/legal/customer-resources/data-processing-addendum · rezidence dat a předávání: https://supabase.com/legal/privacy-resources/data-residency-and-transfers-faq · seznam dalších zpracovatelů (12. 10. 2026): https://supabase.com/legal/subprocessor-list/October-12-2026.pdf
- Cloudflare – DPA: https://www.cloudflare.com/cloudflare-customer-dpa/ · GDPR FAQ (Data Privacy Framework): https://www.cloudflare.com/trust-hub/gdpr/
- Brevo – obchodní podmínky včetně DPA: https://www.brevo.com/legal/termsofuse/ · umístění dat: https://help.brevo.com/hc/en-us/articles/360001005510-Data-storage-location
- Fio banka – informační memorandum (banka jako správce): https://www.fio.cz/docs/cz/fio_informacni_memorandum.pdf · API Bankovnictví: https://www.fio.cz/bankovni-sluzby/api-bankovnictvi

Podklady v repozitáři: `research_notes/Rezervační systém pro fyzioterapii/storno_omluvenky_pravo.md` (část 4 a 5), `pravo_overeni.md` (části 4, 5 a 7), `komunikace_integrace.md`; `app/docs/PRODUCTION.md` (architektura ostrého provozu); `supabase/migrations/20261113000000_init.sql` (oddělení provozoven, propojení klientských účtů); souhlasy a odesílání zpráv v `app/src/engine/commands.ts` a `app/src/engine/messages.ts`.
