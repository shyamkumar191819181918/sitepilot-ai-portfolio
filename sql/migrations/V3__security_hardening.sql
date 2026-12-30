-- SitePilot AI — Security Hardening Forward Migration (V3)
-- Never modifies V1 or V2. Addresses Findings F1–F4 and A1, A3, A4, A5, A7, A10.

-- ---------------------------------------------------------------------------
-- 1. GitHub OAuth one-time hashed state table (Finding 1)
-- ---------------------------------------------------------------------------
CREATE TABLE github_oauth_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL REFERENCES profiles(uid) ON DELETE RESTRICT,
  state_hash text NOT NULL UNIQUE CHECK (length(state_hash) = 64),
  purpose text NOT NULL CHECK (purpose IN ('install_connect', 'reconnect')),
  expected_installation_id bigint CHECK (expected_installation_id IS NULL OR expected_installation_id > 0),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_github_oauth_states_owner_exp
  ON github_oauth_states (owner_uid, expires_at DESC)
  WHERE consumed_at IS NULL;

ALTER TABLE github_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_oauth_states FORCE ROW LEVEL SECURITY;

CREATE POLICY github_oauth_states_owner_policy ON github_oauth_states
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

-- ---------------------------------------------------------------------------
-- 2. Immutable GitHub installation identity & global active/suspended reservation
-- ---------------------------------------------------------------------------
ALTER TABLE github_installations
  ADD COLUMN account_id bigint CHECK (account_id IS NULL OR account_id > 0),
  ADD COLUMN verified_github_user_id bigint CHECK (verified_github_user_id IS NULL OR verified_github_user_id > 0),
  ADD COLUMN app_id bigint CHECK (app_id IS NULL OR app_id > 0),
  ADD COLUMN suspended_at timestamptz;

-- Prevents two different SitePilot users from simultaneously claiming the same
-- active OR suspended installation. Suspended installations remain reserved.
CREATE UNIQUE INDEX idx_github_install_global_reserved
  ON github_installations (installation_id)
  WHERE status IN ('active', 'suspended');

-- ---------------------------------------------------------------------------
-- 3. Soft-removal tracking on connected repositories
-- ---------------------------------------------------------------------------
ALTER TABLE github_repositories
  ADD COLUMN removed_at timestamptz;

CREATE INDEX idx_github_repos_owner_active
  ON github_repositories (owner_uid, is_selected, full_name)
  WHERE removed_at IS NULL;

-- ---------------------------------------------------------------------------
-- 4. Webhook delivery deduplication table (isolated to sitepilot_webhook role)
-- ---------------------------------------------------------------------------
CREATE TABLE github_webhook_deliveries (
  delivery_id text PRIMARY KEY CHECK (length(trim(delivery_id)) BETWEEN 1 AND 128),
  event text NOT NULL CHECK (length(event) BETWEEN 1 AND 64),
  action text CHECK (action IS NULL OR length(action) <= 64),
  installation_id bigint CHECK (installation_id IS NULL OR installation_id > 0),
  received_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE github_webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_webhook_deliveries FORCE ROW LEVEL SECURITY;

-- Dedicated least-privilege policies for sitepilot_webhook (no broad access!)
CREATE POLICY github_webhook_deliveries_role_policy ON github_webhook_deliveries
  FOR ALL
  USING (current_user = 'sitepilot_webhook')
  WITH CHECK (current_user = 'sitepilot_webhook');

CREATE POLICY github_installations_webhook_select_policy ON github_installations
  FOR SELECT
  USING (
    current_user = 'sitepilot_webhook'
    AND installation_id = NULLIF(current_setting('app.webhook_installation_id', true), '')::bigint
  );

CREATE POLICY github_installations_webhook_update_policy ON github_installations
  FOR UPDATE
  USING (
    current_user = 'sitepilot_webhook'
    AND installation_id = NULLIF(current_setting('app.webhook_installation_id', true), '')::bigint
  )
  WITH CHECK (
    current_user = 'sitepilot_webhook'
    AND installation_id = NULLIF(current_setting('app.webhook_installation_id', true), '')::bigint
  );

CREATE POLICY github_repositories_webhook_policy ON github_repositories
  FOR ALL
  USING (
    current_user = 'sitepilot_webhook'
    AND EXISTS (
      SELECT 1 FROM github_installations gi
      WHERE gi.id = github_repositories.installation_record_id
        AND gi.installation_id = NULLIF(current_setting('app.webhook_installation_id', true), '')::bigint
    )
  )
  WITH CHECK (
    current_user = 'sitepilot_webhook'
    AND EXISTS (
      SELECT 1 FROM github_installations gi
      WHERE gi.id = github_repositories.installation_record_id
        AND gi.installation_id = NULLIF(current_setting('app.webhook_installation_id', true), '')::bigint
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Fix proposal integrity constraints (Findings 2 & 3)
-- ---------------------------------------------------------------------------
ALTER TABLE fix_proposals
  ADD CONSTRAINT fix_proposals_diff_requires_targets_chk CHECK (
    unified_diff IS NULL
    OR (
      jsonb_typeof(target_files) = 'array'
      AND jsonb_array_length(target_files) > 0
    )
  ),
  ADD CONSTRAINT fix_proposals_diff_requires_repo_sha_chk CHECK (
    unified_diff IS NULL
    OR (repository_id IS NOT NULL AND base_commit_sha IS NOT NULL)
  ),
  ADD CONSTRAINT fix_proposals_base_sha_full_chk CHECK (
    base_commit_sha IS NULL
    OR base_commit_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'
  );

-- ---------------------------------------------------------------------------
-- 6. Execution leases, abandoned status & single-PR partial unique indexes (Finding 4)
-- ---------------------------------------------------------------------------
ALTER TABLE github_executions
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN heartbeat_at timestamptz;

ALTER TABLE github_executions
  DROP CONSTRAINT IF EXISTS github_executions_execution_status_check;

ALTER TABLE github_executions
  ADD CONSTRAINT github_executions_execution_status_check CHECK (
    execution_status IN (
      'pending',
      'branch_created',
      'committed',
      'pr_opened',
      'failed',
      'abandoned'
    )
  );

CREATE UNIQUE INDEX idx_github_exec_active_proposal
  ON github_executions (proposal_id)
  WHERE execution_status IN ('pending', 'branch_created', 'committed');

CREATE UNIQUE INDEX idx_github_exec_single_pr_per_approval
  ON github_executions (approval_review_id)
  WHERE execution_status = 'pr_opened';

CREATE INDEX idx_github_exec_lease_expiry
  ON github_executions (lease_expires_at)
  WHERE execution_status IN ('pending', 'branch_created', 'committed');

-- ---------------------------------------------------------------------------
-- 7. Least-privilege grants
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_app') THEN
    GRANT SELECT, INSERT, UPDATE ON github_oauth_states TO sitepilot_app;
    -- sitepilot_app has ZERO access to github_webhook_deliveries
    REVOKE ALL ON github_webhook_deliveries FROM sitepilot_app;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_webhook') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sitepilot_webhook;
    GRANT SELECT, INSERT ON github_webhook_deliveries TO sitepilot_webhook;
    GRANT SELECT, UPDATE ON github_installations TO sitepilot_webhook;
    GRANT SELECT, INSERT, UPDATE ON github_repositories TO sitepilot_webhook;
  END IF;
END
$$;
