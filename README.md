# PDF

Malá desktopová aplikace pro macOS a Windows: otevře PDF, podepíše ho certifikátem ze systému a ukáže, kdo a kdy dokument podepsal. Dokumenty nikam neposílá, nepotřebuje účet ani server. K internetu se připojuje jen kvůli aktualizacím, výjimku na Windows popisují [Omezení](#omezení).

## Co umí

- Zobrazí PDF a všechny elektronické podpisy v něm, i z jiných programů.
- Otevře víc dokumentů najednou v kartách. Mezi kartami přepínáte myší nebo klávesami Ctrl+Tab, zobrazený dokument zavře Ctrl+W (⌘W). Dokument otevřený ze systému přibude jako další karta.
- Tažením změníte pořadí karet, přesunete kartu do jiného okna nebo ji vytažením z pruhu karet otevřete v novém. Když okno přijde o poslední kartu a není jediné, zavře se.
- U každého podpisu zvlášť ukáže, zda je neporušený, zda je vydavatel certifikátu důvěryhodný a odkud pochází čas, pokud je uvedený.
- Pozná, co se s dokumentem stalo po podpisu: jestli přibyly jen další podpisy, nebo se změnil obsah. Změněný obsah se zobrazí a podpis starší verze přitom zůstane neporušený, proto na něj aplikace výrazně upozorní.
- Zobrazí přesně tu verzi dokumentu, kterou daný člověk podepsal.
- Podepíše dokument viditelně i neviditelně ve formátu PAdES B-B. Dřívější podpisy zůstanou platné. Místo podpisu určíte kliknutím, tažením, nebo tlačítkem bez myši, můžete ho přesunout, změnit jeho velikost a přidat logo. Podepsat jde jen dokument, který se celý zobrazil.
- V textu dokumentu vyhledává (Ctrl+F, ⌘F), na velikosti písmen, diakritice ani rozdělení slova na konci řádku nezáleží. Text jde označit a zkopírovat.
- U dokumentu s víc stranami ukáže vlevo jejich náhledy (v úzkém okně se skryjí), nahoře číslo zobrazené strany a jejich počet.
- Kliknutím na název dokumentu v záhlaví soubor přejmenujete.
- Pod podpisy ukáže vlastnosti dokumentu: název, autora, data vytvoření a úpravy a další.
- Podepsaný dokument uloží do původního souboru, na přání jako kopii. Když do souboru nebo složky nejde zapisovat, třeba u přílohy z pošty, zeptá se kam.
- Na úvodní stránce nabídne poslední složky. Kliknutím na složku z ní vyberete dokument, špendlíkem ji připnete mezi oblíbené. Oblíbenou složku můžete také přidat sami.
- Má světlý a tmavý vzhled. Řídí se systémem, nebo ho zvolíte v nabídce **Zobrazení > Vzhled**.
- Předá dokument do WhatsAppu nebo do nové zprávy v Outlooku. Příjemce vybíráte a zprávu odesíláte vy.
- Podepíše dokument i z příkazové řádky, takže o podpis můžete požádat třeba Claude Code. Každý takový podpis potvrzujete v okně na obrazovce.
- Zkopíruje soubor do schránky, z nabídky **Sdílet** nebo klávesami Ctrl+Shift+C (⇧⌘C). Když není označený žádný text, stačí Ctrl+C (⌘C).
- Nastaví se jako výchozí aplikace pro PDF, z nabídky **PDF** (macOS) nebo **Soubor** (Windows) a z úvodní stránky. Na macOS změnu potvrdíte v dotazu systému, na Windows ji dokončíte v Nastavení, které aplikace otevře.

## Certifikát

Aplikace používá certifikáty se soukromým klíčem ze systémového úložiště. Klíč ze systému nikdy nečte, o podpis jen požádá. Naposledy vybraný certifikát si pamatuje a příště ho sama předvybere, pokud ještě platí.

- **macOS:** soubor `.p12` nebo `.pfx` otevřete a naimportujte do Klíčenky. Při prvním podpisu se systém dvakrát zeptá na heslo ke Klíčence: jednou kvůli klíči, podruhé kvůli programu, který o podpis žádá. Když v obou oknech zvolíte **Vždy povolit**, příště už se ptát nebude a podepsat půjde bez hesla. Volba **Povolit** platí jen pro jeden podpis. S volbou **Vždy povolit** může přes pomocný program aplikace bez ptaní podepisovat i jiný program ve vašem počítači. Po aktualizaci aplikace se systém může zeptat znovu.
- **Windows:** soubor `.pfx` otevřete a naimportujte pro aktuálního uživatele do úložiště Osobní.

Tokeny a čipové karty by měly fungovat, pokud se jejich certifikát v systémovém úložišti objeví. Vyzkoušené to není.

Aplikace důvěřuje stejným vydavatelům jako systém a navíc autoritám PostSignum, jejichž certifikáty má přiložené v `assets/ca`. Hlášení „Vydavatel certifikátu není důvěryhodný“ znamená, že v systému chybí kořenový certifikát vydavatele. Samotný podpis tím neplatný není. Kořenové certifikáty stahujte jen přímo od vydavatele.

## Příkazová řádka a Claude

Součástí aplikace je příkaz `pdfii`, který vypíše certifikáty, ukáže podpisy v dokumentu a dokument podepíše. Najdete ho tady:

- **macOS:** `/Applications/PDF.app/Contents/Resources/bin/pdfii`
- **Windows:** `%LOCALAPPDATA%\Programs\pdfii\resources\bin\pdfii.cmd`, v Git Bash stejný soubor bez přípony `.cmd`

```sh
pdfii certs
pdfii info smlouva.pdf
pdfii sign smlouva.pdf --at "2,340,700"   # viditelný podpis na straně 2
```

Všechny volby popisuje `pdfii --help`. Podepsaný dokument se uloží jako kopie vedle původního, pokud neurčíte jinak.

Na Windows příkazovému řádku a PowerShellu nedávejte soubory, které mají v názvu znak `&` a žádnou mezeru: `pdfii.cmd` by zbytek názvu spustil jako příkaz. V Git Bash to nevadí.

Aby příkaz používal Claude Code, přidejte do souboru `~/.claude/CLAUDE.md` tento řádek. Na Windows uveďte celou cestu s běžnými lomítky a bez přípony, třeba `C:/Users/jmeno/AppData/Local/Programs/pdfii/resources/bin/pdfii`:

```
PDF podepisuj příkazem /Applications/PDF.app/Contents/Resources/bin/pdfii, nejdřív si přečti jeho --help.
```

Potom stačí napsat třeba „podepiš smlouva.pdf vpravo dole na poslední straně“. Před každým podpisem se na obrazovce objeví okno s názvem dokumentu a certifikátem a podepíše se, až když ho potvrdíte. Příkaz `pdfii` tenhle dotaz vypnout neumí.

Okno chrání před podpisem omylem, ne před programem, který ho chce obejít: ten může pomocný program aplikace zavolat přímo. Když podepisování svěřujete Claudovi, volte proto v Klíčence **Povolit**, ne **Vždy povolit**. Každý podpis pak potvrdíte i heslem.

Příkaz sám nic neodesílá. Claude ale vidí, co příkaz vypíše, a obsah dokumentů, které si přečte.

## Omezení

- Podpis neobsahuje časové razítko, čas je z hodin počítače. Po vypršení certifikátu se proto hůř prokazuje, kdy podpis vznikl.
- Nekontroluje se, zda byl certifikát odvolán.
- Podpisy se zastaralými algoritmy (SHA-1, krátký klíč RSA) a s certifikátem určeným k něčemu jinému se ověří, aplikace na to jen upozorní.
- Dokument s nezvyklou nebo poškozenou vnitřní strukturou může aplikace odmítnout podepsat a podpis v něm označit za neověřitelný. Nejde u něj totiž zaručit, že podepíšete to, co vidíte.
- Za změnu obsahu se po podpisu považuje i vyplnění formuláře nebo přidaná poznámka.
- Windows si při posuzování důvěry může od vydavatele stáhnout chybějící certifikát. Adresu určuje certifikát v dokumentu. Na macOS je stahování vypnuté.
- PDF chráněná heslem nejdou podepsat.

## Instalace

Potřebujete Mac s procesorem Apple a macOS 13.3 nebo novějším, případně 64bitové Windows (x64).

Instalátory nejsou podepsané vývojářským certifikátem, systém proto při prvním spuštění zobrazí varování.

- **macOS:** po prvním pokusu o spuštění zvolte Nastavení systému > Soukromí a zabezpečení > Přesto otevřít.
- **Windows:** v okně SmartScreen zvolte Další informace > Přesto spustit.

## Aktualizace

Aplikace při spuštění zjistí na GitHubu, jestli je k dispozici nová verze, stáhne ji na pozadí a oznámí, že je připravená. Průběh stahování ukazuje dole na úvodní stránce. Nainstaluje se po ukončení aplikace, tlačítkem **Restartovat** hned. Vypnout to jde v nabídce **Aktualizovat automaticky**, tím se zahodí i verze, která už na instalaci čeká.

Na Windows instalace po ukončení trvá i několik desítek sekund a její průběh ukazuje malé okno. Aplikaci otevřete, až zmizí. Z verze 0.6.0 a starších proběhne ještě potichu.

Na macOS musí být aplikace ve složce Aplikace. Když se aplikace nemůže vyměnit sama nebo se instalace nepovede, nabídne příště ruční stažení.

Verze 0.1.0 se jmenovala pdfii. Aktualizuje se stejným způsobem a nastavení zůstane zachované. Na macOS se soubor aplikace přejmenuje na PDF až při prvním ukončení nové verze.

## Vývoj

Potřebujete Node.js 22.18 nebo novější, na macOS i Xcode Command Line Tools.

```sh
npm install
npm start          # sestaví a spustí aplikaci
npm test
npm run typecheck
npm run dist       # instalátor do složky release/
```

Sestavuje se pro architekturu počítače, na kterém příkaz běží. Verze pro Mac s procesorem Intel, kterou si sestavíte sami, se neaktualizuje.

`npm start` používá stejnou složku s nastavením jako nainstalovaná aplikace.

### Vydání nové verze

```sh
npm version minor   # zvýší verzi, vytvoří commit a tag
git push --follow-tags
```

GitHub Actions z tagu sestaví instalátory a počká, až vydání na GitHubu schválíte (Review deployments). Potom je vydá v Releases. Samotný push do `main` nic nevydává, jen vše sestaví a otestuje. Když vydání skončí chybou, stačí na GitHubu znovu spustit neúspěšnou úlohu, tag zůstává.

Seznam souborů k aktualizaci podepisuje klíč Ed25519 uložený v tajné proměnné `PDFII_UPDATE_KEY` prostředí `release`; veřejná část je v `src/main/update.ts`. Vznikl příkazem `openssl genpkey -algorithm ed25519`. Bez něj už nainstalované aplikace žádnou další aktualizaci nepřijmou, proto ho zálohujte. Vyměnit ho za jiný zatím nejde.

Klíč patří do prostředí (environment) `release`, ne mezi tajné proměnné celého repozitáře. Prostředí ho vydá jen tagu `v*` a až po schválení vlastníkem, takže k vydání aktualizace nestačí právo zapisovat do repozitáře.

## Licence

MIT. Písmo Noto Sans je pod licencí SIL OFL 1.1 (`assets/OFL.txt`). Na logo M-line (`assets/mline-logo.png`) se licence MIT nevztahuje. Licence použitých knihoven jsou v aplikaci v souboru `LICENSES.txt`.
