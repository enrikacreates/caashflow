import 'server-only'
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import { db, schema } from '@/lib/db'

/*
 * A monthly bill paid from an event budget.
 *
 * When an event line that came from Baseline is checked Paid (or cleared), that bill in
 * the newest monthly budget, if still open, closes as "Paid from <event>", recorded as a
 * bill_payments row pointing back at the event line. Unchecking it reopens that copy.
 * The monthly line's paid_amount is left alone, so linked debts and savings move once
 * (from the event line), never twice.
 */

const pe = schema.period_expenses
const periods = schema.budget_periods
const billPayments = schema.bill_payments

export async function syncEventCover(teamId: string, expenseId: string) {
  const [line] = await db
    .select({
      base_item_id: pe.base_item_id,
      name: pe.name,
      account: pe.account,
      default_amount: pe.default_amount,
      amount_override: pe.amount_override,
      paid: pe.paid,
      cleared: pe.cleared,
      is_complete: pe.is_complete,
      kind: periods.kind,
      period_name: periods.period_name,
    })
    .from(pe)
    .innerJoin(periods, eq(periods.id, pe.period_id))
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  if (!line || line.kind !== 'event' || !line.base_item_id) return

  const isPaid = line.paid || line.cleared || line.is_complete
  const [existing] = await db
    .select()
    .from(billPayments)
    .where(and(eq(billPayments.team_id, teamId), eq(billPayments.source_expense_id, expenseId)))

  if (!isPaid && existing) return uncover(teamId, existing)
  if (!isPaid || existing) return

  // This bill in the newest monthly budget (the one in progress). Older budgets are
  // left alone, and if the newest already has it paid there's nothing to cover.
  const [target] = await db
    .select({
      id: pe.id,
      amount_override: pe.amount_override,
      period_month: periods.period_month,
      paid_outside: pe.paid_outside,
      paid: pe.paid,
      cleared: pe.cleared,
      is_complete: pe.is_complete,
      is_split: pe.is_split,
    })
    .from(pe)
    .innerJoin(periods, eq(periods.id, pe.period_id))
    .where(and(
      eq(pe.team_id, teamId),
      eq(pe.base_item_id, line.base_item_id),
      eq(periods.kind, 'monthly'),
      ne(periods.status, 'complete'),
    ))
    .orderBy(desc(periods.period_month), desc(periods.created_at))
    .limit(1)
  if (!target || target.paid_outside || target.paid || target.cleared || target.is_complete || target.is_split) return

  await db.insert(billPayments).values({
    team_id: teamId,
    expense_id: target.id,
    base_item_id: line.base_item_id,
    name: line.name,
    amount: line.amount_override ?? line.default_amount ?? 0,
    account: line.account,
    paid_on: new Date().toISOString().slice(0, 10),
    for_month: target.period_month,
    note: `Paid from ${line.period_name}`,
    prior_amount_override: target.amount_override,
    source_expense_id: expenseId,
  })
  await db
    .update(pe)
    .set({
      paid_outside: true,
      paid: true,
      cleared: true,
      is_complete: true,
      pay_now: false,
      session_id: null,
      updated_at: new Date().toISOString(),
    })
    .where(and(eq(pe.id, target.id), eq(pe.team_id, teamId)))
}

/** Reopen every monthly bill these event lines had covered (line removed or budget deleted). */
export async function uncoverEventLines(teamId: string, expenseIds: string[]) {
  if (expenseIds.length === 0) return
  const rows = await db
    .select()
    .from(billPayments)
    .where(and(eq(billPayments.team_id, teamId), inArray(billPayments.source_expense_id, expenseIds)))
  for (const row of rows) await uncover(teamId, row)
}

async function uncover(teamId: string, payment: typeof billPayments.$inferSelect) {
  if (payment.expense_id) {
    await db
      .update(pe)
      .set({
        paid_outside: false,
        paid: false,
        cleared: false,
        is_complete: false,
        amount_override: payment.prior_amount_override,
        updated_at: new Date().toISOString(),
      })
      .where(and(eq(pe.id, payment.expense_id), eq(pe.team_id, teamId)))
  }
  await db.delete(billPayments).where(and(eq(billPayments.id, payment.id), eq(billPayments.team_id, teamId)))
}
