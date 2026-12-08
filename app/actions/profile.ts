'use server'

import { eq } from 'drizzle-orm'
import { S3Client, PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3'
import { db, schema } from '@/lib/db'
import { getAuthUser } from '@/lib/session'
import type { UserProfile } from '@/lib/types'

const { user_profiles } = schema

// Cloudflare R2 (S3-compatible), same store as receipts; avatars live under avatars/<userId>/.
const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
  },
})

/** Delete every stored avatar for a user (any extension). */
async function deleteAvatarFiles(userId: string, keep?: string) {
  const listed = await r2.send(
    new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET_NAME, Prefix: `avatars/${userId}/` })
  )
  const keys = (listed.Contents ?? []).map((o) => o.Key).filter((k): k is string => !!k && k !== keep)
  if (keys.length === 0) return
  await r2.send(
    new DeleteObjectsCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Delete: { Objects: keys.map((Key) => ({ Key })) },
    })
  )
}

/* -------------------------------------------------------
 * GET PROFILE — returns current user's profile
 * ------------------------------------------------------- */
export async function getProfile(): Promise<UserProfile | null> {
  const user = await getAuthUser()
  if (!user) return null

  const [data] = await db.select().from(user_profiles).where(eq(user_profiles.user_id, user.id)).limit(1)

  if (!data) {
    // Auto-create profile if missing (for users created before migration)
    const [created] = await db
      .insert(user_profiles)
      .values({
        user_id: user.id,
        display_name: user.name || user.email?.split('@')[0] || null,
      })
      .onConflictDoNothing({ target: user_profiles.user_id })
      .returning()
    if (created) return created
    // Created by a parallel request in the meantime
    const [again] = await db.select().from(user_profiles).where(eq(user_profiles.user_id, user.id)).limit(1)
    return again ?? null
  }

  return data
}

/* -------------------------------------------------------
 * UPDATE PROFILE — update display name
 * ------------------------------------------------------- */
export async function updateProfile(formData: FormData) {
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const displayName = formData.get('display_name') as string | null

  await db
    .update(user_profiles)
    .set({
      display_name: displayName?.trim() || null,
      updated_at: new Date().toISOString(),
    })
    .where(eq(user_profiles.user_id, user.id))
}

/* -------------------------------------------------------
 * UPLOAD AVATAR — upload image to R2, update profile
 * ------------------------------------------------------- */
export async function uploadAvatar(formData: FormData) {
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const file = formData.get('avatar') as File
  if (!file || file.size === 0) throw new Error('No file provided')

  // Validate file type
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
  if (!allowedTypes.includes(file.type)) {
    throw new Error('Please upload a JPG, PNG, WebP, or GIF image')
  }

  // Validate file size (2MB max)
  if (file.size > 2 * 1024 * 1024) {
    throw new Error('Image must be under 2MB')
  }

  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
  const key = `avatars/${user.id}/avatar.${ext}`

  // Upload (same key replaces the existing one)
  await r2.send(
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      Body: Buffer.from(await file.arrayBuffer()),
      ContentType: file.type || undefined,
    })
  )
  // An earlier avatar with a different extension would otherwise linger
  await deleteAvatarFiles(user.id, key).catch(() => {})

  // Add cache-busting param
  const avatarUrl = `${process.env.R2_PUBLIC_URL}/${key}?v=${Date.now()}`

  // Update profile
  await db
    .update(user_profiles)
    .set({
      avatar_url: avatarUrl,
      updated_at: new Date().toISOString(),
    })
    .where(eq(user_profiles.user_id, user.id))

  return avatarUrl
}

/* -------------------------------------------------------
 * REMOVE AVATAR — delete from R2, clear profile
 * ------------------------------------------------------- */
export async function removeAvatar() {
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  // Delete all avatar files for this user
  await deleteAvatarFiles(user.id)

  // Clear avatar_url in profile
  await db
    .update(user_profiles)
    .set({
      avatar_url: null,
      updated_at: new Date().toISOString(),
    })
    .where(eq(user_profiles.user_id, user.id))
}
