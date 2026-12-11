-- Profit First order: which deductions come off the top (after fees, before the
-- rest). Tax by default; the others come out of net.
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS deduction_top text[] DEFAULT '{tax}';

-- Keep history still: completed budgets keep the old math (every deduction taken
-- from gross) by pinning each deduction to Top on their sessions. With no fee
-- adjustments, Top on everything equals the old all-from-gross numbers.
UPDATE public.budget_sessions bs
SET deduction_overrides = '{"tithe_gross":1,"savings_gross":1,"tax_gross":1,"profit_gross":1,"fun_money_gross":1}'::jsonb
  || COALESCE(bs.deduction_overrides, '{}'::jsonb)
FROM public.budget_periods bp
WHERE bp.id = bs.period_id AND bp.status = 'complete';
