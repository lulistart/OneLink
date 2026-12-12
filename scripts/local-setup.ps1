<#
  OneLink 本地一键环境（Windows PowerShell）
  作用：准备数据库角色与库、生成 .env.local、安装依赖、执行迁移与演示数据。
  只创建缺失的对象，不覆盖已有的 .env.local。
#>
param(
  [string]$PgBin = "E:/Develop/PostgreSQL/17/bin",
  [string]$PgHost = "127.0.0.1",
  [string]$AdminUser = "postgres",
  [string]$AdminPassword = "123456",
  [string]$Database = "onelink",
  [string]$DbUser = "onelink",
  [string]$DbPassword = "onelink_local_dev",
  [switch]$SkipSeed
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Write-Step($message) { Write-Host "==> $message" -ForegroundColor Cyan }

Write-Step "检查 Node.js"
node --version | Out-Null
if ($LASTEXITCODE -ne 0) { throw "未找到 Node.js，请先安装 Node 22+" }

Write-Step "检查 PostgreSQL 客户端"
$psql = Join-Path $PgBin "psql.exe"
if (-not (Test-Path $psql)) { throw "找不到 psql：$psql，请用 -PgBin 指定 PostgreSQL bin 目录" }

$env:PGPASSWORD = $AdminPassword
$roleExists = & $psql -h $PgHost -U $AdminUser -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DbUser'"
if ($roleExists -ne "1") {
  & $psql -h $PgHost -U $AdminUser -c "CREATE ROLE $DbUser LOGIN PASSWORD '$DbPassword';" | Out-Null
  Write-Host "已创建角色 $DbUser"
}
$dbExists = & $psql -h $PgHost -U $AdminUser -tAc "SELECT 1 FROM pg_database WHERE datname='$Database'"
if ($dbExists -ne "1") {
  & $psql -h $PgHost -U $AdminUser -c "CREATE DATABASE $Database OWNER $DbUser;" | Out-Null
  Write-Host "已创建数据库 $Database"
}
$env:PGPASSWORD = $null

if (-not (Test-Path ".env.local")) {
  Write-Step "生成 .env.local 与三把本地密钥"
  $keys = node -e "const c=require('crypto');console.log([...Array(3)].map(()=>c.randomBytes(32).toString('hex')).join('\n'))"
  $lines = @(
    "NODE_ENV=development",
    "APP_URL=http://localhost:3108",
    "DATABASE_URL=postgresql://${DbUser}:${DbPassword}@${PgHost}:5432/${Database}",
    "LINK_ENCRYPTION_KEY=$($keys[0])",
    "LINK_FINGERPRINT_KEY=$($keys[1])",
    "BACKUP_ENCRYPTION_KEY=$($keys[2])",
    "DEMO_MODE=true",
    "ADMIN_LINUXDO_IDS=",
    "LINUXDO_CLIENT_ID=",
    "LINUXDO_CLIENT_SECRET=",
    "LDC_PID=",
    "LDC_KEY=",
    "LDC_CONFIG_VERSION=v1",
    "LDC_PREVIOUS_CONFIGS={}",
    "LDC_DISTRIBUTE_CLIENT_ID=",
    "LDC_DISTRIBUTE_CLIENT_SECRET=",
    "LDC_ADMIN_USER_ID=",
    "LDC_ADMIN_USERNAME=",
    "PORT=3108",
    "PG_BIN=$($PgBin -replace '\\','/')"
  )
  Set-Content -Path ".env.local" -Value $lines -Encoding utf8
} else {
  Write-Host ".env.local 已存在，保持不动"
}

if (-not (Test-Path "node_modules")) {
  Write-Step "安装依赖（npm install）"
  npm install --no-audit --no-fund
}

Write-Step "执行数据库迁移"
npm run db:migrate

if (-not $SkipSeed) {
  Write-Step "写入演示数据"
  npm run db:seed
}

Write-Host ""
Write-Host "完成。启动顺序：" -ForegroundColor Green
Write-Host "  终端 1: npm run dev        # 前台与管理后台 http://localhost:3108"
Write-Host "  终端 2: npm run worker     # 后台作业（查单、退款、到期关闭、保留清理）"
Write-Host "登录：/login 使用「本机演示：站长身份登录」（DEMO_MODE=true 时可用）"
Write-Host "LDC 加急保持关闭，直到 .env.local 配齐 LDC_PID/LDC_KEY、LDC_DISTRIBUTE_CLIENT_ID/LDC_DISTRIBUTE_CLIENT_SECRET 和 LDC_ADMIN_USER_ID/LDC_ADMIN_USERNAME。"
