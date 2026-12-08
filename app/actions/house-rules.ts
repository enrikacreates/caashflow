'use server'

import { db, schema } from '@/lib/db'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { and, asc, desc, eq } from 'drizzle-orm'
import type { HouseRule } from '@/lib/types'

const { house_rules, settings } = schema

const DEFAULT_RULES = ['Tithe', 'Save', 'Give', 'Pay down debt', 'Eat at home']

function cleanText(text: string): string {
  const t = text.trim().slice(0, 140)
  if (!t) throw new Error('A rule needs some words')
  return t
}

/**
 * The team's house rules, in order. The first load seeds the defaults; claiming the
 * settings flag first means two tabs loading at once can't seed twice, and deleting
 * every rule later doesn't bring the defaults back.
 */
export async function getHouseRules(): Promise<HouseRule[]> {
  const teamId = await getUserTeamId()

  const claimed = await db
    .update(settings)
    .set({ house_rules_seeded: true })
    .where(and(eq(settings.team_id, teamId), eq(settings.house_rules_seeded, false)))
    .returning({ id: settings.id })
  if (claimed.length) {
    await db
      .insert(house_rules)
      .values(DEFAULT_RULES.map((text, i) => ({ team_id: teamId, text, sort_order: i })))
  }

  return db
    .select()
    .from(house_rules)
    .where(eq(house_rules.team_id, teamId))
    .orderBy(asc(house_rules.sort_order), asc(house_rules.created_at))
}

export async function addHouseRule(text: string): Promise<HouseRule> {
  const teamId = await getWritableTeamId()

  const [last] = await db
    .select({ sort_order: house_rules.sort_order })
    .from(house_rules)
    .where(eq(house_rules.team_id, teamId))
    .orderBy(desc(house_rules.sort_order))
    .limit(1)

  const [row] = await db
    .insert(house_rules)
    .values({ team_id: teamId, text: cleanText(text), sort_order: (last?.sort_order ?? -1) + 1 })
    .returning()
  if (!row) throw new Error('Failed to add rule')
  return row
}

export async function updateHouseRule(id: string, text: string) {
  const teamId = await getWritableTeamId()

  await db
    .update(house_rules)
    .set({ text: cleanText(text), updated_at: new Date().toISOString() })
    .where(and(eq(house_rules.id, id), eq(house_rules.team_id, teamId)))
}

export async function removeHouseRule(id: string) {
  const teamId = await getWritableTeamId()

  await db.delete(house_rules).where(and(eq(house_rules.id, id), eq(house_rules.team_id, teamId)))
}

/** Save a new order: `ids` top to bottom. */
export async function reorderHouseRules(ids: string[]) {
  const teamId = await getWritableTeamId()

  const now = new Date().toISOString()
  await Promise.all(
    ids.map((id, i) =>
      db
        .update(house_rules)
        .set({ sort_order: i, updated_at: now })
        .where(and(eq(house_rules.id, id), eq(house_rules.team_id, teamId)))
    )
  )
}
