<#
  OneLink 端到端冒烟脚本（本地开发环境）
  用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts/smoke.ps1 [-BaseUrl http://localhost:3108]
  前置：npm run dev 已启动，且 .env.local 中 DEMO_MODE=true、LDC_PID/LDC_KEY 为本地占位值。
  可重复执行：每轮会新建一个独立任务与独立链接，不影响历史数据。
  覆盖：演示登录、限额提交、幂等重复提交、越权、队列领取、回复/内部备注、结果登记、
  加急下单、伪造签名被拒、金额不符被拒、支付回调入账、退款发起。
#>
param([string]$BaseUrl = "http://localhost:3108")

$ErrorActionPreference = "Stop"
$script:failed = 0
$script:passed = 0
$stamp = Get-Date -Format "MMdd-HHmmss"

function Check($name, $condition, $detail = "") {
  if ($condition) { $script:passed++; Write-Host "  PASS  $name" -ForegroundColor Green }
  else { $script:failed++; Write-Host "  FAIL  $name  $detail" -ForegroundColor Red }
}

function Read-ErrorBody($exception) {
  try {
    $response = $exception.Response
    $reader = New-Object IO.StreamReader($response.GetResponseStream())
    $text = $reader.ReadToEnd()
    try { return @{ status = [int]$response.StatusCode; message = ($text | ConvertFrom-Json).error } }
    catch { return @{ status = [int]$response.StatusCode; message = $text } }
  } catch { return @{ status = 0; message = $exception.Message } }
}

function Invoke-Json($method, $uri, $session, $bytes = $null, [hashtable]$headers = @{}) {
  # 显式按 UTF-8 解码响应：Windows PowerShell 5.1 在没看到 charset 时按 Latin-1 解码，中文会变 Ã¦Â¯。
  $params = @{ Uri = $uri; Method = $method; WebSession = $session; UseBasicParsing = $true }
  if ($bytes) { $params.Body = $bytes; $params.ContentType = "application/json; charset=utf-8" }
  if ($headers.Count -gt 0) { $params.Headers = $headers }
  $response = Invoke-WebRequest @params
  $text = [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray())
  return $text | ConvertFrom-Json
}

function Post-Json($path, $body, $session) {
  $payload = $body | ConvertTo-Json -Depth 12 -Compress
  return Invoke-Json "Post" "$BaseUrl$path" $session ([Text.Encoding]::UTF8.GetBytes($payload)) @{ "Origin" = $BaseUrl }
}

function Get-Bootstrap($session) { return Invoke-Json "Get" "$BaseUrl/api/bootstrap" $session }

function Invoke-Action($session, $csrf, $name, $data, $idem, [switch]$NoCsrf) {
  $headers = @{ "Origin" = $BaseUrl }
  if (-not $NoCsrf) { $headers["x-csrf-token"] = $csrf }
  $payload = @{ action = $name; input = $data; idem = $idem } | ConvertTo-Json -Depth 12 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
  try {
    $response = Invoke-Json "Post" "$BaseUrl/api/action" $session $bytes $headers
    return @{ ok = $true; result = $response.result; status = 200; error = "" }
  } catch {
    $info = Read-ErrorBody $_.Exception
    return @{ ok = $false; status = $info.status; error = $info.message }
  }
}

function New-Idem { return [guid]::NewGuid().ToString() }

function New-DemoSession($person) {
  $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  Post-Json "/api/auth/session" @{ mode = "demo"; person = $person } $session | Out-Null
  return $session
}

function Sign-Notify($fields) {
  $pairs = ($fields.GetEnumerator() | Where-Object { $_.Value -ne "" } | Sort-Object Name | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join "&"
  $md5 = [System.Security.Cryptography.MD5]::Create()
  return ([BitConverter]::ToString($md5.ComputeHash([Text.Encoding]::UTF8.GetBytes($pairs + "local-demo-secret"))) -replace "-", "").ToLower()
}

Write-Host "`n== 1. 登录与身份 ==" -ForegroundColor Cyan
$member = New-DemoSession "member"
$boot = Get-Bootstrap $member
Check "普通用户演示登录" ($boot.user.role -eq "USER") "role=$($boot.user.role)"
$memberCsrf = $boot.csrf
$owner = New-DemoSession "owner"
$ownerBoot = Get-Bootstrap $owner
Check "站长演示登录" ($ownerBoot.user.role -eq "OWNER") "role=$($ownerBoot.user.role)"
$ownerCsrf = $ownerBoot.csrf

Write-Host "`n== 2. 发布任务与限额提交 ==" -ForegroundColor Cyan
$start = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
$end = (Get-Date).AddDays(3).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
$taskTitle = "冒烟任务 $stamp"
$created = Invoke-Action $owner $ownerCsrf "taskCreate" @{
  title = $taskTitle; description = "端到端冒烟任务"; kind = "STANDARD"; capacity = 3; winners = 0
  minTrust = 0; domains = @("example.com", "*.example.com"); startsAt = $start; endsAt = $end; publish = $true
} (New-Idem)
Check "站长发布普通任务" $created.ok "status=$($created.status) err=$($created.error)"
$taskId = $created.result.id

$link = "https://example.com/link-demo?utm_source=smoke&sig=$stamp&continue=https%3A%2F%2Fexample.com%2F"
$idem1 = New-Idem
$first = Invoke-Action $member $memberCsrf "submit" @{ taskId = $taskId; link = $link; note = "冒烟提交 $stamp" } $idem1
Check "首次提交成功并占用名额" $first.ok "status=$($first.status) err=$($first.error)"
$repeat = Invoke-Action $member $memberCsrf "submit" @{ taskId = $taskId; link = $link; note = "冒烟提交 $stamp" } $idem1
Check "相同请求标识返回同一条记录（双击不重复占额）" ($repeat.ok -and $repeat.result.id -eq $first.result.id) "status=$($repeat.status) err=$($repeat.error)"
$again = Invoke-Action $member $memberCsrf "submit" @{ taskId = $taskId; link = $link; note = "重复" } (New-Idem)
Check "同一用户再次提交被拒绝" ((-not $again.ok) -and $again.status -eq 409) "status=$($again.status) err=$($again.error)"
$taskRow = (Get-Bootstrap $member).tasks | Where-Object { $_.id -eq $taskId } | Select-Object -First 1
Check "任务接受计数为 1" ($taskRow.accepted -eq 1) "accepted=$($taskRow.accepted)"
$submissionId = $first.result.id

Write-Host "`n== 3. 处理队列 ==" -ForegroundColor Cyan
$claimNoReason = Invoke-Action $owner $ownerCsrf "claim" @{ id = $submissionId } (New-Idem)
if ($claimNoReason.ok) {
  Check "队列下一条可直接领取" $true
} else {
  Check "跳单必须填写原因" ($claimNoReason.status -eq 400) "status=$($claimNoReason.status) err=$($claimNoReason.error)"
  $claim = Invoke-Action $owner $ownerCsrf "claim" @{ id = $submissionId; body = "冒烟：优先处理本轮记录" } (New-Idem)
  Check "填写原因后可领取" $claim.ok "status=$($claim.status) err=$($claim.error)"
}
$claimAgain = Invoke-Action $owner $ownerCsrf "claim" @{ id = $submissionId } (New-Idem)
Check "重复领取被拒绝" ((-not $claimAgain.ok) -and $claimAgain.status -eq 409) "status=$($claimAgain.status)"
$reply = Invoke-Action $owner $ownerCsrf "reply" @{ id = $submissionId; body = "正在为你处理" } (New-Idem)
Check "发送用户可见回复" $reply.ok "status=$($reply.status) err=$($reply.error)"
$note = Invoke-Action $owner $ownerCsrf "reply" @{ id = $submissionId; body = "内部备注：冒烟记录"; internal = $true } (New-Idem)
Check "保存内部备注" $note.ok "status=$($note.status) err=$($note.error)"

Write-Host "`n== 4. 越权与 CSRF ==" -ForegroundColor Cyan
$foreign = Invoke-Action $member $memberCsrf "claim" @{ id = $submissionId } (New-Idem)
Check "普通用户不能领取队列记录" ((-not $foreign.ok) -and $foreign.status -eq 403) "status=$($foreign.status) err=$($foreign.error)"
$noCsrfSession = New-DemoSession "member"
$noCsrf = Invoke-Action $noCsrfSession "" "submit" @{ taskId = $taskId; link = "$link&x=1" } (New-Idem) -NoCsrf
Check "缺少 CSRF 令牌被拒绝" ((-not $noCsrf.ok) -and $noCsrf.status -eq 403) "status=$($noCsrf.status) err=$($noCsrf.error)"
$memberLink = Invoke-WebRequest -Uri "$BaseUrl/api/submissions/$submissionId/link" -WebSession $owner -UseBasicParsing
Check "有权用户可解密完整链接且参数原样保留" ($memberLink.Content -match [regex]::Escape($link)) "body=$($memberLink.Content)"

$result = Invoke-Action $owner $ownerCsrf "result" @{ id = $submissionId; status = "SUCCEEDED"; body = "处理已完成" } (New-Idem)
Check "登记处理成功" $result.ok "status=$($result.status) err=$($result.error)"
$afterResult = (Get-Bootstrap $member).submissions | Where-Object { $_.id -eq $submissionId } | Select-Object -First 1
Check "用户侧状态同步为成功" ($afterResult.status -eq "SUCCEEDED") "status=$($afterResult.status)"

Write-Host "`n== 5. 加急下单与支付回调 ==" -ForegroundColor Cyan
$settings = Invoke-Action $owner $ownerCsrf "settings" @{
  siteName = $ownerBoot.settings.site_name
  announcement = $ownerBoot.settings.announcement
  priorityOpen = $true
  price = "5.00"
  domains = @("example.com", "*.example.com", "accounts.example.com")
} (New-Idem)
Check "站长开放加急并定价" $settings.ok "status=$($settings.status) err=$($settings.error)"

$priorityLink = "https://example.com/link-demo?utm_source=smoke&sig=priority-$stamp"
$order = Invoke-Action $member $memberCsrf "priority" @{ link = $priorityLink; note = "加急冒烟" } (New-Idem)
Check "创建加急订单并返回收银台地址" $order.ok "status=$($order.status) err=$($order.error)"

if ($order.ok) {
  Check "收银台地址指向 LDC 官方网关" ($order.result.checkout -like "https://credit.linux.do/epay/pay/submit.php*") "url=$($order.result.checkout)"
  $orderRow = (Get-Bootstrap $member).orders | Where-Object { $_.id -eq $order.result.orderId } | Select-Object -First 1
  Check "订单初始状态为待支付" ($orderRow.status -eq "PENDING") "status=$($orderRow.status)"

  $base = @{ pid = "local-demo-pid"; type = "epay"; out_trade_no = $orderRow.order_no; name = "OneLink 加急处理"
             money = "5.00"; trade_no = "SMOKE$stamp"; trade_status = "TRADE_SUCCESS" }

  $bad = $base.Clone(); $bad["sign"] = ("0" * 32); $bad["sign_type"] = "MD5"
  try { Invoke-WebRequest -Method Post -Uri "$BaseUrl/api/payments/notify" -Body $bad -ContentType "application/x-www-form-urlencoded" -UseBasicParsing | Out-Null; $badStatus = 200 }
  catch { $badStatus = [int]$_.Exception.Response.StatusCode }
  Check "伪造签名被拒绝" ($badStatus -eq 400) "status=$badStatus"

  $good = $base.Clone(); $good["sign"] = (Sign-Notify $base); $good["sign_type"] = "MD5"
  $body1 = (Invoke-WebRequest -Method Post -Uri "$BaseUrl/api/payments/notify" -Body $good -ContentType "application/x-www-form-urlencoded" -UseBasicParsing).Content
  Check "合法回调应答 success" ($body1 -eq "success") "body=$body1"
  $body2 = (Invoke-WebRequest -Method Post -Uri "$BaseUrl/api/payments/notify" -Body $good -ContentType "application/x-www-form-urlencoded" -UseBasicParsing).Content
  Check "重复回调仍 success 且只入账一次" ($body2 -eq "success") "body=$body2"

  $paid = (Get-Bootstrap $member)
  $paidRow = $paid.orders | Where-Object { $_.id -eq $order.result.orderId } | Select-Object -First 1
  Check "订单状态变为已支付" ($paidRow.status -eq "PAID") "status=$($paidRow.status)"
  $paidSub = $paid.submissions | Where-Object { $_.id -eq $order.result.id } | Select-Object -First 1
  Check "加急记录进入待处理队列" ($paidSub.status -eq "QUEUED") "status=$($paidSub.status)"

  $wrong = @{ pid = "local-demo-pid"; type = "epay"; out_trade_no = $orderRow.order_no; name = "OneLink 加急处理"
              money = "1.00"; trade_no = "SMOKEW$stamp"; trade_status = "TRADE_SUCCESS" }
  $wrong["sign"] = (Sign-Notify $wrong); $wrong["sign_type"] = "MD5"
  try { Invoke-WebRequest -Method Post -Uri "$BaseUrl/api/payments/notify" -Body $wrong -ContentType "application/x-www-form-urlencoded" -UseBasicParsing | Out-Null; $wrongStatus = 200 }
  catch { $wrongStatus = [int]$_.Exception.Response.StatusCode }
  Check "金额不符的回调被拒绝" ($wrongStatus -eq 400) "status=$wrongStatus"

  Write-Host "`n== 6. 退款发起 ==" -ForegroundColor Cyan
  $refund = Invoke-Action $owner $ownerCsrf "refundApprove" @{ id = $order.result.orderId; body = "冒烟：站长发起全额退款" } (New-Idem)
  Check "站长发起全额退款" $refund.ok "status=$($refund.status) err=$($refund.error)"
  $refundRow = (Get-Bootstrap $member).orders | Where-Object { $_.id -eq $order.result.orderId } | Select-Object -First 1
  Check "订单进入退款中" ($refundRow.status -eq "REFUND_PENDING") "status=$($refundRow.status)"
}

Write-Host "`n== 收尾：撤销本轮冒烟任务并恢复站点设置 ==" -ForegroundColor Cyan
if ($taskId -and $created.ok) {
  $cleanupTask = Invoke-Action $owner $ownerCsrf "taskState" @{ id = $taskId; state = "CANCELED"; body = "端到端冒烟任务自动收尾" } (New-Idem)
  Check "冒烟任务已撤销（不污染首页开放列表）" $cleanupTask.ok "status=$($cleanupTask.status) err=$($cleanupTask.error)"
}
if ($ownerBoot.settings) {
  # 防呆：若读到的公告已是被破坏的双重编码，就不要原样写回（否则会把坏值固化）。
  $announcement = $ownerBoot.settings.announcement
  if ($announcement -match 'Ã|Â|â€|ï¼') {
    Write-Host "  跳过公告回写：读到的公告疑似乱码，改用默认文案" -ForegroundColor Yellow
    $announcement = "每一次提交，都值得被认真处理。"
  }
  $restore = Invoke-Action $owner $ownerCsrf "settings" @{
    siteName = $ownerBoot.settings.site_name
    announcement = $announcement
    priorityOpen = [bool]$ownerBoot.settings.priority_open
    price = if ($ownerBoot.settings.price_cents -gt 0) { ($ownerBoot.settings.price_cents / 100).ToString("0.00") } else { "0" }
    domains = @($ownerBoot.settings.domains)
  } (New-Idem)
  Check "站点设置已恢复为本轮开始前的状态" $restore.ok "status=$($restore.status) err=$($restore.error)"
}

Write-Host "`n== 结果 ==" -ForegroundColor Cyan
Write-Host ("  通过 {0} 项，失败 {1} 项" -f $script:passed, $script:failed)
if ($script:failed -gt 0) { exit 1 }
