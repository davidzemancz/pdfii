# Předání souboru jiné aplikaci: copy = soubor do schránky, outlook = nová zpráva s přílohou.
# Soubor musí zůstat v UTF-8 s BOM, jinak Windows PowerShell 5.1 poškodí diakritiku.
param([Parameter(Mandatory)][string]$Command, [Parameter(Mandatory)][string]$Path)
$ErrorActionPreference = 'Stop'
switch ($Command) {
    'copy' { Set-Clipboard -LiteralPath $Path }
    'outlook' { Start-Process -FilePath 'outlook.exe' -ArgumentList "/c ipm.note /a `"$Path`"" }
    default { throw 'Použití: share.ps1 copy | outlook <soubor>' }
}
