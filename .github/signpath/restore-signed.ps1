$ErrorActionPreference = 'Stop'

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
        $trustStore = New-Object -TypeName System.Security.Cryptography.X509Certificates.X509Store -ArgumentList 'Root', 'CurrentUser'
        $trustStore.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        $existing = @($trustStore.Certificates | Where-Object {
            $_.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256) -eq $expectedHash
        })
        if ($existing.Count -eq 0) {
            $trustStore.Add($testCertificate)
            $addedTestCertificate = $true
            Write-Host "Temporarily trusting SignPath test certificate (SHA-256: $expectedHash)"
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
        Copy-Item -LiteralPath $replacement.Source -Destination $replacement.Destination -Force -ErrorAction Stop
    }
} finally {
    if ($null -ne $trustStore) {
        try {
            if ($addedTestCertificate) {
                $trustStore.Remove($testCertificate)
            }
        } finally {
            $trustStore.Dispose()
        }
    }
    if ($null -ne $testCertificate) { $testCertificate.Dispose() }
}
