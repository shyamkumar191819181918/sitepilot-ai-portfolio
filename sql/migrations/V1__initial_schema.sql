-- SitePilot AI — Clean-Room PostgreSQL 18 Schema (V1)
-- Migration owner: sitepilot_owner (Flyway)

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Profiles (Firebase UID is the authoritative identity)
-- ---------------------------------------------------------------------------
CREATE TABLE profiles (
  uid text PRIMARY KEY CHECK (length(trim(uid)) > 0 AND length(uid) <= 128),
  display_name text NOT NULL CHECK (length(trim(display_name)) > 0 AND length(display_name) <= 120),
  email text CHECK (email IS NULL OR length(email) <= 320),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Sites (soft-archived; archived canonical URLs remain reserved)
-- ---------------------------------------------------------------------------
CREATE TABLE sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL REFERENCES profiles(uid) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 120),
  canonical_url text NOT NULL CHECK (length(canonical_url) BETWEEN 8 AND 2048),
  canonical_origin text NOT NULL CHECK (length(canonical_origin) BETWEEN 8 AND 512),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT sites_owner_canonical_url_uniq UNIQUE (owner_uid, canonical_url),
  CONSTRAINT sites_id_owner_uniq UNIQUE (id, owner_uid)
);

CREATE INDEX idx_sites_owner_active ON sites (owner_uid, created_at DESC) WHERE archived_at IS NULL;

CREATE TRIGGER trg_sites_updated_at
  BEFORE UPDATE ON sites
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Scans (composite FK enforces site ownership at DB layer)
-- ---------------------------------------------------------------------------
CREATE TABLE scans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL,
  owner_uid text NOT NULL,
  submitted_url text NOT NULL CHECK (length(submitted_url) BETWEEN 8 AND 2048),
  device_profile text NOT NULL CHECK (device_profile IN ('mobile', 'desktop')),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  scanner_version text NOT NULL DEFAULT 'pagespeed-v5' CHECK (length(scanner_version) <= 64),
  rescan_of_scan_id uuid,
  idempotency_key text CHECK (idempotency_key IS NULL OR (length(idempotency_key) BETWEEN 8 AND 128)),
  started_at timestamptz,
  completed_at timestamptz,
  failure_code text CHECK (failure_code IS NULL OR length(failure_code) <= 64),
  safe_failure_message text CHECK (safe_failure_message IS NULL OR length(safe_failure_message) <= 500),
  raw_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scans_site_owner_fk FOREIGN KEY (site_id, owner_uid)
    REFERENCES sites(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT scans_id_owner_uniq UNIQUE (id, owner_uid),
  CONSTRAINT scans_rescan_owner_fk FOREIGN KEY (rescan_of_scan_id, owner_uid)
    REFERENCES scans(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT scans_terminal_timestamp_chk CHECK (
    (status IN ('completed', 'failed') AND completed_at IS NOT NULL)
    OR (status IN ('queued', 'running') AND completed_at IS NULL)
  )
);

CREATE UNIQUE INDEX idx_scans_owner_idempotency
  ON scans (owner_uid, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_scans_site_created ON scans (site_id, created_at DESC);
CREATE INDEX idx_scans_owner_created ON scans (owner_uid, created_at DESC);

CREATE TRIGGER trg_scans_updated_at
  BEFORE UPDATE ON scans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Scan results (4 audit categories per scan)
-- ---------------------------------------------------------------------------
CREATE TABLE scan_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_id uuid NOT NULL,
  owner_uid text NOT NULL,
  category text NOT NULL CHECK (category IN ('performance', 'seo', 'accessibility', 'best_practices')),
  score numeric(5,2) CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
  score_source text NOT NULL DEFAULT 'lighthouse_lab' CHECK (length(score_source) <= 64),
  score_mode text NOT NULL DEFAULT 'lab' CHECK (score_mode IN ('lab', 'field', 'hybrid')),
  metrics_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  raw_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scan_results_scan_owner_fk FOREIGN KEY (scan_id, owner_uid)
    REFERENCES scans(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT scan_results_scan_category_uniq UNIQUE (scan_id, category)
);

CREATE INDEX idx_scan_results_owner_scan ON scan_results (owner_uid, scan_id);

-- ---------------------------------------------------------------------------
-- 5. Findings (deterministic fingerprint prevents duplicates)
-- ---------------------------------------------------------------------------
CREATE TABLE findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_id uuid NOT NULL,
  owner_uid text NOT NULL,
  category text NOT NULL CHECK (category IN ('performance', 'seo', 'accessibility', 'best_practices')),
  source_engine text NOT NULL DEFAULT 'pagespeed_lighthouse' CHECK (length(source_engine) <= 64),
  rule_id text NOT NULL CHECK (length(trim(rule_id)) > 0 AND length(rule_id) <= 128),
  title text NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 300),
  description text NOT NULL CHECK (length(description) <= 4000),
  severity text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  priority integer NOT NULL CHECK (priority >= 1 AND priority <= 5),
  priority_reason text NOT NULL CHECK (length(priority_reason) <= 500),
  evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  affected_url text NOT NULL CHECK (length(affected_url) <= 2048),
  affected_element text CHECK (affected_element IS NULL OR length(affected_element) <= 1000),
  metric_value numeric(16,4),
  metric_unit text CHECK (metric_unit IS NULL OR length(metric_unit) <= 32),
  documentation_url text CHECK (documentation_url IS NULL OR length(documentation_url) <= 2048),
  recommended_action text NOT NULL CHECK (length(recommended_action) <= 2000),
  fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT findings_scan_owner_fk FOREIGN KEY (scan_id, owner_uid)
    REFERENCES scans(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT findings_scan_fingerprint_uniq UNIQUE (scan_id, fingerprint),
  CONSTRAINT findings_id_owner_uniq UNIQUE (id, owner_uid)
);

CREATE INDEX idx_findings_scan_severity ON findings (scan_id, severity, priority);
CREATE INDEX idx_findings_owner_created ON findings (owner_uid, created_at DESC);

-- ---------------------------------------------------------------------------
-- 6. Usage limits (one row per user per UTC day; atomic conditional upsert)
-- ---------------------------------------------------------------------------
CREATE TABLE usage_limits (
  owner_uid text NOT NULL REFERENCES profiles(uid) ON DELETE RESTRICT,
  period_date date NOT NULL,
  scan_count integer NOT NULL DEFAULT 0 CHECK (scan_count >= 0),
  ai_request_count integer NOT NULL DEFAULT 0 CHECK (ai_request_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_uid, period_date)
);

CREATE TRIGGER trg_usage_limits_updated_at
  BEFORE UPDATE ON usage_limits
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 7. Distributed burst rate-limit buckets (5 scan reqs / 60s across instances)
-- ---------------------------------------------------------------------------
CREATE TABLE rate_limit_buckets (
  bucket_key text NOT NULL CHECK (length(bucket_key) BETWEEN 3 AND 200),
  window_start timestamptz NOT NULL,
  owner_uid text NOT NULL REFERENCES profiles(uid) ON DELETE RESTRICT,
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bucket_key, window_start)
);

CREATE INDEX idx_rate_limit_expires ON rate_limit_buckets (expires_at);

CREATE TRIGGER trg_rate_limit_buckets_updated_at
  BEFORE UPDATE ON rate_limit_buckets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 8. AI explanations (Simple Mode & Developer Mode)
-- ---------------------------------------------------------------------------
CREATE TABLE ai_explanations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL,
  finding_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('simple', 'developer')),
  artifact_type text NOT NULL DEFAULT 'explanation' CHECK (artifact_type IN ('explanation', 'summary')),
  structured_output jsonb NOT NULL,
  model_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_explanations_finding_owner_fk FOREIGN KEY (finding_id, owner_uid)
    REFERENCES findings(id, owner_uid) ON DELETE RESTRICT
);

CREATE INDEX idx_ai_explanations_finding_mode ON ai_explanations (finding_id, mode, created_at DESC);

-- ---------------------------------------------------------------------------
-- 9. AI recommendations
-- ---------------------------------------------------------------------------
CREATE TABLE ai_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL,
  finding_id uuid NOT NULL,
  structured_recommendation jsonb NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  expected_impact text NOT NULL CHECK (length(expected_impact) <= 1000),
  complexity text NOT NULL CHECK (complexity IN ('low', 'medium', 'high')),
  validation_plan text NOT NULL CHECK (length(validation_plan) <= 2000),
  model_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_recommendations_finding_owner_fk FOREIGN KEY (finding_id, owner_uid)
    REFERENCES findings(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT ai_recommendations_id_owner_uniq UNIQUE (id, owner_uid)
);

CREATE INDEX idx_ai_recommendations_finding ON ai_recommendations (finding_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 10. GitHub App installations & connected repositories
-- ---------------------------------------------------------------------------
CREATE TABLE github_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL REFERENCES profiles(uid) ON DELETE RESTRICT,
  installation_id bigint NOT NULL CHECK (installation_id > 0),
  account_login text NOT NULL CHECK (length(account_login) BETWEEN 1 AND 120),
  account_type text NOT NULL DEFAULT 'User' CHECK (account_type IN ('User', 'Organization')),
  status text NOT NULL CHECK (status IN ('active', 'disconnected', 'suspended')),
  permissions_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  connected_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT github_installations_owner_install_uniq UNIQUE (owner_uid, installation_id),
  CONSTRAINT github_installations_id_owner_uniq UNIQUE (id, owner_uid)
);

CREATE TRIGGER trg_github_installations_updated_at
  BEFORE UPDATE ON github_installations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE github_repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL,
  installation_record_id uuid NOT NULL,
  github_repo_id bigint NOT NULL CHECK (github_repo_id > 0),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 3 AND 255),
  default_branch text NOT NULL DEFAULT 'main' CHECK (length(default_branch) BETWEEN 1 AND 255),
  is_private boolean NOT NULL DEFAULT false,
  is_selected boolean NOT NULL DEFAULT false,
  site_id uuid,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT github_repos_install_owner_fk FOREIGN KEY (installation_record_id, owner_uid)
    REFERENCES github_installations(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT github_repos_site_owner_fk FOREIGN KEY (site_id, owner_uid)
    REFERENCES sites(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT github_repos_owner_repo_uniq UNIQUE (owner_uid, github_repo_id),
  CONSTRAINT github_repos_id_owner_uniq UNIQUE (id, owner_uid)
);

CREATE INDEX idx_github_repos_owner_selected ON github_repositories (owner_uid, is_selected);

CREATE TRIGGER trg_github_repositories_updated_at
  BEFORE UPDATE ON github_repositories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 11. Fix proposals (human approval state kept separate from GitHub execution)
-- ---------------------------------------------------------------------------
CREATE TABLE fix_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL,
  finding_id uuid NOT NULL,
  recommendation_id uuid,
  repository_id uuid,
  base_commit_sha text CHECK (base_commit_sha IS NULL OR length(base_commit_sha) BETWEEN 7 AND 64),
  title text NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 240),
  problem text NOT NULL CHECK (length(problem) <= 4000),
  proposed_change text NOT NULL CHECK (length(proposed_change) <= 12000),
  expected_benefit text NOT NULL CHECK (length(expected_benefit) <= 2000),
  relevant_context text CHECK (relevant_context IS NULL OR length(relevant_context) <= 16000),
  risks text NOT NULL CHECK (length(risks) <= 2000),
  validation_plan text NOT NULL CHECK (length(validation_plan) <= 2000),
  target_files jsonb NOT NULL DEFAULT '[]'::jsonb,
  unified_diff text CHECK (unified_diff IS NULL OR length(unified_diff) <= 64000),
  content_hash text NOT NULL CHECK (length(content_hash) = 64),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  status text NOT NULL CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fix_proposals_finding_owner_fk FOREIGN KEY (finding_id, owner_uid)
    REFERENCES findings(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT fix_proposals_rec_owner_fk FOREIGN KEY (recommendation_id, owner_uid)
    REFERENCES ai_recommendations(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT fix_proposals_repo_owner_fk FOREIGN KEY (repository_id, owner_uid)
    REFERENCES github_repositories(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT fix_proposals_id_owner_uniq UNIQUE (id, owner_uid)
);

CREATE INDEX idx_fix_proposals_owner_status ON fix_proposals (owner_uid, status, updated_at DESC);
CREATE INDEX idx_fix_proposals_finding ON fix_proposals (finding_id, created_at DESC);

CREATE TRIGGER trg_fix_proposals_updated_at
  BEFORE UPDATE ON fix_proposals
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 12. Fix proposal review history (append-only audit log of approvals/rejections)
-- ---------------------------------------------------------------------------
CREATE TABLE fix_proposal_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid NOT NULL,
  owner_uid text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'REOPENED', 'SUPERSEDED')),
  comments text CHECK (comments IS NULL OR length(comments) <= 2000),
  approved_version integer NOT NULL CHECK (approved_version >= 1),
  approved_content_hash text NOT NULL CHECK (length(approved_content_hash) = 64),
  decided_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fix_reviews_proposal_owner_fk FOREIGN KEY (proposal_id, owner_uid)
    REFERENCES fix_proposals(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT fix_reviews_id_owner_uniq UNIQUE (id, owner_uid)
);

CREATE INDEX idx_fix_reviews_proposal ON fix_proposal_reviews (proposal_id, decided_at DESC);

-- ---------------------------------------------------------------------------
-- 13. GitHub execution records (auditable link between approval & PR)
-- ---------------------------------------------------------------------------
CREATE TABLE github_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid text NOT NULL,
  proposal_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  approval_review_id uuid NOT NULL,
  base_branch text NOT NULL CHECK (length(base_branch) BETWEEN 1 AND 255),
  base_commit_sha text NOT NULL CHECK (length(base_commit_sha) BETWEEN 7 AND 64),
  feature_branch text NOT NULL CHECK (length(feature_branch) BETWEEN 1 AND 255),
  diff_hash text NOT NULL CHECK (length(diff_hash) = 64),
  commit_sha text CHECK (commit_sha IS NULL OR length(commit_sha) BETWEEN 7 AND 64),
  pr_number integer CHECK (pr_number IS NULL OR pr_number > 0),
  pr_url text CHECK (pr_url IS NULL OR length(pr_url) <= 2048),
  execution_status text NOT NULL CHECK (execution_status IN ('pending', 'branch_created', 'committed', 'pr_opened', 'failed')),
  safe_failure_message text CHECK (safe_failure_message IS NULL OR length(safe_failure_message) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT github_exec_proposal_owner_fk FOREIGN KEY (proposal_id, owner_uid)
    REFERENCES fix_proposals(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT github_exec_repo_owner_fk FOREIGN KEY (repository_id, owner_uid)
    REFERENCES github_repositories(id, owner_uid) ON DELETE RESTRICT,
  CONSTRAINT github_exec_review_owner_fk FOREIGN KEY (approval_review_id, owner_uid)
    REFERENCES fix_proposal_reviews(id, owner_uid) ON DELETE RESTRICT
);

CREATE INDEX idx_github_exec_proposal ON github_executions (proposal_id, created_at DESC);

CREATE TRIGGER trg_github_executions_updated_at
  BEFORE UPDATE ON github_executions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
