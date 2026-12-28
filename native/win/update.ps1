# Po ukončení aplikace nainstaluje staženou aktualizaci, s -Restart pak aplikaci znovu spustí.
# Když se instalace nepovede, nechá vedle instalátoru soubor .failed; aplikace pak nabídne ruční stažení.
# Soubor musí zůstat v UTF-8 s BOM, jinak Windows PowerShell 5.1 poškodí diakritiku.
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][int]$AppPid, [Parameter(Mandatory)][string]$App, [switch]$Restart, [switch]$Wait)
$ErrorActionPreference = 'Stop'
if (-not $Wait) {
    # Čeká až druhý, skrytý PowerShell: ten první by skončil spolu s aplikací a odpojený od ní by se bez konzole nespustil.
    $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" `"$Installer`" $AppPid `"$App`" -Wait"
    if ($Restart) { $arguments += ' -Restart' }
    Start-Process -FilePath (Get-Process -Id $PID).Path -WindowStyle Hidden -ArgumentList $arguments
    exit
}
Wait-Process -Id $AppPid -Timeout 60 -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1 # doběhnou pomocné procesy
# Instalátor by ukončil i další otevřená okna; v tom případě instalace počká na příští ukončení.
# Stejně se může jmenovat i cizí program, proto rozhoduje celá cesta.
$running = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($App)) -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $App })
if ($running) {
    if ($Restart) { Start-Process -FilePath $App }
    exit
}
try {
    # Bez /S instalátor ukáže okno s průběhem. Uživatel tak ví, proč aplikace chvíli chybí, a Windows se během instalace nevypnou.
    $arguments = @('--updated')
    if ($Restart) { $arguments += '--force-run' }
    $process = Start-Process -FilePath $Installer -ArgumentList $arguments -PassThru
    [void]$process.Handle # jinak by ExitCode po skončení zůstal prázdný
    $process.WaitForExit() # na rozdíl od -Wait nečeká na aplikaci, kterou instalátor spustí
    if ($process.ExitCode -ne 0) { throw "Instalátor skončil s kódem $($process.ExitCode)." }
} catch {
    Set-Content -LiteralPath "$Installer.failed" -Value "$_" -Encoding UTF8
    if ($Restart -and (Test-Path -LiteralPath $App)) { Start-Process -FilePath $App }
}
