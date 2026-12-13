import type { Settings, DeductionOverrides, DeductionKey, PeriodExpense, PeriodSavingsAllocation, BaseBudgetItem } from './types'
import { getOwedAmount } from './utils'

export function getEffectivePercentage(
  overrides: DeductionOverrides | null | undefined,
  settings: Settings,
  key: keyof DeductionOverrides
): number {
  const override = overrides?.[key]
  if (override !== null && override !== undefined) return override
  const settingsKey = key as keyof Settings
  return settings[settingsKey] as number
}

export type DeductionMode = '%' | '$'

export interface EffectiveDeduction {
  amount: number
  mode: DeductionMode
  value: number // the raw input value (percentage or dollar amount)
  percentage: number // always the effective percentage for display
  /** Leftover swept in with the broom, already included in amount */
  extra?: number
}

/**
 * Resolve a single deduction. Dollar-amount override takes precedence over
 * percentage override, which takes precedence over the household settings default.
 */
export function getEffectiveDeduction(
  income: number,
  overrides: DeductionOverrides | null | undefined,
  settings: Settings,
  percentKey: keyof DeductionOverrides,
  amountKey: keyof DeductionOverrides
): EffectiveDeduction {
  // 1. Check for dollar-amount override first.
  //    A fixed $ deduction only applies when there's income to take it from — with
  //    no active income (e.g. after a settle & reset) it's $0, not the standing override.
  const dollarOverride = overrides?.[amountKey]
  if (dollarOverride !== null && dollarOverride !== undefined) {
    return {
      amount: income > 0 ? dollarOverride : 0,
      mode: '$',
      value: dollarOverride,
      percentage: income > 0 ? (dollarOverride / income) * 100 : 0,
    }
  }

  // 2. Check percentage override, then fall back to settings
  const pct = getEffectivePercentage(overrides, settings, percentKey)
  return {
    amount: income * (pct / 100),
    mode: '%',
    value: pct,
    percentage: pct,
  }
}

export const DEDUCTION_KEYS: readonly DeductionKey[] = ['tithe', 'savings', 'tax', 'profit', 'fun_money']

/**
 * Per-deduction income base: each deduction is taken only from the income items
 * that don't skip it (a gift can skip tax but still be tithed).
 */
export function getDeductionBases(
  items: { amount: number; skip_deductions?: DeductionKey[] | null }[]
): Record<DeductionKey, number> {
  const bases = { tithe: 0, savings: 0, tax: 0, profit: 0, fun_money: 0 }
  for (const item of items) {
    const skip = new Set(item.skip_deductions ?? [])
    for (const key of DEDUCTION_KEYS) if (!skip.has(key)) bases[key] += item.amount
  }
  return bases
}

/**
 * The business part of each deduction's base. Business income is income that pays
 * tax (Business on the income line); Personal income skips tax. Business costs
 * (COGS, Overhead) come out of this part only, never out of personal income.
 */
export function getBusinessBases(
  items: { amount: number; skip_deductions?: DeductionKey[] | null }[]
): Record<DeductionKey, number> {
  return getDeductionBases(items.filter((i) => !(i.skip_deductions ?? []).includes('tax')))
}

/** Deductions that come off the top (after fees, before the rest) unless toggled otherwise. */
export const GROSS_BY_DEFAULT: readonly DeductionKey[] = []

/** Override key holding a deduction's basis: 1 = gross (off the top), 0 = net. */
export const basisKey = (key: DeductionKey) => `${key}_gross` as keyof DeductionOverrides

/**
 * Is this deduction taken off the top (after fees, before the Net ones)?
 * A budget's own toggle wins, then the team default in Settings, then tax-only.
 */
export function isGrossBasis(key: DeductionKey, overrides?: DeductionOverrides | null, settings?: Pick<Settings, 'deduction_top'> | null): boolean {
  const v = overrides?.[basisKey(key)]
  if (v === 0 || v === 1) return v === 1
  if (settings?.deduction_top) return settings.deduction_top.includes(key)
  return GROSS_BY_DEFAULT.includes(key)
}

/**
 * `income` is the gross; `bases` (optional) narrows what each deduction is taken
 * from. Without bases every deduction applies to the full income.
 *
 * Profit First order, three steps:
 *   1. Fees: `offTopAdjustment` (signed; Stripe processing etc. are negative)
 *      comes out of gross first. What's left is "after fees".
 *   2. Off the top: top-basis deductions (tax by default) are taken from after fees.
 *      What's left is net.
 *   3. Business costs funded from this session come out next: COGS always,
 *      Overhead in Lean mode (`cogs`, `overhead`).
 *   4. Net-basis deductions (everything by default, tax included) are taken
 *      from what's left. COGS isn't a deduction: it stays a bill paid from To Budget.
 * Each income item's base (skip_deductions) is scaled down by the same ratio.
 */
export function calculateDeductions(
  income: number,
  settings: Settings,
  overrides?: DeductionOverrides | null,
  bases?: Partial<Record<DeductionKey, number>>,
  offTopAdjustment = 0,
  cogs = 0,
  overhead = 0,
  /** From getBusinessBases: lets business costs come out of business income only */
  businessBases?: Partial<Record<DeductionKey, number>>
) {
  const grossBase = (key: DeductionKey) => bases?.[key] ?? income
  const resolve = (key: DeductionKey, base: number) =>
    getEffectiveDeduction(base, overrides, settings, `${key}_percentage` as keyof DeductionOverrides, `${key}_amount` as keyof DeductionOverrides)

  const afterFees = income + offTopAdjustment
  const feeRatio = income > 0 ? Math.max(0, afterFees) / income : 0
  const gross: Partial<Record<DeductionKey, EffectiveDeduction>> = {}
  for (const key of DEDUCTION_KEYS) if (isGrossBasis(key, overrides, settings)) gross[key] = resolve(key, grossBase(key) * feeRatio)
  const offTopDeductions = Object.values(gross).reduce((s, d) => s + (d?.amount ?? 0), 0)

  // Business costs come out after gross deductions and before net ones, so they
  // lower whatever is set to net (tax by default). COGS always; Overhead in Lean
  // mode only (callers pass 0 in Profit First).
  const cogsOut = Math.max(0, cogs)
  const overheadOut = Math.max(0, overhead)
  const net = afterFees - offTopDeductions - cogsOut - overheadOut
  const ratio = income > 0 ? Math.max(0, net) / income : 0
  // With business bases: fees and off-the-top deductions shrink every income alike,
  // then business costs come out of business income alone, so tax is figured on
  // business income minus business costs and personal income never carries them.
  const keep = afterFees > 0 ? Math.max(0, afterFees - offTopDeductions) / afterFees : 0
  const scaled = feeRatio * keep
  const businessIn = (businessBases?.tax ?? 0) * scaled
  const businessRatio = businessIn > 0 ? Math.max(0, businessIn - cogsOut - overheadOut) / businessIn : 0
  const netBase = (key: DeductionKey) => {
    if (!businessBases) return grossBase(key) * ratio
    const biz = Math.min(businessBases[key] ?? 0, grossBase(key))
    return (grossBase(key) - biz) * scaled + biz * scaled * businessRatio
  }
  const all = {} as Record<DeductionKey, EffectiveDeduction>
  for (const key of DEDUCTION_KEYS) all[key] = gross[key] ?? resolve(key, netBase(key))
  // Broom: leftover swept into a deduction rides on top of its % or $
  for (const key of DEDUCTION_KEYS) {
    const extra = Number(overrides?.[`${key}_extra` as keyof DeductionOverrides]) || 0
    if (extra > 0 && income > 0) all[key] = { ...all[key], amount: all[key].amount + extra, extra }
  }

  const titheD = all.tithe
  const savingsD = all.savings
  const taxD = all.tax
  const profitD = all.profit
  const funMoneyD = all.fun_money

  const tithe = titheD.amount
  const savings = savingsD.amount
  const taxes = taxD.amount
  const profit = profitD.amount
  const funMoney = funMoneyD.amount
  const total = tithe + savings + taxes + profit + funMoney

  return {
    tithe,
    savings,
    taxes,
    profit,
    funMoney,
    total,
    /** Gross minus fees */
    afterFees,
    /** After fees minus off-the-top deductions (tax by default) */
    net,
    offTopAdjustment,
    offTopDeductions,
    /** COGS taken out before net deductions (still paid from To Budget as a bill) */
    cogs: cogsOut,
    /** Overhead taken out before net deductions (Lean mode) */
    overhead: overheadOut,
    incomeAfterDeductions: income + offTopAdjustment - total,
    percentages: {
      titheP: titheD.percentage,
      savingsP: savingsD.percentage,
      taxP: taxD.percentage,
      profitP: profitD.percentage,
      funMoneyP: funMoneyD.percentage,
    },
    details: { titheD, savingsD, taxD, profitD, funMoneyD },
  }
}

export function calculateAllocationTotals(allocations: PeriodSavingsAllocation[]) {
  const totalAllocated = allocations.reduce((sum, a) => sum + a.amount, 0)
  const totalContributed = allocations.reduce((sum, a) => sum + a.contributed, 0)
  const hasPendingDeltas = allocations.some((a) => a.amount !== a.contributed)
  return { totalAllocated, totalContributed, hasPendingDeltas }
}

/**
 * Booked spend on a line ("spent so far" for the draw-down readout).
 *   Split  → sum of paid sub-payments
 *   Single → paid_amount, the cached booked total (grows as spends are logged;
 *            topped up to the funded amount once the line clears)
 */
export function getSpentSoFar(expense: PeriodExpense): number {
  if (expense.is_split) {
    // Each installment: full amount once paid/cleared, else its booked draw-down (paid_amount)
    return (expense.payments ?? [])
      .reduce((sum, p) => sum + (p.paid ? p.amount : (p.paid_amount ?? 0)), 0)
  }
  return expense.paid_amount ?? 0
}

/**
 * What's left to spend on a line: funded amount minus booked spend.
 * Can go negative when overspent (caller decides whether to clamp for display).
 */
export function getRemainingToSpend(expense: PeriodExpense): number {
  return getOwedAmount(expense) - getSpentSoFar(expense)
}

/** How much of an expense counts as paid in the roundup — same as booked spend. */
export function getPaidSoFar(expense: PeriodExpense): number {
  return getSpentSoFar(expense)
}

/** Whether an expense is fully settled (handles split + single). */
export function isFullyPaid(expense: PeriodExpense): boolean {
  if (expense.is_split) {
    const payments = expense.payments ?? []
    return payments.length > 0 && getPaidSoFar(expense) >= getOwedAmount(expense)
  }
  return expense.paid
}

/**
 * The amount an expense commits to the budget this period — the "Pay" decision.
 *   Split  → sum of sub-payments whose Pay box is checked
 *   Single → the full owed amount when Pay is checked, else 0
 * Independent of "paid": paying is bookkeeping, scheduling (Pay) is what budgets.
 */
export function getBudgetedAmount(expense: PeriodExpense): number {
  if (expense.is_complete) return 0 // settled (via Clear) — out of the live balance
  if (expense.is_split) {
    return (expense.payments ?? [])
      .filter((p) => p.pay_now)
      .reduce((sum, p) => sum + p.amount, 0)
  }
  return expense.pay_now ? getOwedAmount(expense) : 0
}

/** Total committed against this period's income (zero-based budgeting). */
export function calculatePayNowTotal(expenses: PeriodExpense[]): number {
  return expenses.reduce((sum, e) => sum + getBudgetedAmount(e), 0)
}

/** Period-level rollup: what's budgeted, what's actually been paid (informational), and how many bills are scheduled. */
export function calculatePeriodPaymentSummary(expenses: PeriodExpense[]) {
  const budgeted = expenses.reduce((sum, e) => sum + getBudgetedAmount(e), 0)
  const paid = expenses.reduce((sum, e) => sum + getPaidSoFar(e), 0)
  const scheduledBills = expenses.filter((e) => getBudgetedAmount(e) > 0).length
  return { budgeted, paid, scheduledBills }
}

export interface AccountAllocation {
  account: string | null
  amount: number
}

export function calculateAccountBreakdown(
  expenses: PeriodExpense[],
  extraAllocations: AccountAllocation[] = []
): Record<string, number> {
  const breakdown: Record<string, number> = {}
  expenses.forEach((e) => {
    const amount = getBudgetedAmount(e)
    if (amount <= 0) return
    const account = e.account || 'Unknown'
    breakdown[account] = (breakdown[account] || 0) + amount
  })
  // Fold in deductions (or any other allocation) that are assigned to an account
  extraAllocations.forEach(({ account, amount }) => {
    if (!account || amount <= 0) return
    breakdown[account] = (breakdown[account] || 0) + amount
  })
  return breakdown
}

export interface AccountTransferDetail {
  /** Live amount still sitting against this account (uncleared pay-now + deductions). */
  remaining: number
  /** Zero-based starting amount — everything committed incl. items already cleared. */
  original: number
  /** Uncleared expense portion only — used to decide whether to show the "started" note. */
  expenseRemaining: number
}

/**
 * Per-account transfer figures. `remaining` draws down as expenses clear;
 * `original` is the zero-based starting amount (kept for reference until the
 * account's expenses are all cleared). Deductions count toward both and don't draw down.
 */
export function calculateAccountTransferDetail(
  expenses: PeriodExpense[],
  extraAllocations: AccountAllocation[] = []
): Record<string, AccountTransferDetail> {
  const out: Record<string, AccountTransferDetail> = {}
  const slot = (a: string) => (out[a] ??= { remaining: 0, original: 0, expenseRemaining: 0 })

  expenses.forEach((e) => {
    const account = e.account || 'Unknown'
    const remaining = getBudgetedAmount(e) // 0 once cleared (is_complete)
    // Committed toward the transfer — counts cleared items at their owed amount.
    const committed = e.is_complete ? getOwedAmount(e) : remaining
    if (committed <= 0 && remaining <= 0) return
    const s = slot(account)
    s.remaining += remaining
    s.original += committed
    s.expenseRemaining += remaining
  })

  extraAllocations.forEach(({ account, amount }) => {
    if (!account || amount <= 0) return
    const s = slot(account)
    s.remaining += amount
    s.original += amount
  })

  return out
}

/** Map each deduction to the account it's set aside into (from settings). */
export function getDeductionAccountAllocations(
  deductions: ReturnType<typeof calculateDeductions>,
  settings: Settings
): AccountAllocation[] {
  return [
    { account: settings.tithe_account, amount: deductions.tithe },
    { account: settings.savings_account, amount: deductions.savings },
    { account: settings.tax_account, amount: deductions.taxes },
    { account: settings.profit_account, amount: deductions.profit },
    { account: settings.fun_money_account, amount: deductions.funMoney },
  ]
}

/**
 * Normalize all base budget items to a monthly equivalent.
 *   Monthly  → as-is
 *   Weekly   → × (52 / 12)
 *   Annually → ÷ 12
 *   One-Time → excluded (not recurring)
 */
export function calculateMonthlyEquivalent(items: BaseBudgetItem[]): number {
  return items.reduce((sum, item) => {
    switch (item.frequency) {
      case 'Monthly':  return sum + item.default_amount
      case 'Weekly':   return sum + item.default_amount * (52 / 12)
      case 'Annually': return sum + item.default_amount / 12
      case 'One-Time': return sum
      default:         return sum
    }
  }, 0)
}

export function getNext6Months(): string[] {
  const months: string[] = []
  const today = new Date()
  for (let i = 0; i < 6; i++) {
    const date = new Date(today.getFullYear(), today.getMonth() + i)
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    months.push(`${year}-${month}`)
  }
  return months
}

/**
 * Business costs funded from a session: whole lines funded from it, plus split
 * installments funded from it. Paid-outside lines don't count (no session money).
 * Overhead only counts in Lean mode; Profit First pays it from what's left.
 */
export function businessCostsForSession(
  expenses: PeriodExpense[],
  sessionId: string,
  settings: Pick<Settings, 'business_mode'>
): { cogs: number; overhead: number } {
  const totals = { cogs: 0, overhead: 0 }
  for (const e of expenses) {
    if (!e.cost_type || e.paid_outside) continue
    let amt = 0
    if (e.is_split) {
      for (const p of e.payments ?? []) if (p.session_id === sessionId) amt += Number(p.amount) || 0
    } else if (e.session_id === sessionId) {
      amt = getOwedAmount(e)
    }
    totals[e.cost_type] += amt
  }
  const round = (n: number) => Math.round(n * 100) / 100
  return {
    cogs: round(totals.cogs),
    overhead: (settings.business_mode ?? 'lean') === 'lean' ? round(totals.overhead) : 0,
  }
}

/**
 * An event's monthly (baseline) bill is "in use" once it was added with Add a monthly
 * bill, or is checked Pay, funded, paid or settled. Untouched bills an event inherited
 * from its monthly days stay out of its totals and stay collapsed.
 */
export function isEventBillInUse(e: PeriodExpense): boolean {
  return e.base_item_id !== null && (
    !!e.covers_expense_id || !!e.cover_skip || e.pay_now || e.paid || e.cleared || e.is_complete || !!e.session_id
  )
}

/** What an event budget's totals count: its own lines plus monthly bills in use. Monthly budgets count everything. */
export function rollupForPeriod(kind: string | null | undefined, expenses: PeriodExpense[]): PeriodExpense[] {
  return kind === 'event' ? expenses.filter((e) => e.base_item_id === null || isEventBillInUse(e)) : expenses
}
