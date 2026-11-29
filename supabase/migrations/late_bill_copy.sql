-- A bill marked Late (last month's) gets a fresh line for this month's bill, pinned !!.
-- late_copy_of links that fresh line back to the late one, so unticking can take it away.
alter table caashflow.period_expenses
  add column if not exists late_copy_of uuid references caashflow.period_expenses(id) on delete set null;
create index if not exists period_expenses_late_copy_of_idx on caashflow.period_expenses(late_copy_of);
