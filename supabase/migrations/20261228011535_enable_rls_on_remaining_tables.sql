-- `IntegrationToken` and `HouseholdSplitShare` were created after the baseline RLS
-- rollout (0015) and never joined it, which left them the only two tables in the
-- schema that Supabase's Data API could expose to whatever its roles are granted.
-- One holds the credentials that authenticate integrations, the other decides how
-- much each member pays.
--
-- As in 0015 there are no policies on purpose: the application never uses the Data
-- API, so enabling RLS alone blocks direct access while the backend keeps working.
-- Enabling it twice is a no-op, so this replays safely.

ALTER TABLE public."IntegrationToken" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."HouseholdSplitShare" ENABLE ROW LEVEL SECURITY;
