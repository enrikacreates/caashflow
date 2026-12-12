export interface Team {
  id: string
  name: string
  created_at: string
  updated_at: string
}

export interface TeamMember {
  id: string
  team_id: string
  user_id: string
  role: 'owner' | 'member'
  email: string | null
  created_at: string
}

export interface TeamInvite {
  id: string
  team_id: string
  token: string
  invited_by: string
  status: 'pending' | 'accepted' | 'expired'
  created_at: string
  expires_at: string
}

export interface Settings {
  id: string
  team_id: string
  tithe_percentage: number
  savings_percentage: number
  tax_percentage: number
  profit_percentage: number
  fun_money_percentage: number
  monthly_expense_goal: number | null
  monthly_income_goal: number | null
  // Deductions taken off the top (after fees, before the rest), Profit First style
  deduction_top: DeductionKey[] | null
  /** lean: COGS + Overhead come out before net deductions. profit_first: only COGS */
  business_mode?: BusinessMode
  /** Where the broom sweeps "$X left": a deduction, or ask each time */
  sweep_to?: SweepTo
  // Account each deduction is set aside into — feeds the Account Transfers breakdown
  tithe_account: string | null
  savings_account: string | null
  tax_account: string | null
  profit_account: string | null
  fun_money_account: string | null
  // Finished months with no income, keyed YYYY-MM (see lib/stability.ts)
  income_month_answers: Record<string, 'not_tracked' | 'no_earnings'>
  house_rules_seeded: boolean
  updated_at: string
}

export interface BaseBudgetItem {
  id: string
  team_id: string
  name: string
  default_amount: number
  due_day: number | null
  account: string | null
  priority_category: string | null
  frequency: Frequency
  auto_pay: boolean
  pay_url: string | null
  notes: string | null
  tags: string[]
  debt_id: string | null
  savings_goal_id: string | null
  track_spending: boolean
  /** Business cost: 'cogs' comes out before net deductions; 'overhead' is a tag. null = household */
  cost_type?: CostType | null
  // Annual bills: month it's due (1-12), months of notice (null = the default), and
  // how many months to split it over, ending in the due month (null = pay in full)
  due_month: number | null
  remind_months: number | null
  split_months: number | null
  archived_at: string | null
  sort_order: number
  created_at: string
  updated_at: string
}

export interface BudgetPeriod {
  id: string
  team_id: string
  period_name: string
  period_month: string | null
  // 'monthly' = pay-period budget (default). 'event' = situational budget
  // (graduation party, vacation, trip) — isolated from dashboard/tithe/savings rollups.
  kind: PeriodKind
  // Event budgets only: opt in to tithe/savings/tax/profit/giving deductions and
  // account transfers (monthly budgets always deduct, so this is ignored for them).
  apply_deductions: boolean
  income_amount: number
  deduction_overrides: DeductionOverrides
  // Per-deduction "set aside / paid" checkmarks, keyed by tithe|savings|tax|profit|fun_money
  deduction_paid: Record<string, boolean>
  // Per-deduction "take as cash" flags (e.g. Giving), keyed the same way
  deduction_cash: Record<string, boolean>
  status: PeriodStatus
  completed_at: string | null
  created_at: string
  updated_at: string
}

export interface PeriodAdjustment {
  id: string
  team_id: string
  period_id: string
  session_id: string | null
  amount: number
  note: string | null
  /** Off the top: comes out of gross before the percentages (e.g. Stripe fees) */
  off_top: boolean
  sort_order: number
  created_at: string
  updated_at: string
}

export interface PeriodExpense {
  id: string
  period_id: string
  team_id: string
  base_item_id: string | null
  name: string
  default_amount: number
  due_day: number | null
  account: string | null
  priority_category: string | null
  frequency: Frequency
  auto_pay: boolean
  pay_url: string | null
  notes: string | null
  tags: string[]
  pay_now: boolean
  transferred: boolean
  paid: boolean
  cleared: boolean
  is_cash: boolean
  is_split: boolean
  is_complete: boolean
  is_overdue: boolean
  track_spending: boolean
  /** Business cost: 'cogs' comes out before net deductions; 'overhead' is a tag. null = household */
  cost_type?: CostType | null
  amount_override: number | null
  override_notes: string | null
  paid_amount: number
  debt_id: string | null
  savings_goal_id: string | null
  // Session whose income funded this bill; null = still in the month's unfunded pool
  // Set on this month's line when the bill was marked Late; points at last month's line
  late_copy_of?: string | null
  session_id: string | null
  // Paid without budgeted income behind it (see BillPayment); budget math skips these
  paid_outside: boolean
  /** Event lines only: the monthly bill line this pays, or cover_skip for "event only" */
  covers_expense_id?: string | null
  cover_skip?: boolean
  /** Event lines only: name of the monthly budget covers_expense_id sits in */
  cover_period_name?: string | null
  // !! priority: pinned to the top of this month's budget until the line is settled
  urgent: boolean
  // Which part of a split annual bill this line is (null otherwise)
  annual_part: number | null
  annual_parts: number | null
  sort_order: number
  created_at: string
  updated_at: string
  // Sub-payment rows when is_split is true (joined by getPeriodDetail)
  payments?: PeriodExpensePayment[]
  // Spend-ledger entries — actual spends logged against this line (joined by getPeriodDetail)
  adjustments?: PeriodExpenseAdjustment[]
}

export interface PeriodExpenseTransfer {
  id: string
  team_id: string
  period_id: string
  from_expense_id: string
  to_expense_id: string
  amount: number
  note: string | null
  created_at: string
}

export interface PeriodExpenseAdjustment {
  id: string
  team_id: string
  period_expense_id: string
  // Set when the spend is logged against a specific split installment (else null = whole-line)
  period_expense_payment_id: string | null
  amount: number
  note: string | null
  image_url: string | null
  spent_at: string
  sort_order: number
  created_at: string
  updated_at: string
}

export interface PeriodExpensePayment {
  id: string
  team_id: string
  period_expense_id: string
  // Session that funded this installment; null = unfunded
  session_id: string | null
  label: string | null
  amount: number
  due_day: number | null
  pay_now: boolean
  transferred: boolean
  paid: boolean
  cleared: boolean
  // Booked spend for this installment (sum of its spend-ledger entries); funds the draw-down
  paid_amount: number
  sort_order: number
  created_at: string
  updated_at: string
  // Spend-ledger entries logged against this installment (joined for tracked split lines)
  adjustments?: PeriodExpenseAdjustment[]
}

export interface Invoice {
  id: string
  team_id: string
  client_name: string
  project_name: string | null
  amount: number
  status: InvoiceStatus
  projected_date: string | null
  actual_received_date: string | null
  month: string | null
  budgeted: boolean
  created_at: string
  updated_at: string
  // Joined from period_linked_invoices → budget_periods (populated by getInvoices)
  period_linked_invoices?: Array<{
    period_id: string
    budget_periods: { id: string; period_name: string } | null
  }>
}

export interface PeriodLinkedInvoice {
  id: string
  period_id: string
  invoice_id: string
  is_done: boolean
}

export interface PeriodManualIncome {
  id: string
  period_id: string
  team_id: string
  description: string
  amount: number
  is_done: boolean
  // When true, kept out of income reports/charts (e.g. gifts, paybacks)
  exclude_from_reports: boolean
  session_id: string | null
  income_type: IncomeType
  // Deductions this income skips (e.g. a birthday gift skips tax)
  skip_deductions: DeductionKey[]
  created_at: string
}

export interface PeriodDeductionContribution {
  id: string
  team_id: string
  period_id: string
  source_kind: 'manual' | 'invoice'
  source_id: string
  source_label: string | null
  income_amount: number
  tithe: number
  savings: number
  tax: number
  profit: number
  fun_money: number
  created_at: string
}

export interface BudgetRequest {
  id: string
  team_id: string
  name: string
  amount: number
  priority_category: string
  status: RequestStatus
  tags: string[]
  notes: string | null
  requested_for: string | null
  image_url: string | null
  url: string | null
  /** Set aside without deleting; Got it items count as archived too */
  archived_at: string | null
  created_at: string
  updated_at: string
}

export interface Account {
  id: string
  team_id: string
  name: string
  sort_order: number
  created_at: string
  updated_at: string
}

export interface PriorityCategoryRecord {
  id: string
  team_id: string
  name: string
  color_key: string
  sort_order: number
  created_at: string
  updated_at: string
}

export interface Debt {
  id: string
  team_id: string
  name: string
  original_balance: number
  current_balance: number
  interest_rate: number | null
  minimum_payment: number | null
  due_day: number | null
  notes: string | null
  is_paid_off: boolean
  paid_off_at: string | null
  sort_order: number
  created_at: string
  updated_at: string
}

export interface SavingsGoal {
  id: string
  team_id: string
  name: string
  goal_type: 'purchase' | 'fund'
  target_amount: number
  current_amount: number
  monthly_contribution: number | null
  target_date: string | null
  notes: string | null
  is_achieved: boolean
  achieved_at: string | null
  sort_order: number
  created_at: string
  updated_at: string
}

export interface SavingsGoalAdjustment {
  id: string
  team_id: string
  savings_goal_id: string
  amount: number
  note: string | null
  created_at: string
}

export interface PeriodSavingsAllocation {
  id: string
  period_id: string
  team_id: string
  savings_goal_id: string
  amount: number
  contributed: number
  created_at: string
  updated_at: string
}

/** A bill paid outside a budget: on its budget line, or waiting for that month's budget. */
export interface BillPayment {
  id: string
  team_id: string
  expense_id: string | null
  base_item_id: string | null
  name: string
  amount: number
  account: string | null
  paid_on: string
  for_month: string | null
  note: string | null
  created_at: string
  /** Set when an event budget's line paid this monthly bill */
  source_expense_id?: string | null
}

export type DeductionKey = 'tithe' | 'savings' | 'tax' | 'profit' | 'fun_money'

// Preset for an income item: paycheck takes every deduction; gift/refund skip them
export type IncomeType = 'paycheck' | 'gift' | 'refund'

/**
 * One budgeting sitting within a month — whatever money landed (one check, two,
 * a gift). Tabs on the budget page; labelled "Aug 15: S2" or "Aug 15: <name>".
 * The newest session (highest seq) is where newly funded bills go.
 */
export interface BudgetSession {
  id: string
  team_id: string
  period_id: string
  seq: number
  name: string | null
  session_date: string
  deduction_overrides: DeductionOverrides
  deduction_paid: Record<string, boolean>
  deduction_cash: Record<string, boolean>
  created_at: string
  updated_at: string
}

export interface DeductionOverrides {
  tithe_percentage?: number
  savings_percentage?: number
  tax_percentage?: number
  profit_percentage?: number
  fun_money_percentage?: number
  // Dollar-amount overrides (used when % | $ toggle is set to $)
  tithe_amount?: number
  savings_amount?: number
  tax_amount?: number
  profit_amount?: number
  fun_money_amount?: number
  // Basis: 1 = taken from gross (off the top), 0 = from net. Unset = default
  // (tax off the top, the rest from net)
  tithe_gross?: number
  savings_gross?: number
  tax_gross?: number
  profit_gross?: number
  fun_money_gross?: number
  // Leftover swept in with the broom, on top of the % or $ (this session only)
  tithe_extra?: number
  savings_extra?: number
  tax_extra?: number
  profit_extra?: number
  fun_money_extra?: number
}

export interface UserProfile {
  id: string
  user_id: string
  display_name: string | null
  avatar_url: string | null
  created_at: string
  updated_at: string
}

export type Frequency = 'Monthly' | 'Weekly' | 'Annually' | 'One-Time'
export type PeriodStatus = 'active' | 'complete'
export type PeriodKind = 'monthly' | 'event'

export type CostType = 'cogs' | 'overhead'

export type BusinessMode = 'lean' | 'profit_first'

export type SweepTo = 'ask' | DeductionKey
export type InvoiceStatus = 'projected' | 'sent' | 'received'
export type RequestStatus = 'requested' | 'approved' | 'purchased' | 'obtained'

export const FREQUENCIES: Frequency[] = ['Monthly', 'Weekly', 'Annually', 'One-Time']

export interface HouseRule {
  id: string
  team_id: string
  text: string
  sort_order: number
  created_at: string
  updated_at: string
}
