'use server'

import { and, asc, eq } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import type { Debt } from '@/lib/types'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'

const { debts, base_budget_items } = schema

export async function getDebts(): Promise<Debt[]> {
  const teamId = await getUserTeamId()

  try {
    return await db
      .select()
      .from(debts)
      .where(eq(debts.team_id, teamId))
      .orderBy(asc(debts.is_paid_off), asc(debts.sort_order), asc(debts.created_at)) as Debt[]
  } catch (error) {
    throw new Error(`Failed to fetch debts: ${(error as Error).message}`)
  }
}

export async function createDebt(data: {
  name: string
  original_balance: number
  current_balance: number
  interest_rate: number | null
  minimum_payment: number | null
  due_day: number | null
  notes: string | null
}) {
  const teamId = await getWritableTeamId()

  let created: { id: string } | undefined
  try {
    ;[created] = await db
      .insert(debts)
      .values({ ...data, team_id: teamId })
      .returning({ id: debts.id })
  } catch (error) {
    throw new Error(`Failed to create debt: ${(error as Error).message}`)
  }
  if (!created) throw new Error('Failed to create debt: no row returned')
  revalidatePath('/debts')
  return { id: created.id as string }
}

export async function updateDebt(
  id: string,
  data: Partial<{
    name: string
    original_balance: number
    current_balance: number
    interest_rate: number | null
    minimum_payment: number | null
    due_day: number | null
    notes: string | null
  }>
) {
  const teamId = await getWritableTeamId()

  try {
    await db
      .update(debts)
      .set({ ...data, updated_at: new Date().toISOString() })
      .where(and(eq(debts.id, id), eq(debts.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to update debt: ${(error as Error).message}`)
  }
  revalidatePath('/debts')
}

export async function logPayment(id: string, amount: number) {
  const teamId = await getWritableTeamId()

  const [debt] = await db
    .select({ current_balance: debts.current_balance, minimum_payment: debts.minimum_payment })
    .from(debts)
    .where(and(eq(debts.id, id), eq(debts.team_id, teamId)))
    .limit(1)

  if (!debt) throw new Error('Debt not found')

  const newBalance = Math.max(0, debt.current_balance - amount)
  const exceedsMinimum =
    debt.minimum_payment !== null && amount > debt.minimum_payment

  try {
    await db
      .update(debts)
      .set({ current_balance: newBalance, updated_at: new Date().toISOString() })
      .where(and(eq(debts.id, id), eq(debts.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to log payment: ${(error as Error).message}`)
  }
  revalidatePath('/debts')
  return { newBalance, exceedsMinimum }
}

export async function markPaidOff(id: string) {
  const teamId = await getWritableTeamId()

  try {
    await db
      .update(debts)
      .set({
        is_paid_off: true,
        current_balance: 0,
        paid_off_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .where(and(eq(debts.id, id), eq(debts.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to mark debt as paid off: ${(error as Error).message}`)
  }
  revalidatePath('/debts')
}

export async function deleteDebt(id: string) {
  const teamId = await getWritableTeamId()

  try {
    await db.delete(debts).where(and(eq(debts.id, id), eq(debts.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to delete debt: ${(error as Error).message}`)
  }
  revalidatePath('/debts')
}

export async function setDebtBudgetItemLink(
  debtId: string,
  budgetItemId: string | null
) {
  const teamId = await getWritableTeamId()

  // Clear any existing link for this debt
  try {
    await db
      .update(base_budget_items)
      .set({ debt_id: null, updated_at: new Date().toISOString() })
      .where(and(eq(base_budget_items.debt_id, debtId), eq(base_budget_items.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to clear existing link: ${(error as Error).message}`)
  }

  if (budgetItemId) {
    try {
      await db
        .update(base_budget_items)
        .set({ debt_id: debtId, updated_at: new Date().toISOString() })
        .where(and(eq(base_budget_items.id, budgetItemId), eq(base_budget_items.team_id, teamId)))
    } catch (error) {
      throw new Error(`Failed to link budget item: ${(error as Error).message}`)
    }
  }

  revalidatePath('/debts')
  revalidatePath('/periods')
}
