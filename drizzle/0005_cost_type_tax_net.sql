-- Business costs: 'cogs' (a client project's direct costs) comes out before
-- net-basis deductions; 'overhead' (ongoing costs to run the business) is a tag
-- with a year-to-date total and doesn't change the math. NULL = household bill.
ALTER TABLE public.base_budget_items ADD COLUMN IF NOT EXISTS cost_type text;
ALTER TABLE public.period_expenses ADD COLUMN IF NOT EXISTS cost_type text;
DO $$ BEGIN
  ALTER TABLE public.base_budget_items ADD CONSTRAINT base_budget_items_cost_type_check CHECK (cost_type IN ('cogs', 'overhead'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.period_expenses ADD CONSTRAINT period_expenses_cost_type_check CHECK (cost_type IN ('cogs', 'overhead'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Tax moves to net, so COGS lowers it. With tax the only gross deduction, net
-- equals after-fees, so open budgets' numbers don't move. Completed budgets were
-- pinned to Top on every deduction in 0003 and keep their math.
UPDATE public.settings SET deduction_top = array_remove(deduction_top, 'tax');
ALTER TABLE public.settings ALTER COLUMN deduction_top SET DEFAULT '{}';
