import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { authConnectedApp } from '@/lib/connect'

/** A connected app disconnecting itself: its key stops working at once. */
export async function POST(request: Request) {
  const conn = await authConnectedApp(request)
  if (!conn) return NextResponse.json({ ok: true }) // already gone
  await db
    .update(schema.connected_apps)
    .set({ revoked_at: new Date().toISOString() })
    .where(eq(schema.connected_apps.id, conn.id))
  return NextResponse.json({ ok: true })
}
