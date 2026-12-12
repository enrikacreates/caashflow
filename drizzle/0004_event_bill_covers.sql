-- A monthly bill paid from an event budget: the bill_payments row that closes the
-- monthly line remembers which event line paid it, so unchecking Paid reopens it.
ALTER TABLE public.bill_payments ADD COLUMN IF NOT EXISTS source_expense_id uuid;
CREATE INDEX IF NOT EXISTS idx_bill_payments_source_expense ON public.bill_payments (source_expense_id) WHERE source_expense_id IS NOT NULL;

-- An event line that pays a monthly bill names which monthly line it pays
-- (covers_expense_id), or cover_skip = true for "event only". Neither set = no cover.
ALTER TABLE public.period_expenses ADD COLUMN IF NOT EXISTS covers_expense_id uuid;
ALTER TABLE public.period_expenses ADD COLUMN IF NOT EXISTS cover_skip boolean NOT NULL DEFAULT false;
