import 'server-only'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '@/lib/db'

/**
 * Connected apps (e.g. Go-Go Magic List). Pairing: Settings shows a one-time code (10 minutes);
 * the other app redeems it at /api/connect/pair for a long-lived key. Only SHA-256 hashes of
 * the code and the key are stored, so a database leak gives neither.
 */

export const CONNECT_APPS: Record<string, string> = { gogo: 'Go-Go Magic List' }
export const PAIR_CODE_MINUTES = 10

// No 0/O, 1/I/L: easy to read off one screen and type into another.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/** A fresh pairing code, shown as XXXX-XXXX. */
export function newPairCode(): string {
  let c = ''
  for (let i = 0; i < 8; i++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return `${c.slice(0, 4)}-${c.slice(4)}`
}

/** What a typed code is compared as: upper case, letters and digits only. */
export const normalizePairCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '')

export const newConnectToken = () => `cfk_${randomBytes(32).toString('base64url')}`

export type ConnectedApp = { id: string; team_id: string; app: string }

/** The connected app behind a request's `Authorization: Bearer <key>`, or null. */
export async function authConnectedApp(request: Request): Promise<ConnectedApp | null> {
  const header = request.headers.get('authorization') ?? ''
  const m = /^Bearer\s+(cfk_[A-Za-z0-9_-]{20,})$/.exec(header.trim())
  if (!m) return null
  const [row] = await db
    .update(schema.connected_apps)
    .set({ last_used_at: new Date().toISOString() })
    .where(and(eq(schema.connected_apps.token_hash, sha256(m[1])), isNull(schema.connected_apps.revoked_at)))
    .returning({ id: schema.connected_apps.id, team_id: schema.connected_apps.team_id, app: schema.connected_apps.app })
  return row ?? null
}
