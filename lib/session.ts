import 'server-only'
import { cache } from 'react'
import { headers } from 'next/headers'
import { and, asc, eq, sql } from 'drizzle-orm'
import { auth } from '@/lib/auth'
import { db, schema } from '@/lib/db'

/** The signed-in user (Better Auth), checked once per request. Null when signed out. */
export const getAuthUser = cache(async () => {
  const s = await auth.api.getSession({ headers: await headers() })
  return s?.user ?? null
})

/**
 * The family (team) the signed-in user budgets in. Every server action calls this and
 * scopes every query to the id it returns: with no row-level security on our own database,
 * this check is the guard. Memoized per request, so a page render does it once.
 *
 * Someone signing up who isn't in a family yet gets a new one of their own (as the old
 * Supabase provision function did), with default settings.
 */
export const getUserTeamId = cache(async (): Promise<string> => {
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const [member] = await db
    .select({ team_id: schema.team_members.team_id })
    .from(schema.team_members)
    .where(eq(schema.team_members.user_id, user.id))
    .orderBy(asc(schema.team_members.created_at))
    .limit(1)
  if (member) return member.team_id

  return db.transaction(async (tx) => {
    // One at a time per user, so two tabs signing in together can't make two families
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${user.id}))`)
    const [again] = await tx
      .select({ team_id: schema.team_members.team_id })
      .from(schema.team_members)
      .where(eq(schema.team_members.user_id, user.id))
      .limit(1)
    if (again) return again.team_id
    const [team] = await tx.insert(schema.teams).values({ name: 'My Family' }).returning({ id: schema.teams.id })
    await tx.insert(schema.team_members).values({ team_id: team.id, user_id: user.id, role: 'owner', email: user.email })
    await tx.insert(schema.settings).values({ team_id: team.id }).onConflictDoNothing()
    return team.id
  })
})

/**
 * The family id for anything that changes data. Read-only members (team_members.access =
 * 'read') can look but not save; on Supabase row-level security enforced that, here this does.
 */
export const getWritableTeamId = cache(async (): Promise<string> => {
  const teamId = await getUserTeamId()
  const user = await getAuthUser()
  const [member] = await db
    .select({ access: schema.team_members.access, role: schema.team_members.role })
    .from(schema.team_members)
    .where(and(eq(schema.team_members.team_id, teamId), eq(schema.team_members.user_id, user!.id)))
    .limit(1)
  if (!member || (member.role !== 'owner' && member.access !== 'full')) {
    throw new Error('You have view-only access to this family budget')
  }
  return teamId
})
