import { redirect } from "next/navigation";
import { isActiveOwner, isActiveStaff, session } from "@/lib/auth";
import { readSettings } from "@/lib/data";
import { appUrl, demoMode, oauthConfigured, paymentConfigured } from "@/lib/env";
import { money } from "@/lib/format";
import { Badge, Card, KeyValue, Notice } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "站点设置" };

function previousConfigVersions(): string {
  try {
    const parsed = JSON.parse(process.env.LDC_PREVIOUS_CONFIGS || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.keys(parsed).join("、") || "无";
    }
    return "格式无效";
  } catch {
    return "格式无效";
  }
}

export default async function AdminSettingsPage() {
  const { user, csrf } = await session();
  if (!user) redirect("/login?returnTo=/admin/settings");
  if (!isActiveStaff(user)) redirect("/");
  const settings = await readSettings();
  const owner = isActiveOwner(user);
  const keysConfigured = !!(process.env.LINK_ENCRYPTION_KEY && process.env.LINK_FINGERPRINT_KEY);
  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <h1>站点设置</h1>
          <p>站名、公告、允许域名、加急名额、开关与价格。密钥只显示配置状态，不回传原值。</p>
        </div>
      </header>

      {!owner ? <Notice tone="warn">只有站长可以修改站点设置。</Notice> : null}

      <div className="grid grid-2">
        <Card title="基础配置">
          {owner ? (
            <ActionForm action="settings" csrf={csrf} submitLabel="保存站点设置"
              description={`开放加急前必须已配置 LDC 商户并填写有效价格。当前本轮已使用 ${settings.priority_used}/${settings.priority_capacity} 个名额；创建订单时立即占位（未付款订单也占用），达到上限后自动关闭。本轮名额不自动返还；重新开放会重置已用名额并开始新一轮。`}
              fields={[
                { name: "siteName", label: "站点名称", required: true, defaultValue: settings.site_name, span: "full" },
                { name: "announcement", label: "首页公告", as: "textarea", rows: 3, span: "full", defaultValue: settings.announcement },
                { name: "domains", label: "允许的业务链接规则", as: "textarea", rows: 3, span: "full", coerce: "list", required: true,
                  defaultValue: settings.domains.join("\n"), help: "每行一条，支持域名（services.sheerid.com）、通配子域名（*.sheerid.com）或路径前缀规则（https://services.sheerid.com/verify/*）；用于 LDC 加急与新任务默认值" },
                { name: "syncActiveTasks", as: "checkbox", defaultValue: true, span: "full",
                  placeholder: "同时同步更新当前所有草稿、进行中与已暂停任务的允许规则", help: "不影响已截止或已归档的历史任务；也可在单个任务详情页单独调整" },
                { name: "price", label: "加急价格（LDC）", defaultValue: (settings.price_cents / 100).toFixed(2), help: "填 0 表示未定价" },
                { name: "priorityCapacity", label: "本轮加急名额", as: "number", coerce: "number", required: true,
                  min: 1, max: 10000, defaultValue: settings.priority_capacity, help: "1–10000；创建加急订单时占用（含未付款订单），达到上限自动关闭入口" },
                { name: "priorityOpen", as: "checkbox", defaultValue: settings.priority_open, placeholder: "开放 LDC 加急入口" },
                { name: "guestPreview", as: "checkbox", defaultValue: settings.guest_preview, span: "full",
                  placeholder: "允许游客查看任务列表与任务详情", help: "游客只能浏览；提交链接和支付仍需登录" }
              ]} />
          ) : (
            <KeyValue rows={[
              ["站点名称", settings.site_name],
              ["公告", settings.announcement],
              ["允许规则", settings.domains.join("、") || "未配置"],
              ["加急价格", money(settings.price_cents)],
              ["加急名额", `${settings.priority_used}/${settings.priority_capacity}（已用/总额）`],
              ["加急入口", settings.priority_used >= settings.priority_capacity ? "名额已满，自动关闭" : settings.priority_open ? "已开放" : "已关闭"],
              ["未登录可见性", settings.guest_preview ? "游客可浏览任务" : "需登录后查看"]
            ]} />
          )}
        </Card>

        <Card title="外部能力与密钥状态">
          <KeyValue rows={[
            ["站点地址 APP_URL", <code key="u" className="mono">{appUrl()}</code>],
            ["Linux DO Connect", oauthConfigured() ? <Badge key="o" label="已配置" tone="ok" /> : <Badge key="o" label="未配置" tone="warn" />],
            ["LDC 商户", paymentConfigured() ? <Badge key="p" label="已配置" tone="ok" /> : <Badge key="p" label="未配置（加急不开放）" tone="warn" />],
            ["商户配置版本", process.env.LDC_CONFIG_VERSION || "v1"],
            ["历史商户版本", previousConfigVersions()],
            ["链接加密/指纹密钥", keysConfigured ? <Badge key="k" label="已配置" tone="ok" /> : <Badge key="k" label="缺失" tone="danger" />],
            ["演示登录", demoMode() ? <Badge key="d" label="已开启（仅本机）" tone="warn" /> : <Badge key="d" label="关闭" tone="ok" />],
            ["退款时限", `${settings.refund_hours} 小时（付款后未受理可申请）`],
            ["初始站长", process.env.ADMIN_LINUXDO_IDS || "未配置"]
          ]} />
          <Notice tone="info">
            更换商户账户时请提升 LDC_CONFIG_VERSION 并把旧配置写入 LDC_PREVIOUS_CONFIGS，
            旧订单仍可按原配置查单与退款。
          </Notice>
        </Card>
      </div>
    </div>
  );
}
