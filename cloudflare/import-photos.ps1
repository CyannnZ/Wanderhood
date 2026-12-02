$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$lastStatus = Get-Content -LiteralPath 'export\upload-status.log' -Tail 1
if ($lastStatus -notmatch '^Uploaded 17663 photos; exported \d+ photo SQL batches\.$') {
    throw 'The R2 upload has not finished successfully; do not import partial photo metadata.'
}

$files = @(Get-ChildItem -LiteralPath 'export' -Filter 'photos-*.sql' | Sort-Object Name)
if ($files.Count -eq 0 -or @($files | Where-Object Length -eq 0).Count) {
    throw 'Photo SQL batches are missing or empty.'
}

foreach ($file in $files) {
    npx wrangler d1 execute DB --remote --yes --file $file.FullName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "D1 import failed at $($file.Name). Rerunning is safe." }
    Write-Output "Imported $($file.Name)"
}

$result = npx wrangler d1 execute DB --remote --command 'SELECT count(*) AS photos FROM photos' --json
if ($LASTEXITCODE -ne 0) { throw 'D1 verification query failed.' }
$count = [int](($result -join "`n" | ConvertFrom-Json)[0].results[0].photos)
if ($count -ne 17663) { throw "D1 has $count photos; expected 17663." }
Write-Output "Verified $count photos in D1."
