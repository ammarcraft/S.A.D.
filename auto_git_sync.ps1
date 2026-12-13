Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host " S.A.D. Auto-Git Sync Active (Repo: ammarcraft/S.A.D.)" -ForegroundColor Green
Write-Host " Watching for changes... Press Ctrl+C to stop." -ForegroundColor Yellow
Write-Host "=====================================================" -ForegroundColor Cyan

while ($true) {
    $status = git status --porcelain
    if ($status) {
        $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
        Write-Host "[$ts] Changes detected -> Committing & pushing..." -ForegroundColor Cyan
        git add -A
        git commit -m "auto-sync: $ts" | Out-Null
        git push origin main
        Write-Host "[$ts] Synced to GitHub!" -ForegroundColor Green
    }
    Start-Sleep -Seconds 5
}
