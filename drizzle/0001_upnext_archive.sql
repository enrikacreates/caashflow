-- UpNext items can be set aside without deleting them (Got it also tucks them away)
ALTER TABLE public.budget_requests ADD COLUMN IF NOT EXISTS archived_at timestamptz;
