import { NextResponse } from 'next/server'
import { and, eq, gte, inArray, lte } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getAuthUser, getUserTeamId } from '@/lib/session'
import { isFullyPaid } from '@/lib/calculations'
import { getOwedAmount } from '@/lib/utils'
import type { PeriodExpense } from '@/lib/types'

const {
  invoices,
  period_manual_income,
  budget_periods,
  period_expenses,
  period_expense_payments,
  period_expense_adjustments,
  debts,
  savings_goals,
} = schema

/**
 * Year-to-date header stats for the profile/stat blobs.
 *  - earned: income received this calendar year (received invoices)
 *  - paid:   total funded/paid expenses this year (the pre-cleared stage), across this year's periods
 *  - owed:   current total debt balance (live, not YTD)
 *  - saved:  current savings total (live, not YTD)
 */
export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  const teamId = await getUserTeamId()
  const year = new Date().getFullYear()
  const yearStart = `${year}-01-01`
  const yearEnd = `${year}-12-31`

  // --- Earned: received invoices dated this calendar year ---
  const invoiceRows = await db
    .select({
      amount: invoices.amount,
      status: invoices.status,
      actual_received_date: invoices.actual_received_date,
      month: invoices.month,
    })
    .from(invoices)
    .where(and(eq(invoices.team_id, teamId), eq(invoices.status, 'received')))

  const invoiceEarned = invoiceRows.reduce((sum, inv) => {
    const dateStr = inv.actual_received_date ?? (inv.month ? `${inv.month}-01` : null)
    return dateStr && dateStr >= yearStart && dateStr <= yearEnd ? sum + (inv.amount ?? 0) : sum
  }, 0)

  // --- Plus manual/one-off income (gifts, sales, paybacks) that counts as income.
  //     Rows flagged exclude_from_reports (the "not income" flag) are left out. ---
  const manual = await db
    .select({ amount: period_manual_income.amount, period_month: budget_periods.period_month })
    .from(period_manual_income)
    .leftJoin(budget_periods, eq(budget_periods.id, period_manual_income.period_id))
    .where(and(eq(period_manual_income.team_id, teamId), eq(period_manual_income.exclude_from_reports, false)))

  const manualEarned = manual.reduce((sum, row) => {
    const pm = row.period_month
    return pm && pm >= yearStart && pm <= yearEnd ? sum + (Number(row.amount) || 0) : sum
  }, 0)

  const earned = invoiceEarned + manualEarned

  // --- Paid: total funded/paid expenses across this year's periods (pre-cleared stage) ---
  const periods = await db
    .select({ id: budget_periods.id })
    .from(budget_periods)
    .where(
      and(
        eq(budget_periods.team_id, teamId),
        gte(budget_periods.period_month, yearStart),
        lte(budget_periods.period_month, yearEnd)
      )
    )

  const periodIds = periods.map((p) => p.id)
  let paid = 0
  if (periodIds.length > 0) {
    const expenses = await db
      .select()
      .from(period_expenses)
      .where(and(eq(period_expenses.team_id, teamId), inArray(period_expenses.period_id, periodIds)))

    const expenseList = expenses as unknown as PeriodExpense[]
    // Attach split sub-payments + spend-ledger entries so getPaidSoFar can sum them
    const expenseIds = expenseList.map((e) => e.id)
    if (expenseIds.length > 0) {
      const payments = await db
        .select()
        .from(period_expense_payments)
        .where(
          and(
            eq(period_expense_payments.team_id, teamId),
            inArray(period_expense_payments.period_expense_id, expenseIds)
          )
        )
      const byExpense = new Map<string, typeof payments>()
      for (const p of payments) {
        const arr = byExpense.get(p.period_expense_id) ?? []
        arr.push(p)
        byExpense.set(p.period_expense_id, arr)
      }
      for (const e of expenseList) e.payments = (byExpense.get(e.id) ?? []) as PeriodExpense['payments']

      const adjustments = await db
        .select()
        .from(period_expense_adjustments)
        .where(
          and(
            eq(period_expense_adjustments.team_id, teamId),
            inArray(period_expense_adjustments.period_expense_id, expenseIds)
          )
        )
      const adjByExpense = new Map<string, typeof adjustments>()
      for (const a of adjustments) {
        const arr = adjByExpense.get(a.period_expense_id) ?? []
        arr.push(a)
        adjByExpense.set(a.period_expense_id, arr)
      }
      for (const e of expenseList) e.adjustments = (adjByExpense.get(e.id) ?? []) as PeriodExpense['adjustments']
    }
    const owedOf = (e: PeriodExpense) =>
      e.is_split ? (e.payments ?? []).reduce((s, p) => s + p.amount, 0) : getOwedAmount(e)
    paid = expenseList.reduce((sum, e) => sum + (isFullyPaid(e) ? owedOf(e) : 0), 0)
  }

  // --- Owed: current total debt balance ---
  const debtRows = await db
    .select({ current_balance: debts.current_balance })
    .from(debts)
    .where(eq(debts.team_id, teamId))
  const owed = debtRows.reduce((sum, d) => sum + (d.current_balance ?? 0), 0)

  // --- Saved: current savings total ---
  const goals = await db
    .select({ current_amount: savings_goals.current_amount })
    .from(savings_goals)
    .where(eq(savings_goals.team_id, teamId))
  const saved = goals.reduce((sum, g) => sum + (g.current_amount ?? 0), 0)

  return NextResponse.json({ year, earned, paid, owed, saved })
}
