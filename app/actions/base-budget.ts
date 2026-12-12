'use server'

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { DEFAULT_BASE_BUDGET } from '@/lib/constants'
import { budgetLineFor } from '@/lib/annual'
import type { BaseBudgetItem } from '@/lib/types'

export async function getBaseBudgetItems() {
  const teamId = await getUserTeamId()

  const t = schema.base_budget_items
  const rows = await db
    .select()
    .from(t)
    .where(and(eq(t.team_id, teamId), isNull(t.archived_at)))
    .orderBy(asc(t.sort_order))
  return rows as BaseBudgetItem[]
}

function formInt(formData: FormData, key: string): number | null {
  const n = parseInt(formData.get(key) as string, 10)
  return Number.isNaN(n) ? null : n
}

/** COGS / Overhead / none from the form's cost_type field */
function formCostType(formData: FormData): 'cogs' | 'overhead' | null {
  const v = formData.get('cost_type')
  return v === 'cogs' || v === 'overhead' ? v : null
}

export async function createBaseBudgetItem(formData: FormData) {
  const teamId = await getWritableTeamId()

  const item = {
    team_id: teamId,
    name: formData.get('name') as string,
    default_amount: parseFloat(formData.get('default_amount') as string) || 0,
    due_day: formData.get('due_day') ? parseInt(formData.get('due_day') as string, 10) : null,
    account: formData.get('account') as string || null,
    priority_category: formData.get('priority_category') as string || null,
    frequency: formData.get('frequency') as string || 'Monthly',
    auto_pay: formData.get('auto_pay') === 'on',
    track_spending: formData.get('track_spending') === 'on',
    cost_type: formCostType(formData),
    pay_url: (formData.get('pay_url') as string || '').trim() || null,
    notes: formData.get('notes') as string || null,
    tags: (formData.get('tags') as string || '').split(',').map(t => t.trim()).filter(Boolean),
    due_month: formInt(formData, 'due_month'),
    remind_months: formInt(formData, 'remind_months'),
    split_months: formInt(formData, 'split_months'),
  }

  await db.insert(schema.base_budget_items).values(item)

  revalidatePath('/base-budget')
  revalidatePath('/')
}

/**
 * Add a budget's one-time line to the baseline. The new bill goes into future budgets, and
 * this line becomes its line for this month (moving up into the regular Expenses list), so it
 * can't be added twice.
 */
export async function createBaseItemFromExpense(formData: FormData, expenseId: string) {
  const teamId = await getWritableTeamId()

  const pe = schema.period_expenses
  const [line] = await db
    .select({ id: pe.id, period_id: pe.period_id, base_item_id: pe.base_item_id })
    .from(pe)
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
    .limit(1)
  if (!line) throw new Error('Budget line not found')
  if (line.base_item_id) throw new Error('That line is already on the baseline')

  const item = {
    team_id: teamId,
    name: formData.get('name') as string,
    default_amount: parseFloat(formData.get('default_amount') as string) || 0,
    due_day: formData.get('due_day') ? parseInt(formData.get('due_day') as string, 10) : null,
    account: formData.get('account') as string || null,
    priority_category: formData.get('priority_category') as string || null,
    frequency: formData.get('frequency') as string || 'Monthly',
    auto_pay: formData.get('auto_pay') === 'on',
    track_spending: formData.get('track_spending') === 'on',
    cost_type: formCostType(formData),
    pay_url: (formData.get('pay_url') as string || '').trim() || null,
    notes: formData.get('notes') as string || null,
    tags: (formData.get('tags') as string || '').split(',').map(t => t.trim()).filter(Boolean),
    due_month: formInt(formData, 'due_month'),
    remind_months: formInt(formData, 'remind_months'),
    split_months: formInt(formData, 'split_months'),
  }

  const [created] = await db
    .insert(schema.base_budget_items)
    .values(item)
    .returning({ id: schema.base_budget_items.id })
  if (!created) throw new Error('Failed to create base budget item')

  // Link only while still unlinked, so a double tap can't attach two bills to one line
  await db
    .update(pe)
    .set({ base_item_id: created.id, frequency: item.frequency, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId), isNull(pe.base_item_id)))

  revalidatePath('/base-budget')
  revalidatePath(`/periods/${line.period_id}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

export async function updateBaseBudgetItem(formData: FormData) {
  const teamId = await getWritableTeamId()
  const id = formData.get('id') as string

  const updates = {
    name: formData.get('name') as string,
    default_amount: parseFloat(formData.get('default_amount') as string) || 0,
    due_day: formData.get('due_day') ? parseInt(formData.get('due_day') as string, 10) : null,
    account: formData.get('account') as string || null,
    priority_category: formData.get('priority_category') as string || null,
    frequency: formData.get('frequency') as string || 'Monthly',
    auto_pay: formData.get('auto_pay') === 'on',
    track_spending: formData.get('track_spending') === 'on',
    cost_type: formCostType(formData),
    pay_url: (formData.get('pay_url') as string || '').trim() || null,
    notes: formData.get('notes') as string || null,
    tags: (formData.get('tags') as string || '').split(',').map(t => t.trim()).filter(Boolean),
    due_month: formInt(formData, 'due_month'),
    remind_months: formInt(formData, 'remind_months'),
    split_months: formInt(formData, 'split_months'),
    updated_at: new Date().toISOString(),
  }

  const t = schema.base_budget_items
  await db
    .update(t)
    .set(updates)
    .where(and(eq(t.id, id), eq(t.team_id, teamId)))

  // The pay link and COGS/Overhead follow the bill into budgets already made, on lines
  // not yet settled. Amounts and everything else money-related stay as they are.
  const pe = schema.period_expenses
  await db
    .update(pe)
    .set({ pay_url: updates.pay_url?.trim() || null, cost_type: updates.cost_type, updated_at: new Date().toISOString() })
    .where(and(
      eq(pe.team_id, teamId),
      eq(pe.base_item_id, id),
      eq(pe.is_complete, false),
      eq(pe.cleared, false),
    ))

  revalidatePath('/base-budget')
  revalidatePath('/periods', 'layout')
  revalidatePath('/')
}

/**
 * Change a baseline bill's account from the table. It follows into budgets already made on
 * lines not yet funded or settled; anything already funded keeps the account it moved from.
 */
export async function setBaseItemAccount(id: string, account: string | null) {
  const teamId = await getWritableTeamId()
  const now = new Date().toISOString()

  const t = schema.base_budget_items
  await db
    .update(t)
    .set({ account, updated_at: now })
    .where(and(eq(t.id, id), eq(t.team_id, teamId)))

  const pe = schema.period_expenses
  await db
    .update(pe)
    .set({ account, updated_at: now })
    .where(and(
      eq(pe.team_id, teamId),
      eq(pe.base_item_id, id),
      eq(pe.pay_now, false), eq(pe.paid, false), eq(pe.cleared, false), eq(pe.is_complete, false),
    ))

  revalidatePath('/base-budget')
  revalidatePath('/periods', 'layout')
  revalidatePath('/')
}

/** Quick inline toggle of a baseline item's draw-down (track-spending) flag. */
export async function setBaseItemTrackSpending(id: string, value: boolean) {
  const teamId = await getWritableTeamId()

  const t = schema.base_budget_items
  await db
    .update(t)
    .set({ track_spending: value, updated_at: new Date().toISOString() })
    .where(and(eq(t.id, id), eq(t.team_id, teamId)))

  revalidatePath('/base-budget')
}

export async function deleteBaseBudgetItem(id: string) {
  const teamId = await getWritableTeamId()

  const t = schema.base_budget_items
  await db.delete(t).where(and(eq(t.id, id), eq(t.team_id, teamId)))

  revalidatePath('/base-budget')
}

export async function resetBaseBudgetToDefaults() {
  const teamId = await getWritableTeamId()

  // Delete all existing items for this household
  await db.delete(schema.base_budget_items).where(eq(schema.base_budget_items.team_id, teamId))

  // Insert all default items
  const items = DEFAULT_BASE_BUDGET.map((item, index) => ({
    team_id: teamId,
    name: item.name,
    default_amount: item.default_amount,
    due_day: item.due_day ?? null,
    account: item.account || null,
    priority_category: item.priority_category || null,
    frequency: item.frequency,
    auto_pay: item.auto_pay,
    pay_url: null,
    notes: item.notes ?? null,
    tags: item.tags || [],
    sort_order: index,
  }))

  if (items.length) await db.insert(schema.base_budget_items).values(items)

  revalidatePath('/base-budget')
}

export async function getArchivedBaseItems() {
  const teamId = await getUserTeamId()
  const t = schema.base_budget_items
  const rows = await db
    .select()
    .from(t)
    .where(and(eq(t.team_id, teamId), isNotNull(t.archived_at)))
    .orderBy(desc(t.archived_at))
  return rows as BaseBudgetItem[]
}

function revalidateBills() {
  revalidatePath('/base-budget')
  revalidatePath('/periods', 'layout')
  revalidatePath('/')
}

/**
 * Stop paying a bill without losing its history. Past budgets keep it, and so does any
 * budget where it was already worked. Untouched lines in this month's and later budgets
 * come off, since nothing happened on them. `currentMonth` is "YYYY-MM" on the viewer's clock.
 */
export async function archiveBaseItem(id: string, currentMonth: string) {
  const teamId = await getWritableTeamId()

  const t = schema.base_budget_items
  await db
    .update(t)
    .set({ archived_at: new Date().toISOString() })
    .where(and(eq(t.id, id), eq(t.team_id, teamId)))

  const bp = schema.budget_periods
  const periods = await db
    .select({ id: bp.id })
    .from(bp)
    .where(and(eq(bp.team_id, teamId), eq(bp.kind, 'monthly'), gte(bp.period_month, `${currentMonth}-01`)))
  const periodIds = periods.map((p) => p.id)
  if (periodIds.length) {
    const pe = schema.period_expenses
    const lines = await db.query.period_expenses.findMany({
      columns: { id: true },
      where: and(
        eq(pe.team_id, teamId), eq(pe.base_item_id, id), inArray(pe.period_id, periodIds),
        eq(pe.pay_now, false), eq(pe.paid, false), eq(pe.cleared, false), eq(pe.is_complete, false),
        eq(pe.paid_outside, false), eq(pe.paid_amount, 0),
      ),
      with: {
        period_expense_adjustments: { columns: { id: true } },
        period_expense_payments: { columns: { id: true } },
      },
    })
    const untouched = lines
      .filter((l) => !l.period_expense_adjustments?.length && !l.period_expense_payments?.length)
      .map((l) => l.id)
    if (untouched.length) {
      await db.delete(pe).where(and(eq(pe.team_id, teamId), inArray(pe.id, untouched)))
    }
  }
  revalidateBills()
}

/** Bring an archived bill back, including into this month's budget if it's missing there. */
export async function restoreBaseItem(id: string, currentMonth: string) {
  const teamId = await getWritableTeamId()

  const t = schema.base_budget_items
  const [item] = await db
    .update(t)
    .set({ archived_at: null })
    .where(and(eq(t.id, id), eq(t.team_id, teamId)))
    .returning()
  if (!item) throw new Error('Failed to restore that bill')

  const bp = schema.budget_periods
  const periods = await db
    .select({ id: bp.id, status: bp.status })
    .from(bp)
    .where(and(eq(bp.team_id, teamId), eq(bp.kind, 'monthly'), eq(bp.period_month, `${currentMonth}-01`)))
    .orderBy(desc(bp.created_at))
  const period = periods.find((p) => p.status !== 'complete')
  const line = budgetLineFor(item as BaseBudgetItem, Number(currentMonth.slice(5, 7)) - 1)
  if (period && line) {
    const pe = schema.period_expenses
    const [{ n }] = await db
      .select({ n: count() })
      .from(pe)
      .where(and(eq(pe.period_id, period.id), eq(pe.base_item_id, id), eq(pe.team_id, teamId)))
    if (!n) {
      await db.insert(pe).values({
        period_id: period.id,
        team_id: teamId,
        base_item_id: id,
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
        sort_order: item.sort_order ?? 0,
      })
    }
  }
  revalidateBills()
}

/**
 * Save a new order for a group of baseline bills (`ids` top to bottom). New budgets copy this
 * order, and open budgets update their lines to match, so Fill follows it right away.
 */
export async function reorderBaseItems(ids: string[]) {
  if (ids.length < 2) return
  const teamId = await getWritableTeamId()

  const t = schema.base_budget_items
  const rows = await db
    .select({ id: t.id, sort_order: t.sort_order })
    .from(t)
    .where(and(eq(t.team_id, teamId), inArray(t.id, ids)))
  if (rows.length !== ids.length) throw new Error('Some bills are no longer on the baseline')

  const base = Math.min(...rows.map((r) => r.sort_order ?? 0))
  const now = new Date().toISOString()
  try {
    await Promise.all(
      ids.map((id, i) =>
        db.update(t).set({ sort_order: base + i, updated_at: now }).where(and(eq(t.id, id), eq(t.team_id, teamId)))
      )
    )
  } catch (e) {
    throw new Error(`Failed to reorder: ${(e as Error).message}`)
  }

  // Open budgets follow the new order
  const bp = schema.budget_periods
  const open = await db
    .select({ id: bp.id })
    .from(bp)
    .where(and(eq(bp.team_id, teamId), ne(bp.status, 'complete')))
  const openIds = open.map((p) => p.id)
  if (openIds.length) {
    const pe = schema.period_expenses
    await Promise.all(
      ids.map((id, i) =>
        db
          .update(pe)
          .set({ sort_order: base + i, updated_at: now })
          .where(and(eq(pe.team_id, teamId), eq(pe.base_item_id, id), inArray(pe.period_id, openIds)))
      )
    )
  }

  revalidatePath('/base-budget')
  revalidatePath('/periods', 'layout')
  revalidatePath('/')
}

/**
 * COGS and Overhead paid this year, for tax time. Counts lines funded or settled in
 * monthly budgets of `year` and event budgets made in `year`. A monthly bill closed
 * by an event payment counts once (the event's line).
 */
export async function getBusinessCostTotals(year: number): Promise<{ cogs: number; overhead: number }> {
  const teamId = await getUserTeamId()
  const pe = schema.period_expenses
  const bp = schema.budget_periods
  const bills = schema.bill_payments
  const start = `${year}-01-01`
  const end = `${year + 1}-01-01`
  const rows = await db
    .select({
      cost_type: pe.cost_type,
      total: sql<string>`coalesce(sum(coalesce(${pe.amount_override}, ${pe.default_amount})), 0)`,
    })
    .from(pe)
    .innerJoin(bp, eq(bp.id, pe.period_id))
    .where(and(
      eq(pe.team_id, teamId),
      sql`${pe.cost_type} is not null`,
      sql`(${pe.paid} or ${pe.cleared} or ${pe.is_complete})`,
      sql`case when ${bp.kind} = 'event'
            then ${bp.created_at} >= ${start}::date and ${bp.created_at} < ${end}::date
            else ${bp.period_month} >= ${start}::date and ${bp.period_month} < ${end}::date end`,
      sql`not exists (select 1 from ${bills} where ${bills.expense_id} = ${pe.id} and ${bills.source_expense_id} is not null)`,
    ))
    .groupBy(pe.cost_type)
  const out = { cogs: 0, overhead: 0 }
  for (const r of rows) if (r.cost_type === 'cogs' || r.cost_type === 'overhead') out[r.cost_type] = Math.round(Number(r.total) * 100) / 100
  return out
}
