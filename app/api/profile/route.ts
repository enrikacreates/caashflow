import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getAuthUser } from '@/lib/session'

export async function GET() {
  const user = await getAuthUser()

  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  const [profile] = await db
    .select({ display_name: schema.user_profiles.display_name, avatar_url: schema.user_profiles.avatar_url })
    .from(schema.user_profiles)
    .where(eq(schema.user_profiles.user_id, user.id))
    .limit(1)

  return NextResponse.json({
    display_name: profile?.display_name ?? null,
    avatar_url: profile?.avatar_url ?? null,
    email: user.email ?? null,
  })
}
