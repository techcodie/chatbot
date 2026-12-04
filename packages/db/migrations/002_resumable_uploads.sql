-- Resumable uploads (browser -> object storage in parts).
-- last_modified: the browser's File.lastModified, so a file chosen again after a reload is matched
--   by name, size and date before its finished parts are reused.
-- document_id: the document an upload became, so a "complete" repeated after a dropped connection
--   returns the same document instead of failing.
-- error: why an upload was refused when it was completed (wrong type, quota), shown to the owner.
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS last_modified bigint;
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS document_id uuid REFERENCES documents(id) ON DELETE SET NULL;
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS error text;
CREATE INDEX IF NOT EXISTS uploads_open_idx ON uploads (workspace_id, bot_id) WHERE status = 'uploading';
