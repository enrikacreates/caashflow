-- Adjustments can come off the top: taken from gross before the deduction
-- percentages (e.g. Stripe processing fees)
ALTER TABLE public.period_adjustments ADD COLUMN IF NOT EXISTS off_top boolean NOT NULL DEFAULT false;
