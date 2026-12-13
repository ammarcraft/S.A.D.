$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Global\SAD_AutoGitSync_Mutex", [ref]$createdNew)
if (-not $createdNew) {
    Write-Host "S.A.D. Auto-Git Sync is already running in background." -ForegroundColor Yellow
    exit
}

Set-Location $PSScriptRoot
Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host " S.A.D. Auto-Git Sync Active (Repo: ammarcraft/S.A.D.)" -ForegroundColor Green
Write-Host " Background Protection ON | Press Ctrl+C to stop." -ForegroundColor Yellow
Write-Host "=====================================================" -ForegroundColor Cyan

while ($true) {
    $status = git status --porcelain
    if ($status) {
        $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
        Write-Host "[$ts] Changes detected -> Syncing to GitHub..." -ForegroundColor Cyan
        git add -A
        git commit -m "auto-sync: $ts" | Out-Null
        git push origin main 2>$null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "[$ts] Synced to GitHub!" -ForegroundColor Green
        }
    }
    Start-Sleep -Seconds 5
}
