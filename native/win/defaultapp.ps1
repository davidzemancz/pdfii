# Vypíše True, když dokumenty PDF otevírá zadaný program, jinak False.
# Soubor musí zůstat v UTF-8 s BOM, jinak Windows PowerShell 5.1 poškodí diakritiku.
param([Parameter(Mandatory)][string]$App)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Pdfii -Name Shell -MemberDefinition @'
[DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
public static extern int AssocQueryString(int flags, int what, string type, string verb, System.Text.StringBuilder result, ref uint size);
'@
$result = New-Object System.Text.StringBuilder 1024
$size = [uint32]$result.Capacity
$executable = 2 # ASSOCSTR_EXECUTABLE
$code = [Pdfii.Shell]::AssocQueryString(0, $executable, '.pdf', 'open', $result, [ref]$size)
($code -eq 0) -and ($result.ToString() -eq $App)
