# Po ukončení aplikace potichu nainstaluje staženou aktualizaci.
# Soubor musí zůstat v UTF-8 s BOM, jinak Windows PowerShell 5.1 poškodí diakritiku.
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][int]$AppPid, [switch]$Wait)
$ErrorActionPreference = 'Stop'
if (-not $Wait) {
    # Čeká až druhý, skrytý PowerShell: ten první by skončil spolu s aplikací a odpojený od ní by se bez konzole nespustil.
    $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" `"$Installer`" $AppPid -Wait"
    Start-Process -FilePath (Get-Process -Id $PID).Path -WindowStyle Hidden -ArgumentList $arguments
    exit
}
Wait-Process -Id $AppPid -Timeout 60 -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1 # doběhnou pomocné procesy
# Instalátor by ukončil i další otevřená okna; v tom případě instalace počká na příští ukončení.
if (Get-Process -Name 'pdfii' -ErrorAction SilentlyContinue) { exit }
Start-Process -FilePath $Installer -ArgumentList '/S', '--updated'
