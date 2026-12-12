-- 仅首次应用时开启游客浏览，避免后续重复执行迁移时覆盖站长主动关闭的设置。
CREATE TABLE IF NOT EXISTS settings_migrations (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

WITH first_application AS (
  INSERT INTO settings_migrations(name)
  VALUES ('guest_preview_default_on')
  ON CONFLICT DO NOTHING
  RETURNING name
)
UPDATE settings
SET guest_preview = true
WHERE id = 1 AND EXISTS (SELECT 1 FROM first_application);
