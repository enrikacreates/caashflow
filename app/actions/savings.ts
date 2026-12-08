'use server'

import { and, asc, desc, eq } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import type { SavingsGoal } from '@/lib/types'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'

const { savings_goals, savings_goal_adjustments, base_budget_items } = schema

export async function getSavingsGoals(): Promise<SavingsGoal[]> {
  const teamId = await getUserTeamId()

  try {
    return await db
      .select()
      .from(savings_goals)
      .where(eq(savings_goals.team_id, teamId))
      .orderBy(asc(savings_goals.is_achieved), asc(savings_goals.sort_order), asc(savings_goals.created_at)) as SavingsGoal[]
  } catch (error) {
    throw new Error(`Failed to fetch savings goals: ${(error as Error).message}`)
  }
}

export async function createSavingsGoal(data: {
  name: string
  goal_type: 'purchase' | 'fund'
  target_amount: number
  current_amount: number
  monthly_contribution: number | null
  target_date: string | null
  notes: string | null
}) {
  const teamId = await getWritableTeamId()

  let created: { id: string } | undefined
  try {
    ;[created] = await db
      .insert(savings_goals)
      .values({ ...data, team_id: teamId })
      .returning({ id: savings_goals.id })
  } catch (error) {
    throw new Error(`Failed to create savings goal: ${(error as Error).message}`)
  }
  if (!created) throw new Error('Failed to create savings goal: no row returned')
  revalidatePath('/savings')
  return { id: created.id as string }
}

export async function updateSavingsGoal(
  id: string,
  data: Partial<{
    name: string
    goal_type: 'purchase' | 'fund'
    target_amount: number
    current_amount: number
    monthly_contribution: number | null
    target_date: string | null
    notes: string | null
  }>
) {
  const teamId = await getWritableTeamId()

  try {
    await db
      .update(savings_goals)
      .set({ ...data, updated_at: new Date().toISOString() })
      .where(and(eq(savings_goals.id, id), eq(savings_goals.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to update savings goal: ${(error as Error).message}`)
  }
  revalidatePath('/savings')
}

/** All adjustment-ledger entries for the household's goals (newest first). */
export async function getSavingsAdjustments() {
  const teamId = await getUserTeamId()

  try {
    return await db
      .select()
      .from(savings_goal_adjustments)
      .where(eq(savings_goal_adjustments.team_id, teamId))
      .orderBy(desc(savings_goal_adjustments.created_at))
  } catch (error) {
    throw new Error(`Failed to fetch savings adjustments: ${(error as Error).message}`)
  }
}

/** Adjust a goal's balance by a signed amount with an optional note; logs a ledger entry. */
export async function addSavingsAdjustment(id: string, amount: number, note: string | null) {
  const teamId = await getWritableTeamId()

  const [goal] = await db
    .select({
      current_amount: savings_goals.current_amount,
      target_amount: savings_goals.target_amount,
      monthly_contribution: savings_goals.monthly_contribution,
    })
    .from(savings_goals)
    .where(and(eq(savings_goals.id, id), eq(savings_goals.team_id, teamId)))
    .limit(1)

  if (!goal) throw new Error('Savings goal not found')

  const newAmount = goal.current_amount + amount
  const exceedsMonthly =
    goal.monthly_contribution !== null && amount > goal.monthly_contribution
  const isNowAchieved = newAmount >= goal.target_amount

  try {
    await db
      .insert(savings_goal_adjustments)
      .values({ team_id: teamId, savings_goal_id: id, amount, note: note?.trim() || null })
  } catch (error) {
    throw new Error(`Failed to log adjustment: ${(error as Error).message}`)
  }

  try {
    await db
      .update(savings_goals)
      .set({ current_amount: newAmount, updated_at: new Date().toISOString() })
      .where(and(eq(savings_goals.id, id), eq(savings_goals.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to adjust balance: ${(error as Error).message}`)
  }
  revalidatePath('/savings')
  return { newAmount, exceedsMonthly, isNowAchieved }
}

/** Undo a ledger entry — removes it and reverses its effect on the goal balance. */
export async function removeSavingsAdjustment(adjustmentId: string) {
  const teamId = await getWritableTeamId()

  const [adj] = await db
    .select({
      savings_goal_id: savings_goal_adjustments.savings_goal_id,
      amount: savings_goal_adjustments.amount,
    })
    .from(savings_goal_adjustments)
    .where(and(eq(savings_goal_adjustments.id, adjustmentId), eq(savings_goal_adjustments.team_id, teamId)))
    .limit(1)
  if (!adj) throw new Error('Adjustment not found')

  const [goal] = await db
    .select({ current_amount: savings_goals.current_amount })
    .from(savings_goals)
    .where(and(eq(savings_goals.id, adj.savings_goal_id), eq(savings_goals.team_id, teamId)))
    .limit(1)

  try {
    await db
      .delete(savings_goal_adjustments)
      .where(and(eq(savings_goal_adjustments.id, adjustmentId), eq(savings_goal_adjustments.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to remove adjustment: ${(error as Error).message}`)
  }

  if (goal) {
    await db
      .update(savings_goals)
      .set({ current_amount: goal.current_amount - adj.amount, updated_at: new Date().toISOString() })
      .where(and(eq(savings_goals.id, adj.savings_goal_id), eq(savings_goals.team_id, teamId)))
  }

  revalidatePath('/savings')
}

export async function markAchieved(id: string) {
  const teamId = await getWritableTeamId()

  try {
    await db
      .update(savings_goals)
      .set({
        is_achieved: true,
        achieved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .where(and(eq(savings_goals.id, id), eq(savings_goals.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to mark goal as achieved: ${(error as Error).message}`)
  }
  revalidatePath('/savings')
}

export async function deleteSavingsGoal(id: string) {
  const teamId = await getWritableTeamId()

  try {
    await db
      .delete(savings_goals)
      .where(and(eq(savings_goals.id, id), eq(savings_goals.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to delete savings goal: ${(error as Error).message}`)
  }
  revalidatePath('/savings')
}

export async function setSavingsGoalBudgetItemLink(
  goalId: string,
  budgetItemId: string | null
) {
  const teamId = await getWritableTeamId()

  // Clear any existing link for this goal
  try {
    await db
      .update(base_budget_items)
      .set({ savings_goal_id: null, updated_at: new Date().toISOString() })
      .where(and(eq(base_budget_items.savings_goal_id, goalId), eq(base_budget_items.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to clear existing link: ${(error as Error).message}`)
  }

  if (budgetItemId) {
    try {
      await db
        .update(base_budget_items)
        .set({ savings_goal_id: goalId, updated_at: new Date().toISOString() })
        .where(and(eq(base_budget_items.id, budgetItemId), eq(base_budget_items.team_id, teamId)))
    } catch (error) {
      throw new Error(`Failed to link budget item: ${(error as Error).message}`)
    }
  }

  revalidatePath('/savings')
  revalidatePath('/periods')
}
