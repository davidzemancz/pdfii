# Přístup k úložišti certifikátů Windows (Aktuální uživatel > Osobní). Soukromý klíč neopustí systém.
#   list             -> JSON [{ id, cert, chain }]
#   sign <sha1>      stdin: data v base64 -> podpis v base64
#   trust            stdin: JSON { roots, requests: [{ certs, time }] } -> JSON [true | false | null]
#                    `roots` platí jako důvěryhodné vedle kořenů systému
# Návratový kód: 0 hotovo, 2 zrušil uživatel, jiný je chyba s textem na chybovém výstupu.
# Soubor musí zůstat v UTF-8 s BOM, jinak Windows PowerShell 5.1 poškodí diakritiku.
param([Parameter(Mandatory)][string]$Command, [string]$Id)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$x509 = 'System.Security.Cryptography.X509Certificates'

function ConvertTo-Certificate([string]$Base64) {
    New-Object "$x509.X509Certificate2" (, [Convert]::FromBase64String($Base64))
}

function New-Chain {
    $chain = New-Object "$x509.X509Chain"
    # Odvolání se nekontroluje, stejně jako na macOS.
    $chain.ChainPolicy.RevocationMode = 'NoCheck'
    $chain
}

try {
    $store = New-Object "$x509.X509Store" 'My', 'CurrentUser'
    switch ($Command) {
        'list' {
            $store.Open('ReadOnly')
            $items = @(foreach ($c in $store.Certificates) {
                if (-not $c.HasPrivateKey) { continue }
                $chain = New-Chain
                [void]$chain.Build($c)
                $rest = @($chain.ChainElements | Select-Object -Skip 1 | ForEach-Object { [Convert]::ToBase64String($_.Certificate.RawData) })
                @{ id = $c.Thumbprint.ToLowerInvariant(); cert = [Convert]::ToBase64String($c.RawData); chain = $rest }
            })
            [Console]::Out.Write((ConvertTo-Json -InputObject $items -Depth 4 -Compress))
        }
        'sign' {
            $data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
            $store.Open('ReadOnly')
            $cert = $store.Certificates | Where-Object { $_.Thumbprint -eq $Id } | Select-Object -First 1
            if (-not $cert) { throw 'Certifikát v úložišti není.' }
            # Skript běží se skrytým oknem a systém by stejně skryl i první okno, které otevře, třeba dotaz na PIN.
            # Místo něj se otevře tohle prázdné, stejně jako v confirm.ps1. Když to nejde, podepisuje se dál bez něj.
            try {
                Add-Type -AssemblyName System.Windows.Forms
                $owner = New-Object System.Windows.Forms.Form -Property @{ ShowInTaskbar = $false; Opacity = 0; FormBorderStyle = 'None'; StartPosition = 'CenterScreen'; Width = 1; Height = 1 }
                $owner.Show()
                $owner.Activate()
            } catch { }
            $sha256 = [System.Security.Cryptography.HashAlgorithmName]::SHA256
            $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
            if ($rsa) {
                $sig = $rsa.SignData($data, $sha256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
            } else {
                $ec = [System.Security.Cryptography.X509Certificates.ECDsaCertificateExtensions]::GetECDsaPrivateKey($cert)
                if (-not $ec) { throw 'Nepodporovaný typ klíče.' }
                $sig = $ec.SignData($data, $sha256)
            }
            [Console]::Out.Write([Convert]::ToBase64String($sig))
        }
        'trust' {
            $query = [Console]::In.ReadToEnd() | ConvertFrom-Json
            $roots = @($query.roots | ForEach-Object { ConvertTo-Certificate $_ })
            $answers = @(foreach ($request in $query.requests) {
                try {
                    $certs = @($request.certs | ForEach-Object { ConvertTo-Certificate $_ })
                    $chain = New-Chain
                    $certs | Select-Object -Skip 1 | ForEach-Object { [void]$chain.ChainPolicy.ExtraStore.Add($_) }
                    $roots | ForEach-Object { [void]$chain.ChainPolicy.ExtraStore.Add($_) }
                    if ($request.time) { $chain.ChainPolicy.VerificationTime = ([DateTime]'1970-01-01').AddSeconds($request.time).ToLocalTime() }
                    if ($chain.Build($certs[0])) { $true } else {
                        # .NET Framework neumí přidat vlastní kořen. Přiložený kořen se uzná, jen když řetězu nic jiného nechybí.
                        $other = @($chain.ChainStatus | Where-Object { $_.Status -ne 'UntrustedRoot' })
                        $elements = $chain.ChainElements
                        $root = [Convert]::ToBase64String($elements[$elements.Count - 1].Certificate.RawData)
                        ($chain.ChainStatus.Count -gt 0) -and ($other.Count -eq 0) -and (@($query.roots) -contains $root)
                    }
                } catch { $null }
            })
            [Console]::Out.Write((ConvertTo-Json -InputObject $answers -Compress))
        }
        default { throw 'Použití: certstore.ps1 list | sign <sha1> | trust' }
    }
} catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    [Console]::Error.WriteLine($e.Message)
    # SCARD_W_CANCELLED_BY_USER, NTE_USER_CANCELLED, ERROR_CANCELLED
    if (@(-2146434962, -2146893770, -2147023673) -contains $e.HResult) { exit 2 }
    exit 1
}
