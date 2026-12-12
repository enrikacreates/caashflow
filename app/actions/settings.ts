'use server'

import { DEDUCTION_KEYS } from '@/lib/calculations'
import { db, schema } from '@/lib/db'
import type { Account, PriorityCategoryRecord, Settings } from '@/lib/types'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { and, asc, desc, eq } from 'drizzle-orm'

const { settings, accounts, priority_categories, base_budget_items, period_expenses, budget_requests } = schema

export async function getSettings(): Promise<Settings> {
  const teamId = await getUserTeamId()

  const [data] = await db
    .select()
    .from(settings)
    .where(eq(settings.team_id, teamId))
    .limit(1)

  if (!data) throw new Error('Failed to fetch settings: not found')
  return data as Settings
}

export async function updateSettings(formData: FormData) {
  const teamId = await getWritableTeamId()

  const expenseGoalRaw = formData.get('monthly_expense_goal') as string
  const incomeGoalRaw = formData.get('monthly_income_goal') as string

  const acct = (key: string) => (formData.get(key) as string) || null

  const updates = {
    tithe_percentage: parseFloat(formData.get('tithe_percentage') as string) || 0,
    savings_percentage: parseFloat(formData.get('savings_percentage') as string) || 0,
    tax_percentage: parseFloat(formData.get('tax_percentage') as string) || 0,
    profit_percentage: parseFloat(formData.get('profit_percentage') as string) || 0,
    fun_money_percentage: parseFloat(formData.get('fun_money_percentage') as string) || 0,
    tithe_account: acct('tithe_account'),
    savings_account: acct('savings_account'),
    tax_account: acct('tax_account'),
    profit_account: acct('profit_account'),
    fun_money_account: acct('fun_money_account'),
    monthly_expense_goal: expenseGoalRaw ? parseFloat(expenseGoalRaw) || null : null,
    monthly_income_goal: incomeGoalRaw ? parseFloat(incomeGoalRaw) || null : null,
    deduction_top: DEDUCTION_KEYS.filter((k) => formData.get(`${k}_top`) === '1'),
    business_mode: formData.get('business_mode') === 'profit_first' ? 'profit_first' : 'lean',
    sweep_to: (['ask', ...DEDUCTION_KEYS] as string[]).includes(formData.get('sweep_to') as string)
      ? (formData.get('sweep_to') as string)
      : 'savings',
    updated_at: new Date().toISOString(),
  }

  await db.update(settings).set(updates).where(eq(settings.team_id, teamId))

  revalidatePath('/settings')
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Record what a finished month with no income was, for the stability score. Null clears the answer. */
export async function setIncomeMonthAnswer(month: string, answer: 'not_tracked' | 'no_earnings' | null) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid month')
  if (answer !== null && answer !== 'not_tracked' && answer !== 'no_earnings') throw new Error('Invalid answer')

  const teamId = await getWritableTeamId()

  const [current] = await db
    .select({ income_month_answers: settings.income_month_answers })
    .from(settings)
    .where(eq(settings.team_id, teamId))
    .limit(1)
  if (!current) throw new Error('Failed to read answers: not found')

  const answers: Record<string, string> = { ...((current.income_month_answers as Record<string, string> | null) ?? {}) }
  if (answer) answers[month] = answer
  else delete answers[month]

  // An update that matches no rows doesn't error, so ask for the row back
  const updated = await db
    .update(settings)
    .set({ income_month_answers: answers, updated_at: new Date().toISOString() })
    .where(eq(settings.team_id, teamId))
    .returning({ id: settings.id })
  if (!updated.length) throw new Error('Not allowed to save answers')

  revalidatePath('/')
}

// ── Accounts CRUD ────────────────────────────────────────────────────────────

export async function getAccounts(): Promise<Account[]> {
  const teamId = await getUserTeamId()

  return (await db
    .select()
    .from(accounts)
    .where(eq(accounts.team_id, teamId))
    .orderBy(asc(accounts.sort_order))) as Account[]
}

export async function createAccount(name: string) {
  const teamId = await getWritableTeamId()

  // Get next sort_order
  const existing = await db
    .select({ sort_order: accounts.sort_order })
    .from(accounts)
    .where(eq(accounts.team_id, teamId))
    .orderBy(desc(accounts.sort_order))
    .limit(1)

  const nextOrder = existing.length > 0 ? existing[0].sort_order + 1 : 0

  await db.insert(accounts).values({ team_id: teamId, name, sort_order: nextOrder })

  revalidatePath('/settings')
  revalidatePath('/base-budget')
}

export async function updateAccount(id: string, name: string) {
  const teamId = await getWritableTeamId()

  // Old name → so we can propagate the rename across denormalized text columns.
  const [existing] = await db
    .select({ name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.id, id), eq(accounts.team_id, teamId)))
  const from = existing?.name ?? null

  await db
    .update(accounts)
    .set({ name, updated_at: new Date().toISOString() })
    .where(and(eq(accounts.id, id), eq(accounts.team_id, teamId)))

  // Account names are stored as text on expenses + settings — keep them in sync.
  if (from && from !== name) {
    const now = new Date().toISOString()
    await db.update(base_budget_items)
      .set({ account: name, updated_at: now })
      .where(and(eq(base_budget_items.team_id, teamId), eq(base_budget_items.account, from)))
    await db.update(period_expenses)
      .set({ account: name, updated_at: now })
      .where(and(eq(period_expenses.team_id, teamId), eq(period_expenses.account, from)))

    const [s] = await db
      .select({
        tithe_account: settings.tithe_account,
        savings_account: settings.savings_account,
        tax_account: settings.tax_account,
        profit_account: settings.profit_account,
        fun_money_account: settings.fun_money_account,
      })
      .from(settings)
      .where(eq(settings.team_id, teamId))
    if (s) {
      const patch: Record<string, string> = {}
      for (const k of ['tithe_account', 'savings_account', 'tax_account', 'profit_account', 'fun_money_account'] as const) {
        if (s[k] === from) patch[k] = name
      }
      if (Object.keys(patch).length) {
        await db.update(settings)
          .set({ ...patch, updated_at: now })
          .where(eq(settings.team_id, teamId))
      }
    }
  }

  revalidatePath('/settings')
  revalidatePath('/base-budget')
  revalidatePath('/periods')
  revalidatePath('/')
}

export async function deleteAccount(id: string) {
  const teamId = await getWritableTeamId()

  await db.delete(accounts).where(and(eq(accounts.id, id), eq(accounts.team_id, teamId)))

  revalidatePath('/settings')
  revalidatePath('/base-budget')
}

export async function reorderAccounts(ids: string[]) {
  const teamId = await getWritableTeamId()

  for (let i = 0; i < ids.length; i++) {
    await db
      .update(accounts)
      .set({ sort_order: i, updated_at: new Date().toISOString() })
      .where(and(eq(accounts.id, ids[i]), eq(accounts.team_id, teamId)))
  }

  revalidatePath('/settings')
}

// ── Priority Categories CRUD ─────────────────────────────────────────────────

export async function getPriorityCategories(): Promise<PriorityCategoryRecord[]> {
  const teamId = await getUserTeamId()

  return (await db
    .select()
    .from(priority_categories)
    .where(eq(priority_categories.team_id, teamId))
    .orderBy(asc(priority_categories.sort_order))) as PriorityCategoryRecord[]
}

export async function createPriorityCategory(name: string, colorKey: string) {
  const teamId = await getWritableTeamId()

  const existing = await db
    .select({ sort_order: priority_categories.sort_order })
    .from(priority_categories)
    .where(eq(priority_categories.team_id, teamId))
    .orderBy(desc(priority_categories.sort_order))
    .limit(1)

  const nextOrder = existing.length > 0 ? existing[0].sort_order + 1 : 0

  await db
    .insert(priority_categories)
    .values({ team_id: teamId, name, color_key: colorKey, sort_order: nextOrder })

  revalidatePath('/settings')
  revalidatePath('/base-budget')
  revalidatePath('/upnext')
}

export async function updatePriorityCategory(id: string, name: string, colorKey: string) {
  const teamId = await getWritableTeamId()

  // Old name → so we can propagate the rename across denormalized text columns.
  const [existing] = await db
    .select({ name: priority_categories.name })
    .from(priority_categories)
    .where(and(eq(priority_categories.id, id), eq(priority_categories.team_id, teamId)))
  const from = existing?.name ?? null

  await db
    .update(priority_categories)
    .set({ name, color_key: colorKey, updated_at: new Date().toISOString() })
    .where(and(eq(priority_categories.id, id), eq(priority_categories.team_id, teamId)))

  // Category names are stored as text on expenses + requests — keep them in sync.
  if (from && from !== name) {
    const now = new Date().toISOString()
    await db.update(base_budget_items)
      .set({ priority_category: name, updated_at: now })
      .where(and(eq(base_budget_items.team_id, teamId), eq(base_budget_items.priority_category, from)))
    await db.update(period_expenses)
      .set({ priority_category: name, updated_at: now })
      .where(and(eq(period_expenses.team_id, teamId), eq(period_expenses.priority_category, from)))
    await db.update(budget_requests)
      .set({ priority_category: name, updated_at: now })
      .where(and(eq(budget_requests.team_id, teamId), eq(budget_requests.priority_category, from)))
  }

  revalidatePath('/settings')
  revalidatePath('/base-budget')
  revalidatePath('/upnext')
  revalidatePath('/periods')
}

export async function deletePriorityCategory(id: string) {
  const teamId = await getWritableTeamId()

  await db
    .delete(priority_categories)
    .where(and(eq(priority_categories.id, id), eq(priority_categories.team_id, teamId)))

  revalidatePath('/settings')
  revalidatePath('/base-budget')
  revalidatePath('/upnext')
}

export async function reorderPriorityCategories(ids: string[]) {
  const teamId = await getWritableTeamId()

  for (let i = 0; i < ids.length; i++) {
    await db
      .update(priority_categories)
      .set({ sort_order: i, updated_at: new Date().toISOString() })
      .where(and(eq(priority_categories.id, ids[i]), eq(priority_categories.team_id, teamId)))
  }

  revalidatePath('/settings')
}
