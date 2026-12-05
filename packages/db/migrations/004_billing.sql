-- Plans and billing (BILLING_MODE in .env; apps/api/src/services/billing). While BILLING_MODE=off nothing reads
-- these columns or tables (apart from recording the mode in billing_settings at start), so this migration changes
-- no behaviour.
--
-- workspaces
--   plan               starter | growth | pro | business. NULL during the trial (its limits are TRIAL_LIMITS in
--                      packages/shared/src/plans.ts).
--   billing_status     trialing | active | past_due | paused | cancelled. cancelled: the owner cancelled and the
--                      plan keeps full service until period_end; the billing tick then pauses it.
--   billing_period     monthly | quarterly | annual; NULL during the trial.
--   trial_started_at, trial_ends_at
--                      now() is evaluated once when the columns are added, so every workspace that exists when
--                      this runs starts a 14-day trial now. Keep '14 days' in step with PLANS.trialDays
--                      (apps/api/test/billing-math.test.ts reads this default back).
--   period_start, period_end   the paid period, [start, end).
--   past_due_since     when a payment first failed, or when an unpaid manual period ended.
--   pause_after        when a past-due workspace pauses (7 days after the last retry).
--   paused_at, pause_reason    trial_ended | payment | cancelled | admin.
--   delete_after       paused_at + 60 days. Recorded only: nothing is deleted automatically
--                      (apps/api/src/cli/billing-retention.ts deletes after a typed confirmation).
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS plan text CHECK (plan IN ('starter', 'growth', 'pro', 'business')),
  ADD COLUMN IF NOT EXISTS billing_status text NOT NULL DEFAULT 'trialing'
    CHECK (billing_status IN ('trialing', 'active', 'past_due', 'paused', 'cancelled')),
  ADD COLUMN IF NOT EXISTS billing_period text CHECK (billing_period IN ('monthly', 'quarterly', 'annual')),
  ADD COLUMN IF NOT EXISTS trial_started_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz NOT NULL DEFAULT now() + interval '14 days',
  ADD COLUMN IF NOT EXISTS period_start timestamptz,
  ADD COLUMN IF NOT EXISTS period_end timestamptz,
  ADD COLUMN IF NOT EXISTS past_due_since timestamptz,
  ADD COLUMN IF NOT EXISTS pause_after timestamptz,
  ADD COLUMN IF NOT EXISTS paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS pause_reason text CHECK (pause_reason IN ('trial_ended', 'payment', 'cancelled', 'admin')),
  ADD COLUMN IF NOT EXISTS delete_after timestamptz;
CREATE INDEX IF NOT EXISTS workspaces_billing_idx ON workspaces (billing_status) WHERE NOT is_sample;

-- One row per workspace per usage month. Allowances are monthly on every period: a quarterly plan has three usage
-- months per period and an annual plan twelve, each counted from the period's start in Asia/Kolkata. The trial
-- is one row (kind 'trial') from trial_started_at to trial_ends_at.
--   allowance       the plan's answers a month (trial: 500 in total)
--   carried         last month's unused allowance, one month only
--   grace           free answers after everything paid is used (0 in the trial)
--   answers         answers counted so far; goes down when a visitor marks one not helpful
--   refunds         answers taken off by "not helpful" this month (capped; apps/api/src/services/billing/meter.ts)
--   packs_debited   answers taken from answer packs this month, never more than the packs held
--   ocr_pages       scanned pages read by OCR this month
--   closed_early    closed before its end by a pause or a plan change; such a month carries nothing over
CREATE TABLE IF NOT EXISTS usage_months (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('trial', 'plan')),
  plan text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  allowance int NOT NULL CHECK (allowance >= 0),
  carried int NOT NULL DEFAULT 0 CHECK (carried >= 0),
  grace int NOT NULL DEFAULT 0 CHECK (grace >= 0),
  answers int NOT NULL DEFAULT 0 CHECK (answers >= 0),
  refunds int NOT NULL DEFAULT 0 CHECK (refunds >= 0),
  packs_debited int NOT NULL DEFAULT 0 CHECK (packs_debited >= 0),
  ocr_pages int NOT NULL DEFAULT 0 CHECK (ocr_pages >= 0),
  closed_at timestamptz,
  closed_early boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at >= starts_at),
  UNIQUE (workspace_id, starts_at)
);
-- At most one open month per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS usage_months_open_uq ON usage_months (workspace_id) WHERE closed_at IS NULL;

-- Answer packs: one-time, valid 12 months, used after the month's included answers, oldest purchase first.
CREATE TABLE IF NOT EXISTS answer_packs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  pack text NOT NULL CHECK (pack IN ('answers-1000', 'answers-5000')),
  answers int NOT NULL CHECK (answers > 0),
  used int NOT NULL DEFAULT 0,
  purchased_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source IN ('admin', 'razorpay')),
  provider_order_id text UNIQUE,
  provider_payment_id text,
  note text NOT NULL DEFAULT '',
  CHECK (used BETWEEN 0 AND answers)
);
CREATE INDEX IF NOT EXISTS answer_packs_ws_idx ON answer_packs (workspace_id, purchased_at);

-- Storage packs: extra file storage (never pages) between starts_at and ends_at. Added by the admin CLI in this
-- version. When a pack ends nothing is deleted; uploads are refused until the files fit.
CREATE TABLE IF NOT EXISTS storage_packs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  pack text NOT NULL CHECK (pack IN ('storage-10gb', 'storage-50gb')),
  bytes bigint NOT NULL CHECK (bytes > 0),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'razorpay')),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS storage_packs_ws_idx ON storage_packs (workspace_id, ends_at);

-- Razorpay plan ids for each catalogue plan, period and price, kept apart for test and live keys
-- (apps/api/src/cli/razorpay.ts creates them). A price change makes new rows; old subscriptions keep theirs.
CREATE TABLE IF NOT EXISTS provider_plans (
  provider text NOT NULL DEFAULT 'razorpay',
  account_mode text NOT NULL CHECK (account_mode IN ('test', 'live')),
  plan text NOT NULL,
  period text NOT NULL,
  amount_paise int NOT NULL CHECK (amount_paise >= 100),
  provider_plan_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, account_mode, plan, period, amount_paise)
);

-- Provider subscriptions. role: 'next' (created or authorised, not yet charged), 'current' (the one that pays for
-- the running period) or 'ended'. At most one current and one next per workspace.
--   cancel_at_cycle_end   we decided to cancel it at the end of its cycle (set in the transaction that decides it)
--   cancel_requested_at   Razorpay accepted our cancel call; until then the billing tick retries it
CREATE TABLE IF NOT EXISTS billing_subscriptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'razorpay',
  account_mode text NOT NULL CHECK (account_mode IN ('test', 'live')),
  provider_subscription_id text NOT NULL UNIQUE,
  provider_plan_id text NOT NULL,
  plan text NOT NULL,
  period text NOT NULL,
  amount_paise int NOT NULL,
  role text NOT NULL DEFAULT 'next' CHECK (role IN ('next', 'current', 'ended')),
  status text NOT NULL DEFAULT 'created',
  start_at timestamptz,
  current_start timestamptz,
  current_end timestamptz,
  paid_count int NOT NULL DEFAULT 0,
  cancel_at_cycle_end boolean NOT NULL DEFAULT false,
  cancel_requested_at timestamptz,
  last_event_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS billing_subscriptions_current_uq ON billing_subscriptions (workspace_id) WHERE role = 'current';
CREATE UNIQUE INDEX IF NOT EXISTS billing_subscriptions_next_uq ON billing_subscriptions (workspace_id) WHERE role = 'next';

-- Every provider event, once: UNIQUE (provider, event_id) makes a replay change nothing. The event and its
-- effect are written in one transaction. payload keeps ids, statuses, amounts and times only: no names, emails,
-- phone numbers, UPI ids or card details. outcome 'unexpected_charge': money was taken on a subscription that
-- should no longer charge; the billing tick emails the admin to refund it.
CREATE TABLE IF NOT EXISTS billing_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL,
  event_id text NOT NULL,
  event text NOT NULL,
  event_created_at timestamptz NOT NULL,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  subject_id text,
  outcome text NOT NULL DEFAULT 'received',
  detail text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);
CREATE INDEX IF NOT EXISTS billing_events_ws_idx ON billing_events (workspace_id, received_at DESC);

-- Billing emails, once each: a row is written before sending (deleted again if sending fails).
-- emailed = false: a lower alert passed over because a higher one went out in the same tick.
CREATE TABLE IF NOT EXISTS billing_notices (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL,
  period_key text NOT NULL,
  emailed boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, kind, period_key)
);

-- An owner's request, emailed to the admin: a plan or an answer pack (manual mode), a plan whose debit is above
-- the ₹15,000 auto-debit limit (razorpay mode too), or a storage pack (both modes).
CREATE TABLE IF NOT EXISTS plan_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('plan', 'pack', 'storage')),
  plan text,
  period text,
  pack text,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  handled_at timestamptz,
  CHECK ((kind = 'plan' AND plan IS NOT NULL AND period IS NOT NULL)
      OR (kind = 'pack' AND pack IN ('answers-1000', 'answers-5000'))
      OR (kind = 'storage' AND pack IN ('storage-10gb', 'storage-50gb')))
);
CREATE INDEX IF NOT EXISTS plan_requests_open_idx ON plan_requests (created_at) WHERE status = 'open';

-- One row: the mode the API or worker last started with, and when billing was last switched on. Trials of the
-- workspaces that existed then run at least 14 days from that moment (apps/api/src/services/billing/mode.ts).
CREATE TABLE IF NOT EXISTS billing_settings (
  id int PRIMARY KEY CHECK (id = 1),
  mode text NOT NULL CHECK (mode IN ('off', 'manual', 'razorpay')),
  switched_on_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The usage month a counted answer was counted in, so "not helpful" can take it off again, and whether that
-- refund is in effect. The index keeps deleting a usage month (ON DELETE SET NULL) from scanning every question.
ALTER TABLE questions ADD COLUMN IF NOT EXISTS usage_month_id bigint REFERENCES usage_months(id) ON DELETE SET NULL;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS refunded boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS questions_usage_month_idx ON questions (usage_month_id) WHERE usage_month_id IS NOT NULL;

-- Text pages: a file's characters ÷ 3,000, rounded up. Set when a file is read (ingest/pipeline.ts) and
-- backfilled here from the chunks, which tile each file's text without overlap.
ALTER TABLE files ADD COLUMN IF NOT EXISTS text_chars bigint NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN IF NOT EXISTS text_pages int GENERATED ALWAYS AS (((text_chars + 2999) / 3000)::int) STORED;
UPDATE files f SET text_chars = c.chars
FROM (SELECT file_id, sum(length(text))::bigint AS chars FROM chunks GROUP BY file_id) c
WHERE c.file_id = f.id AND f.text_chars = 0;
