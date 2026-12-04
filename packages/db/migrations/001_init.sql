-- Sutra schema. workspace -> bots -> categories -> documents -> files -> chunks.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  is_sample boolean NOT NULL DEFAULT false,
  storage_quota_bytes bigint NOT NULL DEFAULT 1073741824,
  retention_days int NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 1 AND 3650),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, workspace_id)
);
CREATE INDEX memberships_ws_idx ON memberships (workspace_id);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Secret API keys: shown once, stored as sha256 (they are long random strings, so a fast hash is safe).
CREATE TABLE secret_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'Default',
  prefix text NOT NULL,
  key_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX secret_keys_ws_idx ON secret_keys (workspace_id);

CREATE TABLE bots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  publishable_key text NOT NULL UNIQUE,
  allowed_domains text[] NOT NULL DEFAULT '{}',
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  cache_generation bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bots_ws_idx ON bots (workspace_id);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  swatch text NOT NULL DEFAULT 'linen',
  position int NOT NULL DEFAULT 0,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX categories_bot_idx ON categories (bot_id);

-- One row per stored original (content-addressed per workspace; workspace_id NULL = built-in library).
-- Everything derived from the original (chunks, vectors, vocabulary, thumbnail) hangs off this row.
CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  sha256 bytea NOT NULL,
  kind text NOT NULL,
  mime text NOT NULL,
  size_bytes bigint NOT NULL,
  storage_key text,
  stored_bytes bigint NOT NULL DEFAULT 0,
  gzipped boolean NOT NULL DEFAULT false,
  page_count int,
  status text NOT NULL DEFAULT 'queued',
  stage text,
  progress jsonb NOT NULL DEFAULT '{}'::jsonb,
  checkpoint jsonb,
  error text,
  thumb_key text,
  thumb_bytes int NOT NULL DEFAULT 0,
  text_bytes bigint NOT NULL DEFAULT 0,
  search_bytes bigint NOT NULL DEFAULT 0,
  chunk_count int NOT NULL DEFAULT 0,
  source_url text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE UNIQUE INDEX files_ws_sha_uq ON files (workspace_id, sha256) NULLS NOT DISTINCT;
CREATE INDEX files_status_idx ON files (status) WHERE status IN ('queued', 'processing');

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  file_id uuid NOT NULL REFERENCES files(id),
  title text NOT NULL,
  original_name text,
  source_url text,
  is_library boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_bot_idx ON documents (bot_id) WHERE deleted_at IS NULL;
CREATE INDEX documents_file_idx ON documents (file_id);

-- Chunks tile a file's text without overlap: the file's extracted text is stored only here.
CREATE TABLE chunks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  ord int NOT NULL,
  heading text COMPRESSION lz4,
  page_start int,
  page_end int,
  char_start int NOT NULL,
  char_end int NOT NULL,
  page_offsets int[],
  kind text NOT NULL DEFAULT 'text',
  text text COMPRESSION lz4 NOT NULL,
  text_hash bytea NOT NULL,
  word_count int NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(heading, '')), 'A') ||
    setweight(to_tsvector('english', text), 'B')
  ) STORED,
  embedding vector(384),
  UNIQUE (file_id, ord)
);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);
CREATE INDEX chunks_hash_idx ON chunks (text_hash);
CREATE INDEX chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

-- Each file's vocabulary, for spelling correction that never "corrects" names found in the documents.
CREATE TABLE file_terms (
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  term text NOT NULL,
  freq int NOT NULL,
  PRIMARY KEY (file_id, term)
);
CREATE INDEX file_terms_trgm_idx ON file_terms USING gin (term gin_trgm_ops);

CREATE TABLE faqs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  question text NOT NULL,
  answer text NOT NULL,
  origin text NOT NULL DEFAULT 'manual',
  chunk_id bigint REFERENCES chunks(id) ON DELETE SET NULL,
  source_document_id uuid REFERENCES documents(id) ON DELETE CASCADE,
  question_norm text NOT NULL,
  embedding vector(384),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX faqs_bot_idx ON faqs (bot_id) WHERE deleted_at IS NULL;
CREATE INDEX faqs_qnorm_trgm_idx ON faqs USING gin (question_norm gin_trgm_ops);

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  visitor_hash bytea NOT NULL,
  page_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_bot_idx ON conversations (bot_id, created_at DESC);

CREATE TABLE questions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  text text NOT NULL,
  norm text NOT NULL,
  outcome text NOT NULL,
  confidence real,
  via text NOT NULL DEFAULT 'text',
  channel text NOT NULL DEFAULT 'widget',
  cache_hit boolean NOT NULL DEFAULT false,
  answer jsonb,
  feedback smallint,
  feedback_at timestamptz,
  resolved_at timestamptz,
  latency_ms int,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX questions_bot_time_idx ON questions (bot_id, created_at DESC);
CREATE INDEX questions_norm_trgm_idx ON questions USING gin (norm gin_trgm_ops);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  question_id bigint REFERENCES questions(id) ON DELETE SET NULL,
  name text NOT NULL,
  email text,
  phone text,
  message text NOT NULL DEFAULT '',
  consent boolean NOT NULL,
  status text NOT NULL DEFAULT 'open',
  seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leads_bot_idx ON leads (bot_id, created_at DESC);

CREATE TABLE lead_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  sender text NOT NULL CHECK (sender IN ('visitor', 'owner')),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_messages_lead_idx ON lead_messages (lead_id, id);

-- Resumable multipart uploads straight to object storage.
CREATE TABLE uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  bot_id uuid NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  replace_document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  filename text NOT NULL,
  size_bytes bigint NOT NULL,
  part_size int NOT NULL,
  s3_upload_id text,
  tmp_key text NOT NULL,
  status text NOT NULL DEFAULT 'uploading',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX uploads_status_idx ON uploads (status, updated_at);

-- Events the engine records about itself (e.g. models could not be downloaded).
CREATE TABLE system_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  detail text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
