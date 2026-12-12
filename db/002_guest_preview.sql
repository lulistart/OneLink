-- 游客可见性开关：默认允许未登录用户查看任务列表与详情；站长可在后台关闭。
-- 提交链接和加急操作仍由业务服务单独校验登录状态。
ALTER TABLE settings ADD COLUMN IF NOT EXISTS guest_preview boolean NOT NULL DEFAULT true;
