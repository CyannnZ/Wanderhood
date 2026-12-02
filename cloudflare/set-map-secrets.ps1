$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$envFile = Join-Path $project '.env'
if (-not (Test-Path -LiteralPath $envFile)) { throw 'Local .env is missing.' }

foreach ($name in @('GMAPS_PROXY_KEY', 'GOOGLE_ROUTES_API_KEY')) {
    $entry = Get-Content -LiteralPath $envFile | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
    if ($null -eq $entry) { throw "$name is missing from local .env." }
    $value = $entry.Substring($name.Length + 1).Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($value)) { throw "$name is empty in local .env." }
    try {
        $value | npx wrangler secret put $name
        if ($LASTEXITCODE -ne 0) { throw "Failed to set $name" }
    } finally {
        $value = $null
    }
}
