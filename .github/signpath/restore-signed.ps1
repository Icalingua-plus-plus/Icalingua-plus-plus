$ErrorActionPreference = 'Stop'

Write-Host "Locating executables: $env:UNSIGNED_PATH"
$files = @(Get-ChildItem -Path $env:UNSIGNED_PATH -File -ErrorAction Stop)
if ($files.Count -ne 3) { throw "Expected three executables, found $($files.Count)" }
$baseDirectory = (Resolve-Path -LiteralPath $env:BASE_DIRECTORY).Path
$isTestSigning = $env:SIGNPATH_SIGNING_POLICY_SLUG -eq 'test-signing'
$testCertificate = $null
$trustStore = $null
$addedTestCertificate = $false

try {
    if ($isTestSigning) {
        $certificatePath = Join-Path $env:SIGNPATH_ACTION_PATH 'test-certificate.cer'
        if (-not (Test-Path -LiteralPath $certificatePath -PathType Leaf)) {
            throw "Missing configured SignPath test certificate: $certificatePath"
        }
        $testCertificate = [Security.Cryptography.X509Certificates.X509Certificate2]::new($certificatePath)
        if ($testCertificate.HasPrivateKey -or $testCertificate.Subject -ne $testCertificate.Issuer) {
            throw 'Expected a public, self-signed SignPath test certificate'
        }
        $expectedHash = $testCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
        # CurrentUser\Root can display a native confirmation dialog and block unattended runners.
        # GitHub-hosted Windows runners run as administrators; LocalMachine\Root avoids that dialog.
        Write-Host 'Opening temporary test certificate trust store: LocalMachine\Root'
        $trustStore = New-Object -TypeName System.Security.Cryptography.X509Certificates.X509Store -ArgumentList 'Root', 'LocalMachine'
        $trustStore.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        $existing = @($trustStore.Certificates | Where-Object {
            $_.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -eq $expectedHash
        })
        if ($existing.Count -eq 0) {
            Write-Host "Temporarily trusting SignPath test certificate (SHA-256: $expectedHash)"
            $trustStore.Add($testCertificate)
            $addedTestCertificate = $true
            Write-Host 'Test certificate trusted'
        }
    }

    $replacements = @()
    foreach ($file in $files) {
        $relativePath = [IO.Path]::GetRelativePath($baseDirectory, $file.FullName)
        if ([IO.Path]::IsPathRooted($relativePath) -or $relativePath -match '^\.\.([\\/]|$)') {
            throw "Executable is outside the artifact root: $($file.FullName)"
        }
        $signedPath = Join-Path $env:SIGNED_DIRECTORY $relativePath
        if (-not (Test-Path -LiteralPath $signedPath -PathType Leaf)) {
            throw "SignPath did not return $relativePath"
        }
        Write-Host "Verifying signature: $relativePath"
        $signature = Get-AuthenticodeSignature -LiteralPath $signedPath
        if ($isTestSigning) {
            if ($null -eq $signature.SignerCertificate -or
                $signature.SignerCertificate.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -ne $expectedHash) {
                throw "Unexpected test signing certificate for $relativePath"
            }
        }
        if ($signature.Status -ne 'Valid') {
            throw "Invalid signature for ${relativePath}: $($signature.Status) - $($signature.StatusMessage)"
        }
        $replacements += @{ Source = $signedPath; Destination = $file.FullName }
    }
    foreach ($replacement in $replacements) {
        Write-Host "Restoring signed executable: $($replacement.Destination)"
        Copy-Item -LiteralPath $replacement.Source -Destination $replacement.Destination -Force -ErrorAction Stop
    }
} finally {
    if ($null -ne $trustStore) {
        try {
            if ($addedTestCertificate) {
                Write-Host 'Removing temporary test certificate trust'
                $trustStore.Remove($testCertificate)
            }
        } finally {
            $trustStore.Dispose()
        }
    }
    if ($null -ne $testCertificate) { $testCertificate.Dispose() }
}
