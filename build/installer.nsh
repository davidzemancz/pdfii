; Bez tohoto zápisu Windows aplikaci v Nastavení > Výchozí aplikace samostatně neukážou.
; Název PDF používá i odkaz v src/main/default-app.ts, typ souboru PDF zakládá fileAssociations v package.json.
!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\pdfii\Capabilities" "ApplicationName" "PDF"
  WriteRegStr SHELL_CONTEXT "Software\pdfii\Capabilities" "ApplicationDescription" "${APP_DESCRIPTION}"
  WriteRegStr SHELL_CONTEXT "Software\pdfii\Capabilities" "ApplicationIcon" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\pdfii\Capabilities\FileAssociations" ".pdf" "PDF"
  WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "PDF" "Software\pdfii\Capabilities"
  !insertmacro UPDATEFILEASSOC
!macroend

!macro customUnInstall
  ; Odinstalace smaže typ souboru PDF, ale přípona .pdf by na něj dál odkazovala. Aktualizace si odkaz hned zase zapíše.
  Push $0
  ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.pdf" ""
  ${if} $0 == "PDF"
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf" ""
  ${endIf}
  Pop $0
  DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "PDF"
  DeleteRegKey SHELL_CONTEXT "Software\pdfii"
!macroend
