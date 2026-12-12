<#
  等待真实 Linux DO 登录落库（用于验证 Connect 授权链路）。
  用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts/wait-login.ps1 [-TimeoutSeconds 120]
  成功时输出该账号的 linuxdo_id、昵称、信任等级与角色，方便填入 ADMIN_LINUXDO_IDS。
#>
param(
  [int]$TimeoutSeconds = 120,
  [string]$PgBin = "E:/Develop/PostgreSQL/17/bin",
  [string]$DbUser = "onelink",
  [string]$DbPassword = "onelink_local_dev",
  [string]$Database = "onelink"
)

$env:PGPASSWORD = $DbPassword
$psql = Join-Path $PgBin "psql.exe"
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
Write-Host "等待真实账号登录（最长 $TimeoutSeconds 秒）…" -ForegroundColor Cyan

while ((Get-Date) -lt $deadline) {
  $row = & $psql -h 127.0.0.1 -U $DbUser -d $Database -tAc `
    "SELECT linuxdo_id||' | '||username||' | '||name||' | TL'||trust_level||' | '||role FROM users WHERE linuxdo_id ~ '^[0-9]+$' ORDER BY created_at DESC LIMIT 1;"
  if ($row) {
    Write-Host "登录成功：$row" -ForegroundColor Green
    $id = ($row -split '\|')[0].Trim()
    Write-Host "把这一行写进 .env.local：ADMIN_LINUXDO_IDS=$id" -ForegroundColor Yellow
    exit 0
  }
  Start-Sleep -Seconds 4
}

Write-Host "超时：还没有真实账号登录。请确认浏览器已打开 /login 并完成授权。" -ForegroundColor Red
exit 1
