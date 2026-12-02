$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$python = Join-Path $project '.venv\Scripts\python.exe'
$credentialFile = Join-Path $PSScriptRoot '.r2-credentials'

if (-not (Test-Path -LiteralPath $python)) { throw 'Project .venv Python is missing.' }
if (-not (Test-Path -LiteralPath $credentialFile)) { throw 'Cloudflare credential file is missing.' }

$values = @{}
foreach ($line in Get-Content -LiteralPath $credentialFile) {
    if ($line -match '^(ACCESS_KEY_ID|SECRET_ACCESS_KEY)=(.*)$') {
        $values[$Matches[1]] = $Matches[2].Trim()
    }
}
$access = [string]$values['ACCESS_KEY_ID']
$secret = [string]$values['SECRET_ACCESS_KEY']
if ($access.Length -ne 32) { throw "Access Key ID has $($access.Length) characters; expected 32. Fix the file and save it." }
if ($secret.Length -ne 64) { throw "Secret Access Key has $($secret.Length) characters; expected 64. Fix the file and save it." }

try {
    $env:CLOUDFLARE_ACCOUNT_ID = 'd9a4b1d7f5669eaccb1a35b27608c4e7'
    $env:R2_ACCESS_KEY_ID = $access
    $env:R2_SECRET_ACCESS_KEY = $secret
    Remove-Item -LiteralPath $credentialFile -Force
    Write-Output 'Credentials loaded; temporary file deleted. Checking R2 access.'
    & $python (Join-Path $PSScriptRoot 'migrate.py') --only photos
    if ($LASTEXITCODE -ne 0) { throw "Photo migration failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item Env:CLOUDFLARE_ACCOUNT_ID -ErrorAction SilentlyContinue
    Remove-Item Env:R2_ACCESS_KEY_ID -ErrorAction SilentlyContinue
    Remove-Item Env:R2_SECRET_ACCESS_KEY -ErrorAction SilentlyContinue
    $access = $null
    $secret = $null
    $values.Clear()
}
