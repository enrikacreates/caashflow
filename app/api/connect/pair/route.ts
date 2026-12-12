import { NextResponse } from 'next/server'
import { and, eq, gt, isNull } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { CONNECT_APPS, newConnectToken, normalizePairCode, sha256 } from '@/lib/connect'

const ca = schema.connected_apps

/**
 * Redeem a pairing code from Settings → Connected apps for a long-lived key.
 * Body: { code: "ABCD-EFGH" }. Returns { token, app, family }. The key is shown only here.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { code?: unknown } | null
  const code = typeof body?.code === 'string' ? normalizePairCode(body.code) : ''
  if (code.length !== 8) return NextResponse.json({ error: 'Enter the 8-character code from Caashflow' }, { status: 400 })

  const token = newConnectToken()
  // One atomic update: a code works once, only before it expires, and never after revoke.
  const [row] = await db
    .update(ca)
    .set({ token_hash: sha256(token), pair_code_hash: null, pair_expires_at: null, paired_at: new Date().toISOString() })
    .where(and(
      eq(ca.pair_code_hash, sha256(code)),
      isNull(ca.token_hash),
      isNull(ca.revoked_at),
      gt(ca.pair_expires_at, new Date().toISOString()),
    ))
    .returning({ team_id: ca.team_id, app: ca.app })
  if (!row) return NextResponse.json({ error: 'That code is wrong or has expired. Make a new one in Caashflow.' }, { status: 400 })

  const [team] = await db.select({ name: schema.teams.name }).from(schema.teams).where(eq(schema.teams.id, row.team_id))
  return NextResponse.json({ token, app: CONNECT_APPS[row.app] ?? row.app, family: team?.name ?? null })
}
