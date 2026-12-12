# 部署与运维

本文件描述单机部署（应用 + worker + PostgreSQL），以及配置、备份、恢复演练与回滚。

## 1. 服务器要求

- 2 vCPU / 4 GB 内存起，20 GB 磁盘（备份另算）。
- Docker 部署：Docker Engine 与 Docker Compose v2；宿主机无需安装 Node.js 或 PostgreSQL。
- 非 Docker 部署：Node.js 22 与 PostgreSQL 16 或 17。
- HTTPS 入口：复用已有 Nginx/Caddy 反向代理；`APP_URL` 必须是最终对外地址。
- 时区：数据库存 UTC，页面按 `Asia/Shanghai` 展示，服务器时区无需改动。

## 2. 反向代理（Nginx 示例）

```nginx
server {
  listen 443 ssl http2;
  server_name onelink.example.com;
  ssl_certificate     /etc/ssl/onelink/fullchain.pem;
  ssl_certificate_key /etc/ssl/onelink/privkey.pem;

  add_header Strict-Transport-Security "max-age=31536000" always;
  client_max_body_size 1m;

  location / {
    proxy_pass http://127.0.0.1:3108;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 60s;
  }
}
```

注意：站内写操作会将浏览器的 `Origin`（缺失时使用 `Referer`）与 `APP_URL` 的公网源地址核对。生产环境的 `APP_URL` 必须与浏览器使用的 HTTPS 域名一致；反向代理应保留外部 Host 并传递真实协议头，不要改写 `Origin`。生产访问请使用 `APP_URL` 对应域名或其 `www` 别名。

## 3. 环境变量

Docker Compose 使用 `.env.production.example` 作为模板。复制成 `.env.production` 后，填写站点地址、Linux DO Connect、LDC 和站长信息，并替换四个独立的 64 位十六进制值：`POSTGRES_PASSWORD`、`LINK_ENCRYPTION_KEY`、`LINK_FINGERPRINT_KEY`、`BACKUP_ENCRYPTION_KEY`。每项独立生成一次：

```bash
openssl rand -hex 32
```

Compose 会把 `DATABASE_URL` 设为连接内部 `db` 服务的地址，所以 Docker 配置文件里不需要重复填写数据库连接串。生产环境设置 `DEMO_MODE=false`，并将 `.env.production` 权限设为 `600`。

非 Docker 部署可以使用下面的配置示例；其中 `DATABASE_URL` 指向宿主机 PostgreSQL，`PG_BIN` 可省略，只要 `pg_dump` 已在 PATH 中。

### 非 Docker 部署示例

```dotenv
NODE_ENV=production
APP_URL=https://onelink.example.com
DATABASE_URL=postgresql://onelink:强口令@127.0.0.1:5432/onelink?sslmode=disable

LINK_ENCRYPTION_KEY=<32 字节 hex>
LINK_FINGERPRINT_KEY=<32 字节 hex>
BACKUP_ENCRYPTION_KEY=<32 字节 hex，与备份分开保存>

DEMO_MODE=false
ADMIN_LINUXDO_IDS=<站长 Linux DO 用户 ID>
LINUXDO_CLIENT_ID=<Connect 应用>
LINUXDO_CLIENT_SECRET=<Connect 密钥>

LDC_PID=<商户 PID>
LDC_KEY=<商户密钥>
LDC_CONFIG_VERSION=v1
LDC_PREVIOUS_CONFIGS={}
# 可选：分账接口需另一对凭据时成对填写；留空则复用 LDC_PID/LDC_KEY
LDC_DISTRIBUTE_CLIENT_ID=
LDC_DISTRIBUTE_CLIENT_SECRET=
LDC_ADMIN_USER_ID=<站长 Linux DO 用户 ID>
LDC_ADMIN_USERNAME=<站长 Linux DO 用户名>
BACKUP_DIR=/var/backups/onelink
```

生产检查：

1. `DEMO_MODE=false`，`NODE_ENV=production`（演示登录自动失效）。
2. 三把应用密钥均由 `crypto.randomBytes(32)` 生成，互相独立，不进入代码仓库；数据库密码也使用单独的强随机值。
3. 数据库账号只对 `onelink` 库有权限，不从公网暴露 5432。
4. `APP_URL` 应设置为规范公网地址，并与用户浏览器的 HTTPS 来源一致；同源校验按 `APP_URL` 校验浏览器来源，不依赖反向代理重建的协议。

### Linux DO Credit API 配置

接口行为以 [Linux DO Credit API 文档](https://credit.linux.do/docs/api) 为准。ePay 使用 `pid` / `key`，分账 Basic Auth 使用 `client_id:client_secret`；项目默认将同一对 LDC Client ID/Secret 映射到这两种字段。

| 功能 | 项目调用 | 凭据 | 结果处理 |
| --- | --- | --- | --- |
| 创建付款 | ePay 兼容收银台 `POST` 表单到 `/epay/pay/submit.php`，字段包含订单号、金额、`notify_url`、`return_url` 与 MD5 签名 | `LDC_PID`、`LDC_KEY` | 用户付款后由异步通知或服务端查单确认；浏览器返回页本身不作为付款凭证 |
| 查单 | `GET /epay/api.php?act=order` | ePay 商户凭据 | 只在订单号、商户号、金额和交易号均通过服务端核对后登记付款 |
| 原路退款 | `POST /epay/api.php` | ePay 商户凭据 | 发送 `pid`、`key`、`trade_no`、`money` 和本站 `out_trade_no`；只允许全额退款；结果不明确时进入人工核对，不自动再次提交 |
| 加急款分账 | `POST /lpay/distribute`，HTTP Basic Auth + JSON | 默认复用 `LDC_PID`、`LDC_KEY`；可用 `LDC_DISTRIBUTE_CLIENT_ID`、`LDC_DISTRIBUTE_CLIENT_SECRET` 成对覆盖 | 只接受与本次请求号匹配的明确成功回执；超时或回包不完整会进入人工核对，不自动重发 |

LDC 文档定义 `/lpay/distribute` 请求中的 `user_id` 为收款人 ID，但没有说明 ePay 流转服务的入账账本或分账的扣款来源。真实启用前应在 LDC 商户后台核实两段流水与管理员收款账号的对应关系。

LDC 对 `notify_url` 与 `return_url` 的要求是合法 URL、各自最多 100 个字符。启动真实收款前，填写最终公网 HTTPS 的 `APP_URL`，并确认以下两条实际生成的地址都符合长度限制：

```text
<APP_URL>/api/payments/notify
<APP_URL>/orders?payment=<orderNo>
```

本地 `http://localhost:3108` 仅用于演示登录和页面开发，无法接收 LDC 的公网异步通知；页面返回后可由服务端查单核对，worker 也会轮询超时未确认的订单。生产环境必须配置可从 LDC 访问的 HTTPS `APP_URL`。Connect 的 OAuth 凭据不用于 LDC。`.env.production` 应由服务管理器安全加载，权限设为 `600`，不要提交到仓库或写入日志。

当前代码已包含接口适配与本地状态机测试，尚未完成真实商户的收款、退款或分账联调。联调前保持 `settings.priority_open=false`；确认真实通知参数、查单状态、退款结果和分账回执后再开放加急入口。

## 4. 首次部署

```bash
# 仓库为公开仓库，直接通过 HTTPS 克隆
git clone https://github.com/lulistart/OneLink.git /srv/onelink
cd /srv/onelink
npm ci
npm run db:migrate          # 执行 db/*.sql
# 可选：写入演示数据（生产不要执行 db:seed）
npm run build
npm start                   # 或交给 systemd / docker compose
npm run worker              # 独立进程，必须常驻
```

### systemd 示例

```ini
# /etc/systemd/system/onelink-web.service
[Unit]
Description=OneLink web
After=network.target postgresql.service

[Service]
WorkingDirectory=/srv/onelink
EnvironmentFile=/srv/onelink/.env.production
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=3
User=onelink

[Install]
WantedBy=multi-user.target
```

worker 用同一份文件，`ExecStart=/usr/bin/npm run worker`，服务名 `onelink-worker`。

### Docker Compose

```bash
# 1. 创建生产配置，填写密钥和外部服务配置
cp .env.production.example .env.production
chmod 600 .env.production
nano .env.production

# 2. 构建镜像并启动数据库
docker compose --env-file .env.production build
docker compose --env-file .env.production up -d db

# 3. 等待数据库健康后执行迁移，再启动 Web 和 worker
docker compose --env-file .env.production run --rm app npm run db:migrate
docker compose --env-file .env.production up -d app worker

# 4. 检查服务与健康接口
docker compose --env-file .env.production ps
curl -fsS http://127.0.0.1:3108/api/health
docker compose --env-file .env.production logs --tail=100 app worker
```

Compose 将数据库数据保存到 `db-data` 卷，将加密备份保存到 `backups` 卷。PostgreSQL 不向宿主机或公网发布端口；应用只监听宿主机的 `127.0.0.1:3108`，由前置 Nginx/Caddy 提供 HTTPS。不要删除这两个卷作为升级步骤。

查看状态、日志与重启：

```bash
docker compose --env-file .env.production ps
docker compose --env-file .env.production logs -f app worker
docker compose --env-file .env.production restart app worker
```

### Docker 内备份与升级

运行时镜像包含 `pg_dump`，备份写入持久化的 `/app/backups` 卷。手动运行并确认日志出现 `backup written`：

```bash
docker compose --env-file .env.production exec -T worker npm run backup
```

可在 VPS 的 root crontab 中设置每日 03:00 备份：

```cron
0 3 * * * cd /srv/onelink && /usr/bin/docker compose --env-file .env.production exec -T worker npm run backup >> /var/log/onelink-backup.log 2>&1
```

需要将备份副本取出时，先用 `docker compose exec worker ls -l /app/backups` 查文件名，再执行：

```bash
docker compose --env-file .env.production cp worker:/app/backups/backup-<时间戳>.dump.enc ./backup-<时间戳>.dump.enc
```

发布更新时，在部署目录执行：

```bash
git pull --ff-only
docker compose --env-file .env.production build
docker compose --env-file .env.production run --rm app npm run db:migrate
docker compose --env-file .env.production up -d app worker
docker compose --env-file .env.production ps
```

升级不会删除数据库卷或备份卷。部署前保留一份加密备份，并将 `BACKUP_ENCRYPTION_KEY` 与备份分开保存。

## 5. 备份与恢复演练

非 Docker 部署从项目目录执行 `npm run backup`；Docker 部署使用 [Docker 内备份命令](#docker-内备份与升级)，备份保存在命名卷中。

```bash
npm run backup      # backups/backup-<UTC 时间>.dump.enc，默认保留 14 天
```

备份内容：整库逻辑备份；加密算法 AES-256-GCM（`BACKUP_ENCRYPTION_KEY`）。
**密钥与备份必须分开保存**：只有数据库没有密钥等于不可恢复。

恢复流程（上线前至少演练一次）：

```bash
# 1) 解密（示例脚本）
node -e "
const fs=require('fs'),c=require('crypto');
const key=Buffer.from(process.env.BACKUP_ENCRYPTION_KEY,'hex');
const buf=fs.readFileSync(process.argv[1]);
const iv=buf.subarray(0,12),tag=buf.subarray(12,28),body=buf.subarray(28);
const d=c.createDecipheriv('aes-256-gcm',key,iv); d.setAuthTag(tag);
fs.writeFileSync('restore.dump',Buffer.concat([d.update(body),d.final()]));
" backups/backup-XXXX.dump.enc

# 2) 恢复
pg_restore --clean --if-exists -d "$DATABASE_URL" restore.dump

# 3) 恢复后重新执行删除清单：清理已到保留期的链接正文、处理未完成的删除申请
psql "$DATABASE_URL" -c "UPDATE submissions SET link_cipher=NULL
  WHERE completed_at IS NOT NULL AND completed_at < now()-interval '30 days';"
```

恢复后核对：`/api/health` 正常、管理员能登录、队列与订单状态一致、worker 日志无持续报错。

Docker 环境可在 worker 容器内解密和恢复。先停止 app 与 worker，并将 `<备份文件>` 替换为 `/app/backups` 下的实际文件名；恢复会覆盖数据库中的对应对象：

```bash
docker compose --env-file .env.production stop app worker
docker compose --env-file .env.production run --rm -T worker node -e '
const fs=require("node:fs"), c=require("node:crypto");
const [src,dst]=process.argv.slice(1);
const key=Buffer.from(process.env.BACKUP_ENCRYPTION_KEY,"hex");
const buf=fs.readFileSync(src), iv=buf.subarray(0,12), tag=buf.subarray(12,28), body=buf.subarray(28);
const d=c.createDecipheriv("aes-256-gcm",key,iv); d.setAuthTag(tag);
fs.writeFileSync(dst,Buffer.concat([d.update(body),d.final()]));
' /app/backups/<备份文件> /app/backups/restore.dump
docker compose --env-file .env.production run --rm -T worker sh -lc 'pg_restore --clean --if-exists -d "$DATABASE_URL" /app/backups/restore.dump'
docker compose --env-file .env.production run --rm -T worker rm -f /app/backups/restore.dump
docker compose --env-file .env.production start app worker
```

## 6. 商户/密钥轮换

1. 新商户配置写入 `LDC_PID`/`LDC_KEY`，把 `LDC_CONFIG_VERSION` 提升为 `v2`。
2. 旧配置写入 `LDC_PREVIOUS_CONFIGS`：`{"v1":{"pid":"旧","key":"旧"}}`。
3. 历史订单带 `config_version`，查单与退款仍按原版本执行，不会因换商户失去售后能力。
4. 链接加密密钥轮换需要迁移脚本：解密旧数据并用新密钥重新加密，必须在维护窗口内完成并重新备份。

## 7. 监控与日志

- `/api/health` 返回数据库连通性与未完成作业数，可接入探针（5xx 即告警）。
- worker 每轮有输出：`jobs / closed / enqueued / stale / reminded`；`job ... failed (attempt N)` 需关注。
- 应用日志不写访问令牌、商户密钥、完整通知 URL 和完整业务链接；排障请用业务 ID 与事件表。
- 关键审计动作：`PAYMENT_REVIEW`、`LATE_PAYMENT`、`MANUAL_GATEWAY_CLOSURE`、`MANUAL_REFUND_CONFIRMED`、
  `LINK_VIEWED`、`QUEUE_EXCEPTION`、`RETENTION_CLEANUP`。

## 8. 回滚

1. 代码回滚：`git checkout <上一个可用提交> && npm ci && npm run build && 重启 app 与 worker`。
2. 数据回滚：仅在结构变更失败时使用；先停 worker，避免回滚过程中继续入账/退款。
3. 已付款订单的回滚原则：宁可保留「待核实」和人工通道，也不要把已收款订单当作不存在。

## 9. 上线前检查清单

- [ ] `APP_URL`、Connect 回调、LDC 通知地址与同步返回地址三处一致
- [ ] 生产密钥独立、已纳入密钥管理与异地备份
- [ ] `DEMO_MODE=false`，`ADMIN_LINUXDO_IDS` 已填站长 ID
- [ ] 加急入口在商户联调通过前保持关闭（`settings.priority_open=false`）
- [ ] worker 常驻并可自动重启，日志可检索
- [ ] `/api/health` 接入探针
- [ ] 备份任务已配置（每日）且完成过一次恢复演练
- [ ] 保留期策略与删除申请流程已告知站长
