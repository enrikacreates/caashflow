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

-- Lean mode (default): COGS and Overhead both come out before net deductions, so
-- taxes are set aside on what's actually earned and the rest stays with the work.
-- Profit First: only COGS does; overhead is paid from what's left (over-save for tax).
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS business_mode text NOT NULL DEFAULT 'lean';
DO $$ BEGIN
  ALTER TABLE public.settings ADD CONSTRAINT settings_business_mode_check CHECK (business_mode IN ('lean', 'profit_first'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
