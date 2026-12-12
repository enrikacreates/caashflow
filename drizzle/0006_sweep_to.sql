-- The broom: where "$X left" sweeps to with one tap. A deduction key, or 'ask'
-- to pick each time. Swept dollars live in a session's deduction_overrides as
-- <key>_extra, on top of the deduction's % or $ (not carried to new sessions).
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS sweep_to text NOT NULL DEFAULT 'savings';
DO $$ BEGIN
  ALTER TABLE public.settings ADD CONSTRAINT settings_sweep_to_check CHECK (sweep_to IN ('ask', 'tithe', 'savings', 'tax', 'profit', 'fun_money'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
