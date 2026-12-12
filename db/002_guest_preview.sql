-- 游客可见性开关：false（默认）时未登录只能看到公告与登录引导；
-- 任务列表、任务详情、加急入口均要求登录。站长可在后台设置里切换。
ALTER TABLE settings ADD COLUMN IF NOT EXISTS guest_preview boolean NOT NULL DEFAULT false;
