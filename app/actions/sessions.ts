'use server'

import { and, count, desc, eq, inArray, isNotNull } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import type { DeductionOverrides } from '@/lib/types'
import { clearAllPayNow } from '@/app/actions/period-expenses'

const PERCENT_KEYS: (keyof DeductionOverrides)[] = [
  'tithe_percentage', 'savings_percentage', 'tax_percentage', 'profit_percentage', 'fun_money_percentage',
  // Gross/net basis carries forward too
  'tithe_gross', 'savings_gross', 'tax_gross', 'profit_gross', 'fun_money_gross',
]

function revalidatePeriod(periodId: string) {
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/**
 * Open the next budgeting session for this month. Earlier sessions keep their
 * income and the bills they funded; unfunded bills stay in the month pool and
 * show up in the new session. Rate (%) overrides and cash preferences carry
 * forward; fixed-$ overrides and set-aside checkmarks start fresh.
 */
export async function startNewSession(periodId: string, sessionDate: string): Promise<number> {
  const teamId = await getWritableTeamId()

  const bs = schema.budget_sessions
  const [latest] = await db
    .select({ seq: bs.seq, deduction_overrides: bs.deduction_overrides, deduction_cash: bs.deduction_cash })
    .from(bs)
    .where(and(eq(bs.period_id, periodId), eq(bs.team_id, teamId)))
    .orderBy(desc(bs.seq))
    .limit(1)

  const prevOverrides = (latest?.deduction_overrides ?? {}) as DeductionOverrides
  const carried: DeductionOverrides = {}
  for (const key of PERCENT_KEYS) {
    if (prevOverrides[key] !== undefined) carried[key] = prevOverrides[key]
  }

  const seq = (latest?.seq ?? 0) + 1
  await db.insert(bs).values({
    team_id: teamId,
    period_id: periodId,
    seq,
    session_date: sessionDate,
    deduction_overrides: carried,
    deduction_cash: latest?.deduction_cash ?? {},
  })

  await refillWeeklyBills(teamId, periodId)
  revalidatePeriod(periodId)
  return seq
}

/**
 * Weekly bills (Groceries, Tesla Energy) come back with every new check: once a weekly line
 * has been settled, a fresh unfunded copy at the Baseline amount joins the month pool. A
 * weekly bill that still has an open line is left alone, so it never doubles up.
 */
async function refillWeeklyBills(teamId: string, periodId: string) {
  const pe = schema.period_expenses
  const lines = await db
    .select()
    .from(pe)
    .where(and(
      eq(pe.period_id, periodId),
      eq(pe.team_id, teamId),
      eq(pe.frequency, 'Weekly'),
      isNotNull(pe.base_item_id),
    ))
    .orderBy(desc(pe.created_at))
  if (!lines.length) return

  const isOpen = (l: { is_complete: boolean; cleared: boolean; paid_outside: boolean | null }) =>
    !l.is_complete && !l.cleared && !l.paid_outside
  const byItem = new Map<string, typeof lines>()
  for (const l of lines) byItem.set(l.base_item_id!, [...(byItem.get(l.base_item_id!) ?? []), l])
  const settled = [...byItem.entries()].filter(([, ls]) => !ls.some(isOpen)).map(([id, ls]) => ({ id, latest: ls[0] }))
  if (!settled.length) return

  // Baseline sets the amount; a bill archived or moved off Weekly there doesn't come back
  const bi = schema.base_budget_items
  const items = await db
    .select({ id: bi.id, default_amount: bi.default_amount, frequency: bi.frequency, archived_at: bi.archived_at })
    .from(bi)
    .where(and(eq(bi.team_id, teamId), inArray(bi.id, settled.map((s) => s.id))))
  const live = new Map(items.filter((i) => i.frequency === 'Weekly' && !i.archived_at).map((i) => [i.id, i]))

  const fresh = settled.flatMap(({ id, latest: l }) => {
    const item = live.get(id)
    if (!item) return []
    return [{
      period_id: periodId,
      team_id: teamId,
      base_item_id: id,
      name: l.name,
      default_amount: item.default_amount,
      due_day: l.due_day,
      account: l.account,
      priority_category: l.priority_category,
      frequency: 'Weekly',
      auto_pay: l.auto_pay,
      pay_url: l.pay_url,
      notes: l.notes,
      tags: l.tags ?? [],
      debt_id: l.debt_id,
      savings_goal_id: l.savings_goal_id,
      track_spending: l.track_spending ?? false,
      is_cash: l.is_cash ?? false,
      sort_order: l.sort_order,
      pay_now: false,
      transferred: false,
      paid: false,
      cleared: false,
      amount_override: null,
      paid_amount: 0,
    }]
  })
  if (fresh.length) await db.insert(pe).values(fresh)
}

/**
 * Close out the newest session and start fresh: every bill checked to Pay in it is settled
 * (paid and cleared, like the Clear all button), then a new $0 session opens. Unchecked bills
 * were never funded, so they move along to the new session. Any bill can be reopened from its row.
 */
export async function closeOutAndStartSession(periodId: string, sessionId: string, sessionDate: string): Promise<number> {
  const teamId = await getWritableTeamId()

  const bs = schema.budget_sessions
  const [newest] = await db
    .select({ id: bs.id })
    .from(bs)
    .where(and(eq(bs.period_id, periodId), eq(bs.team_id, teamId)))
    .orderBy(desc(bs.seq))
    .limit(1)
  if (!newest) throw new Error('Failed to load sessions: no session found')
  if (newest.id !== sessionId) throw new Error('Only the newest session can be closed out')

  await clearAllPayNow(periodId, sessionId)
  return startNewSession(periodId, sessionDate)
}

/** Rename a session and/or change its date. An empty name falls back to "S{seq}". */
export async function updateSession(
  sessionId: string,
  periodId: string,
  data: { name?: string | null; session_date?: string }
) {
  const teamId = await getWritableTeamId()

  const update: Partial<typeof schema.budget_sessions.$inferInsert> = { updated_at: new Date().toISOString() }
  if (data.name !== undefined) update.name = data.name?.trim() || null
  if (data.session_date) update.session_date = data.session_date

  const bs = schema.budget_sessions
  await db.update(bs).set(update).where(and(eq(bs.id, sessionId), eq(bs.team_id, teamId)))

  revalidatePeriod(periodId)
}

/**
 * Remove the newest session when it was opened by mistake. Only allowed while it
 * has no income, adjustments, or funded bills — so nothing is ever lost.
 */
export async function removeEmptySession(sessionId: string, periodId: string) {
  const teamId = await getWritableTeamId()

  const bs = schema.budget_sessions
  const sessions = await db
    .select({ id: bs.id, seq: bs.seq })
    .from(bs)
    .where(and(eq(bs.period_id, periodId), eq(bs.team_id, teamId)))
    .orderBy(desc(bs.seq))
  if (sessions.length < 2 || sessions[0].id !== sessionId) {
    throw new Error('Only the newest session can be removed, and a budget always keeps one session')
  }

  // The session was just checked to be this team's newest, so counting by session_id is scoped
  const tables = [
    schema.period_manual_income,
    schema.period_linked_invoices,
    schema.period_adjustments,
    schema.period_expenses,
    schema.period_expense_payments,
  ]
  const counts = await Promise.all(
    tables.map((t) => db.select({ n: count() }).from(t).where(eq(t.session_id, sessionId)))
  )
  if (counts.some(([c]) => (c?.n ?? 0) > 0)) {
    throw new Error('This session already has income or funded bills')
  }

  await db.delete(bs).where(and(eq(bs.id, sessionId), eq(bs.team_id, teamId)))

  revalidatePeriod(periodId)
}
