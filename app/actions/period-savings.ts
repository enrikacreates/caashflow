'use server'

import { and, eq } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'

const { period_savings_allocations, savings_goals } = schema

export async function upsertSavingsAllocation(
  periodId: string,
  savingsGoalId: string,
  amount: number
) {
  const teamId = await getWritableTeamId()
  const now = new Date().toISOString()

  try {
    await db
      .insert(period_savings_allocations)
      .values({
        period_id: periodId,
        team_id: teamId,
        savings_goal_id: savingsGoalId,
        amount,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [period_savings_allocations.period_id, period_savings_allocations.savings_goal_id],
        set: { team_id: teamId, amount, updated_at: now },
        // Only overwrite this team's row (RLS used to guarantee this)
        setWhere: eq(period_savings_allocations.team_id, teamId),
      })
  } catch (error) {
    throw new Error(`Failed to upsert savings allocation: ${(error as Error).message}`)
  }

  revalidatePath(`/periods/${periodId}`)
}

export async function applySavingsAllocations(
  periodId: string
): Promise<{ applied: Array<{ goalId: string; delta: number; isNowAchieved: boolean }> }> {
  const teamId = await getWritableTeamId()

  // Fetch all allocations for this period
  let allocations: (typeof period_savings_allocations.$inferSelect)[]
  try {
    allocations = await db
      .select()
      .from(period_savings_allocations)
      .where(and(eq(period_savings_allocations.period_id, periodId), eq(period_savings_allocations.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to fetch allocations: ${(error as Error).message}`)
  }
  if (allocations.length === 0) return { applied: [] }

  const applied: Array<{ goalId: string; delta: number; isNowAchieved: boolean }> = []

  for (const alloc of allocations) {
    const delta = alloc.amount - alloc.contributed
    if (delta === 0) continue

    // Fetch goal's current balance
    let goal: { current_amount: number; target_amount: number } | undefined
    try {
      ;[goal] = await db
        .select({ current_amount: savings_goals.current_amount, target_amount: savings_goals.target_amount })
        .from(savings_goals)
        .where(and(eq(savings_goals.id, alloc.savings_goal_id), eq(savings_goals.team_id, teamId)))
        .limit(1)
    } catch {
      continue
    }

    if (!goal) continue // goal may have been deleted

    const newAmount = Math.max(0, goal.current_amount + delta)
    const isNowAchieved = newAmount >= goal.target_amount && goal.current_amount < goal.target_amount

    // Update goal balance
    try {
      await db
        .update(savings_goals)
        .set({ current_amount: newAmount, updated_at: new Date().toISOString() })
        .where(and(eq(savings_goals.id, alloc.savings_goal_id), eq(savings_goals.team_id, teamId)))
    } catch {
      continue
    }

    // Update contributed to match amount (delta is now applied)
    try {
      await db
        .update(period_savings_allocations)
        .set({ contributed: alloc.amount, updated_at: new Date().toISOString() })
        .where(and(eq(period_savings_allocations.id, alloc.id), eq(period_savings_allocations.team_id, teamId)))
    } catch {
      continue
    }

    applied.push({ goalId: alloc.savings_goal_id, delta, isNowAchieved })
  }

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/savings')
  return { applied }
}

export async function removeSavingsAllocation(allocationId: string, periodId: string) {
  const teamId = await getWritableTeamId()

  try {
    await db
      .delete(period_savings_allocations)
      .where(and(eq(period_savings_allocations.id, allocationId), eq(period_savings_allocations.team_id, teamId)))
  } catch (error) {
    throw new Error(`Failed to remove savings allocation: ${(error as Error).message}`)
  }

  revalidatePath(`/periods/${periodId}`)
}
