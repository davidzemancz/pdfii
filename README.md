# PDF

Malá desktopová aplikace pro macOS a Windows: otevře PDF, podepíše ho certifikátem ze systému a ukáže, kdo a kdy dokument podepsal. Dokumenty nikam neposílá, nepotřebuje účet ani server. K internetu se připojuje jen kvůli aktualizacím.

## Co umí

- Zobrazí PDF a všechny elektronické podpisy v něm, i z jiných programů.
- Otevře víc dokumentů najednou v kartách. Mezi kartami přepínáte myší nebo klávesami Ctrl+Tab, zobrazený dokument zavře Ctrl+W (⌘W). Dokument otevřený ze systému přibude jako další karta.
- Tažením změníte pořadí karet, přesunete kartu do jiného okna nebo ji vytažením z pruhu karet otevřete v novém. Když okno přijde o poslední kartu a není jediné, zavře se.
- U každého podpisu zvlášť ukáže, zda je neporušený, zda po něm do souboru něco přibylo, zda je vydavatel certifikátu důvěryhodný a odkud pochází čas.
- Zobrazí přesně tu verzi dokumentu, kterou daný člověk podepsal.
- Podepíše dokument viditelně i neviditelně ve formátu PAdES B-B. Dřívější podpisy zůstanou platné. Místo podpisu nakreslíte myší, můžete ho přesunout, změnit jeho velikost a přidat logo.
- V textu dokumentu vyhledává (Ctrl+F, ⌘F), na velikosti písmen ani diakritice nezáleží. Text jde označit a zkopírovat.
- Vlevo ukáže náhledy stran, nahoře číslo zobrazené strany a jejich počet.
- Kliknutím na název dokumentu v záhlaví soubor přejmenujete.
- Pod podpisy ukáže vlastnosti dokumentu: název, autora, data vytvoření a úpravy a další.
- Podepsaný dokument uloží do původního souboru, na přání jako kopii.
- Na úvodní stránce nabídne poslední složky. Kliknutím na složku z ní vyberete dokument, špendlíkem ji připnete mezi oblíbené. Oblíbenou složku můžete také přidat sami.
- Má světlý a tmavý vzhled. Řídí se systémem, nebo ho zvolíte v nabídce **Zobrazení > Vzhled**.
- Předá dokument do WhatsAppu nebo do nové zprávy v Outlooku. Příjemce vybíráte a zprávu odesíláte vy.
- Podepíše dokument i z příkazové řádky, takže o podpis můžete požádat třeba Claude Code. Každý takový podpis potvrzujete v okně na obrazovce.
- Zkopíruje soubor do schránky, z nabídky **Sdílet** nebo klávesami Ctrl+Shift+C (⇧⌘C). Když není označený žádný text, stačí Ctrl+C (⌘C).
- Nastaví se jako výchozí aplikace pro PDF, z nabídky **PDF** (macOS) nebo **Soubor** (Windows) a z úvodní stránky. Na macOS změnu potvrdíte v dotazu systému, na Windows ji dokončíte v Nastavení, které aplikace otevře.

## Certifikát

Aplikace používá certifikáty se soukromým klíčem ze systémového úložiště. Klíč ze systému nikdy nečte, o podpis jen požádá. Naposledy vybraný certifikát si pamatuje a příště ho sama předvybere, pokud ještě platí.

- **macOS:** soubor `.p12` nebo `.pfx` otevřete a naimportujte do Klíčenky. Při prvním podpisu se systém dvakrát zeptá na heslo ke Klíčence: jednou kvůli klíči, podruhé kvůli programu, který o podpis žádá. Když v obou oknech zvolíte **Vždy povolit**, příště už se ptát nebude a podepsat půjde bez hesla. Volba **Povolit** platí jen pro jeden podpis. Po aktualizaci aplikace se systém může zeptat znovu.
- **Windows:** soubor `.pfx` otevřete a naimportujte pro aktuálního uživatele do úložiště Osobní.

Tokeny a čipové karty by měly fungovat, pokud se jejich certifikát v systémovém úložišti objeví. Vyzkoušené to není.

Aplikace důvěřuje stejným vydavatelům jako systém a navíc autoritám PostSignum, jejichž certifikáty má přiložené v `assets/ca`. Hlášení „Vydavatel certifikátu není důvěryhodný“ znamená, že v systému chybí kořenový certifikát vydavatele. Samotný podpis tím neplatný není. Kořenové certifikáty stahujte jen přímo od vydavatele.

## Příkazová řádka a Claude

Součástí aplikace je příkaz `pdfii`, který vypíše certifikáty, ukáže podpisy v dokumentu a dokument podepíše. Najdete ho tady:

- **macOS:** `/Applications/PDF.app/Contents/Resources/bin/pdfii`
- **Windows:** `%LOCALAPPDATA%\Programs\pdfii\resources\bin\pdfii.cmd`

```sh
pdfii certs
pdfii info smlouva.pdf
pdfii sign smlouva.pdf --at "2,340,700"   # viditelný podpis na straně 2
```

Všechny volby popisuje `pdfii --help`. Podepsaný dokument se uloží jako kopie vedle původního, pokud neurčíte jinak.

Aby příkaz používal Claude Code, přidejte do souboru `~/.claude/CLAUDE.md` tento řádek (na Windows s cestou uvedenou výše):

```
PDF podepisuj příkazem /Applications/PDF.app/Contents/Resources/bin/pdfii, nejdřív si přečti jeho --help.
```

Potom stačí napsat třeba „podepiš smlouva.pdf vpravo dole na poslední straně“. Před každým podpisem se na obrazovce objeví okno s názvem dokumentu a certifikátem a podepíše se, až když ho potvrdíte. Vypnout to nejde, jinak by Claude s klíčem povoleným v Klíčence natrvalo mohl podepisovat bez vašeho vědomí.

Příkaz sám nic neodesílá. Claude ale vidí, co příkaz vypíše, a obsah dokumentů, které si přečte.

## Omezení

- Podpis neobsahuje časové razítko, čas je z hodin počítače. Po vypršení certifikátu se proto hůř prokazuje, kdy podpis vznikl.
- Nekontroluje se, zda byl certifikát odvolán.
- Windows si při posuzování důvěry může od vydavatele stáhnout chybějící certifikát. Adresu určuje certifikát v dokumentu. Na macOS je stahování vypnuté.
- PDF chráněná heslem nejdou podepsat.

## Instalace

Instalátory nejsou podepsané vývojářským certifikátem, systém proto při prvním spuštění zobrazí varování.

- **macOS:** po prvním pokusu o spuštění zvolte Nastavení systému > Soukromí a zabezpečení > Přesto otevřít.
- **Windows:** v okně SmartScreen zvolte Další informace > Přesto spustit.

## Aktualizace

Aplikace při spuštění zjistí na GitHubu, jestli je k dispozici nová verze, stáhne ji na pozadí a oznámí, že je připravená. Průběh stahování ukazuje dole na úvodní stránce. Nainstaluje se po ukončení aplikace, tlačítkem **Restartovat** hned. Vypnout to jde v nabídce **Aktualizovat automaticky**.

Na macOS musí být aplikace ve složce Aplikace. Když se nemůže vyměnit sama, nabídne ruční stažení.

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

Sestavuje se pro architekturu počítače, na kterém příkaz běží.

### Vydání nové verze

```sh
npm version minor   # zvýší verzi, vytvoří commit a tag
git push --follow-tags
```

GitHub Actions z tagu sestaví instalátory a vydá je v Releases. Samotný push do `main` nic nevydává.

Seznam souborů k aktualizaci podepisuje klíč Ed25519 uložený v tajné proměnné `PDFII_UPDATE_KEY`; veřejná část je v `src/main/update.ts`. Kdo má soukromý klíč a přístup k Releases, může uživatelům poslat vlastní program. Bez klíče už nainstalované aplikace žádnou další aktualizaci nepřijmou, proto ho zálohujte.

## Licence

MIT. Písmo Noto Sans je pod licencí SIL OFL 1.1 (`assets/OFL.txt`). Na logo M-line (`assets/mline-logo.png`) se licence MIT nevztahuje.
