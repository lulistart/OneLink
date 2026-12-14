# OneLink · 业务链接征集平台

面向 Linux DO 用户的业务链接征集、抽签发放与 LDC 加急处理平台。需求与业务规则见
[DEVELOPMENT_SPEC_DRAFT.md](./DEVELOPMENT_SPEC_DRAFT.md)，本文件是工程落地说明。

- 站点模式：LDC 商户收款后，将加急款一次性分账至站长 Linux DO 账户；平台不保留站内余额。
- 三种入口：普通征集（提交即占名额）、抽签征集（关闭后一次性开奖）、LDC 加急（付款并确认分账后进优先队列）。
- 技术栈：Next.js 16（App Router，服务端渲染）+ TypeScript + PostgreSQL 16/17 + 独立 Node worker。

## 1. 目录结构

```
db/*.sql               数据库迁移，按文件名顺序执行（当前编号 001–008）
scripts/
  migrate.ts            执行 db/*.sql
  seed.ts               写入演示账号与演示任务（可重复执行）
  worker.ts             后台作业：查单、LDC 分账、退款、到期关闭、24 小时提醒、保留期清理
  backup.ts             pg_dump + AES-256-GCM 加密备份并轮换
  smoke.ps1             端到端冒烟（真实调用接口，可重复跑）
  local-setup.ps1       Windows 本机一键环境（建库/生成密钥/迁移/演示数据）
  next.mjs              Next 启动包装器（目录联接场景下统一真实工作目录）
src/lib/
  env.ts                环境变量与密钥校验
  db.ts                 连接池与事务封装
  authz.ts              角色校验与业务错误（不依赖 Next 运行时）
  auth.ts               会话、CSRF、限流、Linux DO Connect 登录
  security.ts           链接校验/加解密/指纹、抽签算法、金额定点换算
  gateway.ts            LDC ePay 收款/查单/退款与 lpay 分账接口适配
  payments.ts           可信付款确认（幂等）、退款入队与执行
  events.ts             审计、站内通知、提交时间线
  service.ts            业务动作（提交/撤回/补充/领取/回复/结果/任务/开奖/订单/设置/人员）
  data.ts               页面与 bootstrap 数据聚合
  format.ts             时间、金额、状态展示（北京时间）
src/app/                前台页面 + 管理后台 + API 路由（见下表）
tests/                  单元测试与真实数据库集成测试
docs/                   部署、验收与运维说明
```

## 2. 本机启动（Windows）

```powershell
# 1) 一键环境：建角色与库、生成 .env.local、迁移、演示数据
npm run local:setup

# 2) 启动
npm run dev        # http://localhost:3108
npm run worker     # 另一个终端：后台作业
```

已有 PostgreSQL 时也可以手动来：

```powershell
createdb onelink
npm run db:migrate
npm run db:seed
```

> 用 `psql -f db/*.sql` 手工建表时，先执行 `SET client_encoding='UTF8';`，
> 否则默认公告等中文字面量会按系统代码页写入，页面上出现 `Ã¦Â¯` 之类的乱码。
> 已经出现时用 `npx tsx scripts/check-text.ts --fix` 体检并恢复公告文案。

演示登录：`DEMO_MODE=true` 且站点域名是 localhost 时，`/login` 会出现
「站长身份登录 / 普通用户登录」两个按钮（演示账号 `demo-owner`、`demo-helper`、`demo-member`）。
生产环境 `NODE_ENV=production` 下该入口自动失效。

> 磁盘空间受限时，本项目在本机把实体目录放在了 `F:\dsh-work\108_onekey\app`，
> `D:\develop\2api\108_onekey` 是指向它的目录联接（junction）。`npm run dev/build/start`
> 统一通过 `scripts/next.mjs` 切到真实路径启动，避免 Next 把联接路径与真实路径拼接成非法路径。
> 若把项目复制回普通目录，可直接改回 `next dev` / `next build` / `next start`。

## VPS Docker 部署

项目包含 Docker Compose 部署（Next.js、后台 worker、PostgreSQL）。VPS 环境文件、首次迁移、反向代理、备份和升级步骤见 [部署文档](./docs/DEPLOYMENT.md)。生产环境从 `.env.production.example` 复制配置；`.env.production` 不要提交到 Git。

## 3. 环境变量（`.env.local`，模板见 `.env.example`）

| 变量 | 作用 | 说明 |
| --- | --- | --- |
| `APP_URL` | 站点对外地址 | 用于 OAuth 回调、LDC 通知/返回 URL 与同源校验；生产环境填写最终公网 HTTPS 地址，必须与浏览器地址一致 |
| `DATABASE_URL` | PostgreSQL 连接串 | 生产使用独立账号，最小权限 |
| `LINK_ENCRYPTION_KEY` | 链接加密密钥 | 32 字节 hex，AES-256-GCM；与数据库分开备份 |
| `LINK_FINGERPRINT_KEY` | 去重指纹密钥 | 32 字节 hex，HMAC-SHA256 |
| `BACKUP_ENCRYPTION_KEY` | 备份加密密钥 | 32 字节 hex；缺失时备份脚本拒绝执行 |
| `DEMO_MODE` | 本机演示登录 | 仅非生产且 localhost 生效 |
| `ADMIN_LINUXDO_IDS` | 初始站长 | 逗号分隔的 Linux DO 用户 ID，首个站长从中识别 |
| `LINUXDO_CLIENT_ID/SECRET` | Connect 登录 | Connect OAuth 凭据；与 LDC API 凭据分别配置，不互换 |
| `LDC_PID` / `LDC_KEY` | LDC ePay 收款商户 | 用于创建支付表单、查单和原路退款；缺失时加急入口保持关闭 |
| `LDC_CONFIG_VERSION` | 商户配置版本 | 换商户时提升版本，旧订单按原版本查单/退款 |
| `LDC_PREVIOUS_CONFIGS` | 历史商户配置 | JSON：`{"v1":{"pid":"…","key":"…"}}` |
| `LDC_DISTRIBUTE_CLIENT_ID` / `LDC_DISTRIBUTE_CLIENT_SECRET` | LDC 分账 API 凭据覆盖项 | 两项成对填写时覆盖默认映射；都留空时复用 `LDC_PID` / `LDC_KEY` |
| `LDC_ADMIN_USER_ID` / `LDC_ADMIN_USERNAME` | 分账收款人 | 站长的 Linux DO 用户 ID 与用户名；须与 LDC 账户资料一致 |

生成密钥：

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### LDC API 接入方式

LDC 接口以 [Linux DO Credit API 文档](https://credit.linux.do/docs/api) 为准。ePay 收款使用 `pid` / `key` 字段，分账 Basic Auth 使用 `client_id:client_secret`；项目默认把 `LDC_PID` / `LDC_KEY` 映射到两种协议字段。

- **收款、查单与原路退款**使用 LDC 的 ePay 兼容接口。收银台通过 `https://credit.linux.do/epay/pay/submit.php` 接收带 MD5 签名的表单；服务端通过 `/epay/api.php` 查单和提交全额退款。
- **加急款分账**使用 `POST https://credit.linux.do/lpay/distribute`，以 HTTP Basic Auth 提交 JSON。若分账接口提供另一对凭据，可成对填写 `LDC_DISTRIBUTE_CLIENT_ID` / `LDC_DISTRIBUTE_CLIENT_SECRET` 覆盖默认值；`LDC_ADMIN_USER_ID` / `LDC_ADMIN_USERNAME` 指定站长收款账户。
- 官方接口文档明确了分账请求中的 `user_id` 是收款人；文档没有说明 ePay 积分流转服务的入账账本，也没有说明分账请求的扣款来源。因此上线前需通过商户后台与流水核对这两段资金记录。
- `notify_url` 和 `return_url` 必须是合法 URL，且各自不超过 100 个字符。生产环境的 `APP_URL` 要使用可从 LDC 访问的公网 HTTPS 地址；`localhost` 只适用于本机界面演示，不能作为真实支付回调地址。

当前实现和演示测试不代表已完成真实资金联调。上线前先配置 ePay 商户、分账 API 凭据与接收账户，再用真实商户核对通知字段、查单状态、退款回执和分账回执；确认这些行为后才开放加急服务。

## 4. 页面与接口

| 路径 | 说明 |
| --- | --- |
| `/` | 任务广场：公告、开放任务、历史任务与结果入口；数据库完成 006 迁移后游客默认可浏览，站长可在后台关闭 |
| `/tasks/[id]` | 规则、名额进度、提交入口、抽签结果与复核资料；游客可浏览，提交仍需登录 |
| `/priority` | 创建加急订单：价格、积压数量、规则与下单。**仅登录用户可用**，不在导航中单独露出，入口在「我的提交」页 |
| `/orders` | 我的订单：查单、继续支付、取消请求、申请退款 |
| `/mine`、`/mine/[id]` | 我的提交与业务时间线（不含内部备注） |
| `/notifications`、`/profile`、`/login` | 通知中心、个人资料与数据删除申请、登录 |
| `/admin` | 总览：队列、待开奖、退款异常、审计（15 秒轮询） |
| `/admin/tasks` | 任务以卡片展示，每张卡显示名额进度与提交统计，点卡片进入该任务 |
| `/admin/tasks/[id]` | **单任务处理页**：该任务的全部提交按提交先后排队，可直接解密/复制链接、开始处理、登记成功/失败；旁附任务操作（暂停/取消/开奖/完成） |
| `/admin/queue` | 加急队列（默认只看 LDC 加急，加急不归属任何任务）；可切到全部渠道兜底 |
| `/admin/queue/[id]` | 单条提交详情：时间线（含内部备注）、回复、转交、作废、结果更正 |
| `/admin/orders` | 订单核对、发起退款、退款异常确认、人工关单 |
| `/admin/users`、`/admin/settings` | 人员与封禁、数据删除申请、审计、站点与商户配置 |

| 接口 | 说明 |
| --- | --- |
| `GET /api/bootstrap` | 当前登录态 + 设置 + 本人数据 + 统计（管理角色额外带人员与审计） |
| `POST /api/action` | 统一写操作入口：`{action,input,idem}`，服务端校验 CSRF、权限、幂等 |
| `GET /api/auth/login` / `GET /api/auth/callback` | Linux DO Connect 授权与回调（一次性 state 绑定浏览器） |
| `POST /api/auth/session` | 退出登录 / 本机演示登录 |
| `GET /api/payments/notify` | LDC 异步通知：验签、商户、金额、交易号；兼容保留 POST |
| `POST /api/orders/[id]/checkout` | 校验登录与 CSRF 后生成并提交 LDC ePay 收银台表单 |
| `POST /api/orders/[id]/query` | 主动查单，只信服务端核对结果 |
| `GET /api/submissions/[id]/link` | 按需解密完整链接（本人或有权限的管理员，留痕） |
| `GET /api/health` | 数据库、待处理作业数与 worker 心跳探针 |

## 5. 验证与测试

```powershell
npm run typecheck
npm test                       # 39 项：单元校验 + 真实 PostgreSQL 集成测试
npm run dev                    # 另开终端
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/smoke.ps1   # 31 项端到端
```

集成测试使用独立的 `onelink_test` 库（测试会重建相关表）。新建数据库后，按文件名顺序执行 `db/` 中的全部迁移，覆盖 `001` 至 `008`；不要只执行基础表和游客浏览迁移：

```powershell
psql -U postgres -c "CREATE DATABASE onelink_test OWNER onelink;"
Get-ChildItem -LiteralPath 'db' -Filter '*.sql' |
  Sort-Object Name |
  ForEach-Object {
    psql -U onelink -d onelink_test -v ON_ERROR_STOP=1 -f $_.FullName
    if ($LASTEXITCODE -ne 0) { throw "Migration failed: $($_.Name)" }
  }
```

浏览器端到端（用本机 Chrome，无需下载）：`node scripts/hydration-check.mjs`（逐页收集 console 报错）；
或安装 Playwright 浏览器后 `npm run test:browser`。

## 5.1 未登录可见性

由 `settings.guest_preview` 控制。首次部署应用全部迁移时，`006_guest_preview_default_on.sql` 会默认开启游客浏览；站长之后可自行关闭：

| 取值 | 行为 |
| --- | --- |
| `false` | 未登录首页只显示公告、参与方式说明与登录引导；任务列表和任务详情跳 `/login?returnTo=原页面` |
| `true` | 游客可浏览开放任务、规则、名额进度与脱敏抽签结果（不能提交、看不到任何人的记录） |

站长在 `/admin/settings` 勾选「允许未登录用户浏览…」即可切换；接口未传该字段时保持原值。

## 6. 后台作业与保留策略

`npm run worker` 每 5 秒一轮（可设 `WORKER_INTERVAL_MS`），并每 10 秒写一次运行心跳（可设 `WORKER_HEARTBEAT_INTERVAL_MS`）：

1. 处理 `jobs` 表作业（带租约）：`CHECK_PAYMENT` 查单补偿、`DISTRIBUTE` 把已确认的加急款一次性转入站长账户、`REFUND` 原路退款。
2. 只有收到明确的分账成功回执后，加急提交才会进入优先队列；超时、响应不完整或 worker 中断造成的分账结果不明会转人工核对，不自动重发分账。
3. 管理员已收到分账款时，退款先停在人工核对阶段。站长将对应 LDC 转回站点收款账户并登记到账凭据后，系统才会创建 `REFUND` 作业。
4. `/api/health` 的 `worker.status` 为 `up` 表示最近 30 秒内收到 worker 心跳；`stale` 表示进程未启动、已停止或心跳已过期。
5. 退款接口超时、响应不完整或 worker 中断造成的退款结果不明会转人工核对，worker 不会自动重发。站长先在 LDC 后台核实退款状态：确认平台尚未退款后，才可登记核对凭据并显式重试；确认已退款则登记平台凭据并完成订单状态，不再次发起退款。
6. 到期或满额任务自动关闭并为抽签任务冻结候选快照（新提交接口同时校验，定时器只是兜底）。
7. 为待支付订单排队查单；超过 24 小时仍未确认的订单转「待核实」，不静默关闭。
8. 已付款但 24 小时未被受理：提醒用户与站内管理员（不自动取消）。
9. 保留期清理：完结 30 天后删除链接正文与历史版本正文，30 天后清理已完成作业与限流桶。

## 7. 备份

```powershell
npm run backup     # 产出 backups/backup-<时间>.dump.enc，默认保留 14 天（BACKUP_KEEP_DAYS）
```

恢复步骤见 [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)。**密钥与备份必须分开保存**，
只有数据库没有密钥不算可恢复。

## 8. 已知边界

- LDC 真实收款商户与分账账户尚未做真实资金联调。ePay 与 `/lpay/distribute` 凭据按各自接口配置；分账超时或响应不完整时由站长人工核对，不自动重发。
- Linux DO Connect 未配置真实应用：授权跳转与回调代码就绪，未做真实账号联调。
- 邮件/Telegram 外部通知、候补补位、免费记录原地升级加急等按规范列入后续版本。
- 验收状态逐条见 [docs/ACCEPTANCE.md](./docs/ACCEPTANCE.md)。
