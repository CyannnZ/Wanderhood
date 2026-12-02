$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$python = Join-Path $project '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Create the project virtual environment and install cloudflare/requirements-migrate.txt first.'
}

function Read-R2Credential([string]$label, [int]$expectedLength) {
    while ($true) {
        try {
            Read-Host "Click the Cloudflare $label box to copy, then press Enter here (do not paste)" | Out-Null
            $value = ([string](Get-Clipboard -Raw)).Trim()
        } catch {
            Write-Warning "Could not read the clipboard. Copy $label and try again."
            continue
        }
        if ($value.Length -eq $expectedLength) { return $value }
        Write-Warning "$label clipboard has $($value.Length) characters; expected $expectedLength. Click the Cloudflare field to copy it again."
    }
}

Write-Host 'Copy each S3 credential from Cloudflare. In this terminal press Enter only; do not paste the key.'
try {
    $env:CLOUDFLARE_ACCOUNT_ID = 'd9a4b1d7f5669eaccb1a35b27608c4e7'
    $env:R2_ACCESS_KEY_ID = Read-R2Credential 'Access Key ID' 32
    $env:R2_SECRET_ACCESS_KEY = Read-R2Credential 'Secret Access Key' 64
    Set-Clipboard -Value ' '
    & $python (Join-Path $PSScriptRoot 'migrate.py') --only photos
    if ($LASTEXITCODE -ne 0) { throw "Photo migration failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item Env:CLOUDFLARE_ACCOUNT_ID -ErrorAction SilentlyContinue
    Remove-Item Env:R2_ACCESS_KEY_ID -ErrorAction SilentlyContinue
    Remove-Item Env:R2_SECRET_ACCESS_KEY -ErrorAction SilentlyContinue
}
