'use server'

import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { applyWaitingBillPayments } from '@/app/actions/period-expenses'
import { uncoverEventLines } from '@/lib/event-cover'
import { budgetLineFor } from '@/lib/annual'
import type { UpcomingBudget } from '@/lib/upcoming'
import type {
  Account,
  BaseBudgetItem,
  BillPayment,
  BudgetPeriod,
  BudgetSession,
  Invoice,
  PeriodAdjustment,
  PeriodExpense,
  PeriodExpenseTransfer,
  PeriodManualIncome,
  PeriodSavingsAllocation,
  SavingsGoal,
  Settings,
} from '@/lib/types'
import type { LinkedInvoiceRow } from '@/lib/sessions'

// ── Period CRUD ─────────────────────────────────────────────────────────────
// Period-level operations only. For expense/income/invoice actions within a
// period, see period-expenses.ts. For data export/import, see team.ts.

/** Manual income summed by "YYYY-MM" (a period's month), excluding rows flagged out of reports. Feeds the income chart. */
export async function getMonthlyManualIncome(): Promise<Record<string, number>> {
  const teamId = await getUserTeamId()

  const mi = schema.period_manual_income
  const bp = schema.budget_periods
  const data = await db
    .select({ amount: mi.amount, period_month: bp.period_month })
    .from(mi)
    .leftJoin(bp, eq(bp.id, mi.period_id))
    .where(and(eq(mi.team_id, teamId), eq(mi.exclude_from_reports, false)))

  const byMonth: Record<string, number> = {}
  for (const row of data) {
    const month = row.period_month?.slice(0, 7)
    if (!month) continue
    byMonth[month] = (byMonth[month] ?? 0) + (Number(row.amount) || 0)
  }
  return byMonth
}

export async function getBudgetPeriods() {
  const teamId = await getUserTeamId()

  const bp = schema.budget_periods
  const rows = await db
    .select()
    .from(bp)
    .where(eq(bp.team_id, teamId))
    .orderBy(asc(bp.created_at))
  return rows as BudgetPeriod[]
}

export async function createBudgetPeriod(formData: FormData) {
  const teamId = await getWritableTeamId()

  const periodName = formData.get('period_name') as string
  const periodMonthRaw = formData.get('period_month') as string | null
  const kindRaw = (formData.get('kind') as string | null) ?? 'monthly'
  const kind: 'monthly' | 'event' = kindRaw === 'event' ? 'event' : 'monthly'
  // period_month arrives as "YYYY-MM" from <input type="month"> — store as first-of-month date.
  // Event budgets aren't month-anchored, so leave null.
  const periodMonth = kind === 'event'
    ? null
    : (periodMonthRaw ? `${periodMonthRaw}-01` : null)

  const [period] = await db
    .insert(schema.budget_periods)
    .values({
      team_id: teamId,
      period_name: periodName,
      period_month: periodMonth,
      kind,
      income_amount: 0,
      deduction_overrides: {},
    })
    .returning()
  if (!period) throw new Error('Failed to create budget period')

  // Event budgets start empty — base items only seed monthly periods.
  if (kind === 'event') {
    revalidatePath('/periods')
    return
  }

  // Copy base budget items into the new period as expenses
  const bi = schema.base_budget_items
  const baseItems = (await db
    .select()
    .from(bi)
    .where(and(eq(bi.team_id, teamId), isNull(bi.archived_at)))
    .orderBy(asc(bi.sort_order))) as BaseBudgetItem[]

  if (baseItems && baseItems.length > 0) {
    // Annual bills only land in their due month, or the months of their split
    const monthIndex = periodMonth ? Number(periodMonth.slice(5, 7)) - 1 : null
    const lines = baseItems.flatMap((item, index) => {
      const line = monthIndex === null ? { amount: item.default_amount, part: null, parts: null } : budgetLineFor(item, monthIndex)
      return line ? [{ item, index, line }] : []
    })
    const periodExpenses = lines.map(({ item, index, line }) => ({
      period_id: period.id,
      team_id: teamId,
      base_item_id: item.id,
      name: item.name,
      default_amount: line.amount,
      annual_part: line.part,
      annual_parts: line.parts,
      due_day: item.due_day,
      account: item.account,
      priority_category: item.priority_category,
      frequency: item.frequency,
      auto_pay: item.auto_pay,
      pay_url: item.pay_url,
      notes: item.notes,
      tags: item.tags || [],
      debt_id: item.debt_id ?? null,
      savings_goal_id: item.savings_goal_id ?? null,
      track_spending: item.track_spending ?? false,
      cost_type: item.cost_type ?? null,
      pay_now: false,
      transferred: false,
      paid: false,
      cleared: false,
      amount_override: null,
      override_notes: null,
      paid_amount: 0,
      sort_order: item.sort_order ?? index,
    }))

    if (periodExpenses.length) await db.insert(schema.period_expenses).values(periodExpenses)
    if (periodMonth) await applyWaitingBillPayments(period.id, periodMonth)
  }

  revalidatePath('/periods')
}

/** Edit a budget's name, month, kind, and/or created date. */
export async function updateBudgetPeriod(
  id: string,
  fields: {
    period_name: string
    period_month: string | null
    kind?: 'monthly' | 'event'
    created_at?: string
  }
) {
  const teamId = await getWritableTeamId()

  // Event budgets aren't month-anchored — clear the month if converting to event.
  const periodMonth = fields.kind === 'event'
    ? null
    : (fields.period_month
        ? (fields.period_month.length === 7 ? `${fields.period_month}-01` : fields.period_month)
        : null)

  const updates: Partial<typeof schema.budget_periods.$inferInsert> = {
    period_name: fields.period_name,
    period_month: periodMonth,
    updated_at: new Date().toISOString(),
  }
  if (fields.kind) updates.kind = fields.kind
  if (fields.created_at) updates.created_at = fields.created_at

  const bp = schema.budget_periods
  await db.update(bp).set(updates).where(and(eq(bp.id, id), eq(bp.team_id, teamId)))

  revalidatePath('/periods')
  revalidatePath('/')
  revalidatePath(`/periods/${id}`)
}

/**
 * Toggle whether an event budget applies deductions (tithe/savings/tax/profit/
 * giving) + account transfers. No-op flag for monthly budgets, which always deduct.
 */
export async function setPeriodApplyDeductions(id: string, value: boolean) {
  const teamId = await getWritableTeamId()

  const bp = schema.budget_periods
  await db
    .update(bp)
    .set({ apply_deductions: value, updated_at: new Date().toISOString() })
    .where(and(eq(bp.id, id), eq(bp.team_id, teamId)))

  revalidatePath(`/periods/${id}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

export async function completePeriod(id: string) {
  const teamId = await getWritableTeamId()

  const bp = schema.budget_periods
  await db
    .update(bp)
    .set({ status: 'complete', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .where(and(eq(bp.id, id), eq(bp.team_id, teamId)))

  revalidatePath(`/periods/${id}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

export async function reopenPeriod(id: string) {
  const teamId = await getWritableTeamId()

  const bp = schema.budget_periods
  await db
    .update(bp)
    .set({ status: 'active', completed_at: null, updated_at: new Date().toISOString() })
    .where(and(eq(bp.id, id), eq(bp.team_id, teamId)))

  revalidatePath(`/periods/${id}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

export async function deleteBudgetPeriod(id: string) {
  const teamId = await getWritableTeamId()

  const bp = schema.budget_periods
  // An event budget's paid monthly bills reopen in their monthly budgets first
  const lines = await db
    .select({ id: schema.period_expenses.id })
    .from(schema.period_expenses)
    .where(and(eq(schema.period_expenses.period_id, id), eq(schema.period_expenses.team_id, teamId)))
  await uncoverEventLines(teamId, lines.map((l) => l.id))
  await db.delete(bp).where(and(eq(bp.id, id), eq(bp.team_id, teamId)))

  revalidatePath('/periods')
}

/**
 * Bills for the dashboard's "Due this week": last, current, and next calendar month
 * (the viewer's clock decides which ones the week touches). Each month is read from
 * one budget: the newest active one, or the newest if all are complete. Events are out.
 */
/** Months (0-11) of `year` where a monthly budget got used: a bill funded, paid, or cleared. */
export async function getTrackedMonths(year: number): Promise<number[]> {
  const teamId = await getUserTeamId()

  const bp = schema.budget_periods
  const periods = await db
    .select({ id: bp.id, period_month: bp.period_month })
    .from(bp)
    .where(and(
      eq(bp.team_id, teamId),
      eq(bp.kind, 'monthly'),
      gte(bp.period_month, `${year}-01-01`),
      lte(bp.period_month, `${year}-12-31`),
    ))
  if (!periods.length) return []

  const pe = schema.period_expenses
  const worked = await db
    .select({ period_id: pe.period_id })
    .from(pe)
    .where(and(
      eq(pe.team_id, teamId),
      inArray(pe.period_id, periods.map((p) => p.id)),
      or(eq(pe.pay_now, true), eq(pe.paid, true), eq(pe.cleared, true), eq(pe.is_complete, true)),
    ))
  const usedPeriods = new Set(worked.map((e) => e.period_id))

  const months = periods
    .filter((p) => usedPeriods.has(p.id))
    .map((p) => Number((p.period_month as string).slice(5, 7)) - 1)
  return [...new Set(months)]
}

export async function getWaitingBillPayments(): Promise<BillPayment[]> {
  const teamId = await getUserTeamId()
  const b = schema.bill_payments
  const data = await db.select().from(b).where(and(eq(b.team_id, teamId), isNull(b.expense_id)))
  return data as BillPayment[]
}

export async function getUpcomingBudgets(): Promise<UpcomingBudget[]> {
  const teamId = await getUserTeamId()

  const now = new Date()
  const monthStart = (offset: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
    return d.toISOString().slice(0, 10)
  }

  const bp = schema.budget_periods
  const periods = await db
    .select({ id: bp.id, period_month: bp.period_month, status: bp.status, created_at: bp.created_at })
    .from(bp)
    .where(and(
      eq(bp.team_id, teamId),
      eq(bp.kind, 'monthly'),
      gte(bp.period_month, monthStart(-1)),
      lte(bp.period_month, monthStart(1)),
    ))
    .orderBy(desc(bp.created_at))

  const byMonth = new Map<string, { id: string; status: string }>()
  for (const p of periods) {
    const month = (p.period_month as string).slice(0, 7)
    const held = byMonth.get(month)
    if (!held || (held.status === 'complete' && p.status !== 'complete')) byMonth.set(month, p)
  }
  const periodIds = [...byMonth.values()].map((p) => p.id)
  if (periodIds.length === 0) return []

  const pe = schema.period_expenses
  const expenses = await db.query.period_expenses.findMany({
    where: and(eq(pe.team_id, teamId), inArray(pe.period_id, periodIds)),
    with: { period_expense_payments: true },
  })

  return [...byMonth.entries()].map(([month, p]) => ({
    month,
    periodId: p.id,
    expenses: expenses
      .filter((e) => e.period_id === p.id)
      .map(({ period_expense_payments, ...e }) => ({ ...e, payments: period_expense_payments ?? [] })) as UpcomingBudget['expenses'],
  }))
}

export async function getPeriodDetail(periodId: string) {
  const teamId = await getUserTeamId()

  const t = schema
  // Everything the budget page needs, fetched in parallel (was ~15 sequential round trips)
  const [
    periodRows,
    sessions,
    expenses,
    linkedRows,
    manualIncome,
    linkableInvoices,
    settingsRows,
    adjustments,
    accounts,
    accountTransfers,
    savingsGoals,
    savingsAllocations,
    otherPeriods,
    expenseTransfers,
  ] = await Promise.all([
    db.select().from(t.budget_periods)
      .where(and(eq(t.budget_periods.id, periodId), eq(t.budget_periods.team_id, teamId))).limit(1),
    // Budgeting sessions (tabs), oldest first
    db.select().from(t.budget_sessions)
      .where(and(eq(t.budget_sessions.period_id, periodId), eq(t.budget_sessions.team_id, teamId)))
      .orderBy(asc(t.budget_sessions.seq)),
    db.select().from(t.period_expenses)
      .where(and(eq(t.period_expenses.period_id, periodId), eq(t.period_expenses.team_id, teamId)))
      .orderBy(asc(t.period_expenses.sort_order)),
    // period_linked_invoices has no team_id: scope it through the invoice's team
    db.select({ link: t.period_linked_invoices, invoice: t.invoices })
      .from(t.period_linked_invoices)
      .innerJoin(t.invoices, eq(t.invoices.id, t.period_linked_invoices.invoice_id))
      .where(and(eq(t.period_linked_invoices.period_id, periodId), eq(t.invoices.team_id, teamId))),
    db.select().from(t.period_manual_income)
      .where(and(eq(t.period_manual_income.period_id, periodId), eq(t.period_manual_income.team_id, teamId)))
      .orderBy(asc(t.period_manual_income.created_at)),
    // Any logged income is linkable — projected/sent rows get promoted to received on link.
    db.select().from(t.invoices).where(eq(t.invoices.team_id, teamId)).orderBy(desc(t.invoices.created_at)),
    db.select().from(t.settings).where(eq(t.settings.team_id, teamId)).limit(1),
    // Income adjustments ledger (fees, pre-budget cash spends, etc.)
    db.select().from(t.period_adjustments)
      .where(and(eq(t.period_adjustments.period_id, periodId), eq(t.period_adjustments.team_id, teamId)))
      .orderBy(asc(t.period_adjustments.sort_order), asc(t.period_adjustments.created_at)),
    // Accounts for the one-time expense add form
    db.select().from(t.accounts).where(eq(t.accounts.team_id, teamId)).orderBy(asc(t.accounts.sort_order)),
    // Which account transfers / cash withdrawals each session has marked done
    db.select({
      session_id: t.period_account_transfers.session_id,
      account_name: t.period_account_transfers.account_name,
      transferred: t.period_account_transfers.transferred,
      cash_done: t.period_account_transfers.cash_done,
    }).from(t.period_account_transfers)
      .where(and(eq(t.period_account_transfers.period_id, periodId), eq(t.period_account_transfers.team_id, teamId))),
    // Active (non-achieved) savings goals
    db.select().from(t.savings_goals)
      .where(and(eq(t.savings_goals.team_id, teamId), eq(t.savings_goals.is_achieved, false)))
      .orderBy(asc(t.savings_goals.sort_order), asc(t.savings_goals.created_at)),
    db.select().from(t.period_savings_allocations)
      .where(and(eq(t.period_savings_allocations.period_id, periodId), eq(t.period_savings_allocations.team_id, teamId))),
    // Most recent other period — its allocations are the ghost values
    db.select({ id: t.budget_periods.id }).from(t.budget_periods)
      .where(and(eq(t.budget_periods.team_id, teamId), ne(t.budget_periods.id, periodId)))
      .orderBy(desc(t.budget_periods.created_at)).limit(1),
    // Fund transfers between expense lines (zero-sum reallocations) — for history + undo
    db.select().from(t.period_expense_transfers)
      .where(and(eq(t.period_expense_transfers.period_id, periodId), eq(t.period_expense_transfers.team_id, teamId)))
      .orderBy(desc(t.period_expense_transfers.created_at)),
  ])

  const period = periodRows[0]
  if (!period) throw new Error('Failed to fetch period: not found')
  const settings = settingsRows[0]
  if (!settings) throw new Error('Failed to fetch settings: not found')
  // Same shape Supabase's `*, invoices(*)` gave: the link row with its invoice under `invoices`
  const linkedInvoices = linkedRows.map(({ link, invoice }) => ({ ...link, invoices: invoice }))

  const expenseIds = expenses.map((e) => e.id)
  const lastPeriodId = otherPeriods[0]?.id as string | undefined

  // Second wave: rows keyed off the first wave's results
  const [payments, spends, lastPeriodAllocations, billPayments] = await Promise.all([
    expenseIds.length
      ? db.select().from(t.period_expense_payments)
          .where(and(inArray(t.period_expense_payments.period_expense_id, expenseIds), eq(t.period_expense_payments.team_id, teamId)))
          .orderBy(asc(t.period_expense_payments.sort_order))
      : Promise.resolve([]),
    expenseIds.length
      ? db.select().from(t.period_expense_adjustments)
          .where(and(inArray(t.period_expense_adjustments.period_expense_id, expenseIds), eq(t.period_expense_adjustments.team_id, teamId)))
          .orderBy(asc(t.period_expense_adjustments.sort_order))
      : Promise.resolve([]),
    lastPeriodId
      ? db.select().from(t.period_savings_allocations)
          .where(and(eq(t.period_savings_allocations.period_id, lastPeriodId), eq(t.period_savings_allocations.team_id, teamId)))
      : Promise.resolve([]),
    expenseIds.length
      ? db.select().from(t.bill_payments)
          .where(and(
            eq(t.bill_payments.team_id, teamId),
            or(inArray(t.bill_payments.expense_id, expenseIds), inArray(t.bill_payments.source_expense_id, expenseIds)),
          ))
      : Promise.resolve([]),
  ])

  // Sub-payments for split expenses — attach to each expense; spend-ledger entries attach
  // whole-line ones to the expense, installment ones to the payment.
  const paymentsByExpense: Record<string, Record<string, unknown>[]> = {}
  const adjustmentsByExpense: Record<string, unknown[]> = {}
  const adjustmentsByPayment: Record<string, unknown[]> = {}
  for (const p of payments) {
    ;(paymentsByExpense[p.period_expense_id] ??= []).push(p)
  }
  for (const a of spends) {
    ;(adjustmentsByExpense[a.period_expense_id] ??= []).push(a)
    if (a.period_expense_payment_id) (adjustmentsByPayment[a.period_expense_payment_id] ??= []).push(a)
  }
  for (const list of Object.values(paymentsByExpense)) {
    for (const p of list) p.adjustments = adjustmentsByPayment[p.id as string] ?? []
  }
  // Event lines that pay a monthly bill: name the monthly budget ("For Nov 2026")
  const coverIds = expenses.map((e) => e.covers_expense_id).filter((id): id is string => !!id)
  const coverNames = new Map<string, string>()
  if (coverIds.length) {
    const rows = await db
      .select({ id: t.period_expenses.id, period_name: t.budget_periods.period_name })
      .from(t.period_expenses)
      .innerJoin(t.budget_periods, eq(t.budget_periods.id, t.period_expenses.period_id))
      .where(and(eq(t.period_expenses.team_id, teamId), inArray(t.period_expenses.id, coverIds)))
    for (const r of rows) coverNames.set(r.id, r.period_name)
  }
  const expensesWithPayments = expenses.map((e) => ({
    ...e,
    cover_period_name: e.covers_expense_id ? coverNames.get(e.covers_expense_id) ?? null : null,
    payments: paymentsByExpense[e.id] ?? [],
    adjustments: adjustmentsByExpense[e.id] ?? [],
  }))

  // Rows typed as the app's own types, as callers used them under Supabase
  return {
    period: period as BudgetPeriod,
    sessions: sessions as BudgetSession[],
    expenses: expensesWithPayments as unknown as PeriodExpense[],
    linkedInvoices: linkedInvoices as LinkedInvoiceRow[],
    manualIncome: manualIncome as PeriodManualIncome[],
    linkableInvoices: linkableInvoices as Invoice[],
    settings: settings as Settings,
    accounts: accounts as Account[],
    adjustments: adjustments as PeriodAdjustment[],
    expenseTransfers: expenseTransfers as PeriodExpenseTransfer[],
    savingsGoals: savingsGoals as SavingsGoal[],
    savingsAllocations: savingsAllocations as PeriodSavingsAllocation[],
    lastPeriodAllocations: lastPeriodAllocations as PeriodSavingsAllocation[],
    accountTransfers,
    billPayments: billPayments as BillPayment[],
  }}
