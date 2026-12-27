# pdfii

Malá desktopová aplikace pro macOS a Windows: otevře PDF, podepíše ho certifikátem ze systému a ukáže, kdo a kdy dokument podepsal. Dokumenty nikam neposílá, nepotřebuje účet ani server.

## Co umí

- Zobrazí PDF a všechny elektronické podpisy v něm, i z jiných programů.
- U každého podpisu zvlášť ukáže, zda sedí, zda po něm do souboru něco přibylo, zda systém důvěřuje vydavateli certifikátu a odkud pochází čas.
- Zobrazí přesně tu verzi dokumentu, kterou daný člověk podepsal.
- Podepíše dokument viditelně i neviditelně ve formátu PAdES B-B. Dřívější podpisy zůstanou platné a originál se nepřepisuje.

## Certifikát

Aplikace používá certifikáty se soukromým klíčem ze systémového úložiště. Klíč ze systému nikdy nečte, o podpis jen požádá.

- **macOS:** soubor `.p12` nebo `.pfx` otevřete a naimportujte do Klíčenky. Při podpisu se systém zeptá na heslo ke Klíčence.
- **Windows:** soubor `.pfx` otevřete a naimportujte pro aktuálního uživatele do úložiště Osobní.

Tokeny a čipové karty by měly fungovat, pokud se jejich certifikát v systémovém úložišti objeví. Vyzkoušené to není.

Hlášení „Systém vydavatele certifikátu nezná“ znamená, že v systému chybí kořenový certifikát vydavatele. Samotný podpis tím neplatný není. Kořenové certifikáty stahujte jen přímo od vydavatele.

## Omezení

- Podpis neobsahuje časové razítko, čas je z hodin počítače. Po vypršení certifikátu se proto hůř prokazuje, kdy podpis vznikl.
- Nekontroluje se, zda byl certifikát odvolán.
- Windows si při posuzování důvěry může od vydavatele stáhnout chybějící certifikát. Adresu určuje certifikát v dokumentu. Na macOS je stahování vypnuté.
- PDF chráněná heslem nejdou podepsat.

## Instalace

Instalátory nejsou podepsané vývojářským certifikátem, systém proto při prvním spuštění zobrazí varování.

- **macOS:** po prvním pokusu o spuštění zvolte Nastavení systému > Soukromí a zabezpečení > Přesto otevřít.
- **Windows:** v okně SmartScreen zvolte Další informace > Přesto spustit.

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

## Licence

MIT. Písmo Noto Sans je pod licencí SIL OFL 1.1 (`assets/OFL.txt`).
