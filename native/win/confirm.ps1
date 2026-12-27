# Dotaz před podpisem z příkazové řádky: vypíše yes, nebo no.
# Soubor musí zůstat v UTF-8 s BOM, jinak Windows PowerShell 5.1 poškodí diakritiku.
param([Parameter(Mandatory)][string]$Title, [Parameter(ValueFromRemainingArguments)][string[]]$Lines)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
# Skript běží se skrytým oknem a systém by stejně skryl i první okno, které otevře. Tím je tento
# prázdný vlastník, dotaz se už ukáže, a to nad ostatními okny.
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; FormBorderStyle = 'None'; StartPosition = 'CenterScreen'; Width = 1; Height = 1 }
$owner.Show()
$owner.Activate()
# Podpis nesmí potvrdit klávesa určená jinému oknu: výchozí je Storno a na rozdíl od Ano a Ne
# tato tlačítka nejde stisknout písmenem.
$answer = [System.Windows.Forms.MessageBox]::Show($owner, ($Lines -join "`n"), $Title, 'OKCancel', 'Warning', 'Button2')
$owner.Close()
if ($answer -eq 'OK') { 'yes' } else { 'no' }
