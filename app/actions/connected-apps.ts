'use server'

import { and, desc, eq, isNull, lt, or } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { db, schema } from '@/lib/db'
import { getAuthUser, getUserTeamId, getWritableTeamId } from '@/lib/session'
import { CONNECT_APPS, PAIR_CODE_MINUTES, newPairCode, normalizePairCode, sha256 } from '@/lib/connect'

const ca = schema.connected_apps

export type ConnectedAppRow = {
  id: string
  app: string
  app_name: string
  paired_at: string | null
  last_used_at: string | null
}

/** This family's paired (not revoked) apps, for Settings. */
export async function getConnectedApps(): Promise<ConnectedAppRow[]> {
  const teamId = await getUserTeamId()
  const rows = await db
    .select({ id: ca.id, app: ca.app, paired_at: ca.paired_at, last_used_at: ca.last_used_at, token_hash: ca.token_hash })
    .from(ca)
    .where(and(eq(ca.team_id, teamId), isNull(ca.revoked_at)))
    .orderBy(desc(ca.created_at))
  return rows
    .filter((r) => r.token_hash)
    .map((r) => ({ id: r.id, app: r.app, app_name: CONNECT_APPS[r.app] ?? r.app, paired_at: r.paired_at, last_used_at: r.last_used_at }))
}

/** Start pairing: returns a one-time code (shown once) that the other app redeems within 10 minutes. */
export async function createPairCode(app: string): Promise<{ code: string; expiresAt: string }> {
  if (!CONNECT_APPS[app]) throw new Error('Unknown app')
  const teamId = await getWritableTeamId()
  const user = await getAuthUser()

  // Clear this family's unredeemed codes, so only the newest one works.
  await db.delete(ca).where(and(
    eq(ca.team_id, teamId),
    isNull(ca.token_hash),
    or(isNull(ca.pair_expires_at), lt(ca.pair_expires_at, new Date(Date.now() + 60 * 60 * 1000).toISOString())),
  ))

  const code = newPairCode()
  const expiresAt = new Date(Date.now() + PAIR_CODE_MINUTES * 60 * 1000).toISOString()
  await db.insert(ca).values({
    team_id: teamId,
    app,
    pair_code_hash: sha256(normalizePairCode(code)),
    pair_expires_at: expiresAt,
    created_by: user?.id ?? null,
  })
  return { code, expiresAt }
}

/** Disconnect an app: its key stops working at once. */
export async function revokeConnectedApp(id: string) {
  const teamId = await getWritableTeamId()
  await db
    .update(ca)
    .set({ revoked_at: new Date().toISOString(), pair_code_hash: null })
    .where(and(eq(ca.id, id), eq(ca.team_id, teamId)))
  revalidatePath('/settings')
}
