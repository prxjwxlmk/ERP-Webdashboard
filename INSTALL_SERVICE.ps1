# Run as Administrator in E:\MotorStock to configure auto-start, firewall, and daily backup.
$ErrorActionPreference = "Stop"

$AppDir = "E:\MotorStock"
$NodeExe = (Get-Command node).Source

Write-Host "1. Opening Windows Firewall port 8080 (TCP)..." -ForegroundColor Cyan
if (-not (Get-NetFirewallRule -DisplayName "MotorStock ERP (Port 8080)" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "MotorStock ERP (Port 8080)" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow | Out-Null
}

Write-Host "2. Registering auto-start task 'MotorStockERP' on system startup..." -ForegroundColor Cyan
$Action = New-ScheduledTaskAction -Execute $NodeExe -Argument "server.js" -WorkingDirectory $AppDir
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 3650)

Register-ScheduledTask -TaskName "MotorStockERP" -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null

Write-Host "3. Registering daily backup task 'MotorStockDailyBackup' at 11:30 PM..." -ForegroundColor Cyan
$BackupAction = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$AppDir\BACKUP.bat`"" -WorkingDirectory $AppDir
$BackupTrigger = New-ScheduledTaskTrigger -Daily -At "23:30"
Register-ScheduledTask -TaskName "MotorStockDailyBackup" -Action $BackupAction -Trigger $BackupTrigger -Principal $Principal -Force | Out-Null

Write-Host "4. Starting MotorStockERP now..." -ForegroundColor Cyan
Start-ScheduledTask -TaskName "MotorStockERP"
Write-Host "Done! Dashboard is live on port 8080." -ForegroundColor Green
