import { NextResponse } from 'next/server'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { authConnectedApp } from '@/lib/connect'

const { budget_periods: periods, period_expenses: pe, period_expense_adjustments: pea } = schema
const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Open budgets and the spending-tracker lines in each (the only lines that take planned
 * spends). The current budget is the latest monthly one that has started, flagged `current`.
 */
export async function GET(request: Request) {
  const conn = await authConnectedApp(request)
  if (!conn) return NextResponse.json({ error: 'Not connected' }, { status: 401 })

  const open = await db
    .select({ id: periods.id, name: periods.period_name, kind: periods.kind, period_month: periods.period_month })
    .from(periods)
    .where(and(eq(periods.team_id, conn.team_id), eq(periods.status, 'active')))

  const today = new Date().toISOString().slice(0, 10)
  const byMonthDesc = (a: { period_month: string | null }, b: { period_month: string | null }) =>
    (b.period_month ?? '').localeCompare(a.period_month ?? '')
  const monthly = open.filter((p) => p.kind === 'monthly').sort(byMonthDesc)
  const current = monthly.find((p) => (p.period_month ?? '') <= today) ?? monthly[0] ?? open[0]

  const ids = open.map((p) => p.id)
  const lines = ids.length
    ? await db
        .select({
          id: pe.id, period_id: pe.period_id, name: pe.name, default_amount: pe.default_amount,
          amount_override: pe.amount_override, paid_amount: pe.paid_amount, sort_order: pe.sort_order,
        })
        .from(pe)
        .where(and(
          eq(pe.team_id, conn.team_id),
          inArray(pe.period_id, ids),
          eq(pe.track_spending, true),
          eq(pe.is_split, false),
          isNull(pe.debt_id),
          isNull(pe.savings_goal_id),
        ))
        .orderBy(asc(pe.sort_order))
    : []

  const lineIds = lines.map((l) => l.id)
  const planned = lineIds.length
    ? await db
        .select({ expense_id: pea.period_expense_id, amount: pea.amount })
        .from(pea)
        .where(and(eq(pea.team_id, conn.team_id), inArray(pea.period_expense_id, lineIds), eq(pea.planned, true)))
    : []
  const plannedBy = new Map<string, number>()
  for (const p of planned) plannedBy.set(p.expense_id, (plannedBy.get(p.expense_id) ?? 0) + Number(p.amount || 0))

  const budgets = [...open]
    .sort((a, b) => (a.id === current?.id ? -1 : b.id === current?.id ? 1 : byMonthDesc(a, b)))
    .map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      current: p.id === current?.id,
      lines: lines
        .filter((l) => l.period_id === p.id)
        .map((l) => ({
          id: l.id,
          name: l.name,
          funded: round2(l.amount_override ?? l.default_amount ?? 0),
          spent: round2(Number(l.paid_amount) || 0),
          planned: round2(plannedBy.get(l.id) ?? 0),
        })),
    }))

  return NextResponse.json({ budgets })
}
