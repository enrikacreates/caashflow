-- Connected apps: another of Enrika's apps (first: Go-Go Magic List) pairs once with a
-- short code, then sends planned spending into a budget with a long-lived key.
-- Only SHA-256 hashes of the code and the key are stored.
CREATE TABLE IF NOT EXISTS public.connected_apps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  app text NOT NULL,
  pair_code_hash text UNIQUE,
  pair_expires_at timestamptz,
  token_hash text UNIQUE,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  paired_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS connected_apps_team_idx ON public.connected_apps (team_id);

-- Planned spends: a spend entry can be planned (not spent yet). Planned entries never count
-- toward paid_amount; checking one off turns planned off and books it.
-- source/source_ref say where it came from (e.g. 'gogo' + 'item:<id>') so a re-send updates
-- the same entry instead of adding a duplicate.
ALTER TABLE public.period_expense_adjustments ADD COLUMN IF NOT EXISTS planned boolean NOT NULL DEFAULT false;
ALTER TABLE public.period_expense_adjustments ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE public.period_expense_adjustments ADD COLUMN IF NOT EXISTS source_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS period_expense_adjustments_source_ref_key
  ON public.period_expense_adjustments (period_expense_id, source, source_ref)
  WHERE source_ref IS NOT NULL;
