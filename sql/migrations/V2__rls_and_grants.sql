-- SitePilot AI — Row-Level Security & Least-Privilege Runtime Grants (V2)
-- Every owner-owned table enforces transaction-local verified UID via:
--   SELECT set_config('app.current_user_uid', $1, true);

-- Enable & force RLS on all tables
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE sites FORCE ROW LEVEL SECURITY;

ALTER TABLE scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE scans FORCE ROW LEVEL SECURITY;

ALTER TABLE scan_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE scan_results FORCE ROW LEVEL SECURITY;

ALTER TABLE findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE findings FORCE ROW LEVEL SECURITY;

ALTER TABLE usage_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_limits FORCE ROW LEVEL SECURITY;

ALTER TABLE rate_limit_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit_buckets FORCE ROW LEVEL SECURITY;

ALTER TABLE ai_explanations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_explanations FORCE ROW LEVEL SECURITY;

ALTER TABLE ai_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_recommendations FORCE ROW LEVEL SECURITY;

ALTER TABLE github_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_installations FORCE ROW LEVEL SECURITY;

ALTER TABLE github_repositories ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_repositories FORCE ROW LEVEL SECURITY;

ALTER TABLE fix_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE fix_proposals FORCE ROW LEVEL SECURITY;

ALTER TABLE fix_proposal_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE fix_proposal_reviews FORCE ROW LEVEL SECURITY;

ALTER TABLE github_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_executions FORCE ROW LEVEL SECURITY;

-- Policies (deny-by-default when app.current_user_uid is unset or empty)
CREATE POLICY profiles_owner_policy ON profiles
  USING (uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY sites_owner_policy ON sites
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY scans_owner_policy ON scans
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY scan_results_owner_policy ON scan_results
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY findings_owner_policy ON findings
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY usage_limits_owner_policy ON usage_limits
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY rate_limit_buckets_owner_policy ON rate_limit_buckets
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY ai_explanations_owner_policy ON ai_explanations
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY ai_recommendations_owner_policy ON ai_recommendations
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY github_installations_owner_policy ON github_installations
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY github_repositories_owner_policy ON github_repositories
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY fix_proposals_owner_policy ON fix_proposals
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY fix_proposal_reviews_owner_policy ON fix_proposal_reviews
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

CREATE POLICY github_executions_owner_policy ON github_executions
  USING (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''))
  WITH CHECK (owner_uid = NULLIF(current_setting('app.current_user_uid', true), ''));

-- Least-privilege grants to sitepilot_app (if role exists)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sitepilot_app') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sitepilot_app;

    -- No DELETE granted on retained history tables (soft archival only).
    GRANT SELECT, INSERT, UPDATE ON
      profiles,
      sites,
      scans,
      usage_limits,
      github_installations,
      github_repositories,
      fix_proposals,
      github_executions
    TO sitepilot_app;

    -- Append-only history/evidence tables (no UPDATE or DELETE).
    GRANT SELECT, INSERT ON
      scan_results,
      findings,
      ai_explanations,
      ai_recommendations,
      fix_proposal_reviews
    TO sitepilot_app;

    -- Distributed rate-limit buckets allow cleanup of expired buckets by owner.
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      rate_limit_buckets
    TO sitepilot_app;
  END IF;
END
$$;
