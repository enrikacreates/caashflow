'use server'

import { db, schema } from '@/lib/db'
import type { BudgetRequest } from '@/lib/types'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { and, arrayContains, asc, desc, eq, ne, sql } from 'drizzle-orm'
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'

const { budget_requests, budget_periods, period_expenses, teams } = schema

// Cloudflare R2 (S3-compatible) — stores request images
const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
  },
})

/**
 * Remove a request image from R2 once no request points at it anymore. Old Supabase URLs
 * (and anything not on our R2) are skipped. image_url is free text the user can paste, so
 * only keys inside this team's own request folders are ever deleted. Best-effort.
 */
async function deleteRequestImage(teamId: string, url: string | null | undefined) {
  const base = process.env.R2_PUBLIC_URL
  if (!url || !base || !url.startsWith(`${base}/`)) return
  const key = url.slice(base.length + 1)
  const ours = key.startsWith(`requests/${teamId}/`) || (key.startsWith(`${teamId}/`) && !key.startsWith(`${teamId}/receipts/`))
  if (!ours) return
  try {
    const [stillUsed] = await db
      .select({ id: budget_requests.id })
      .from(budget_requests)
      .where(eq(budget_requests.image_url, url))
      .limit(1)
    if (stillUsed) return
    await r2.send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key }))
  } catch {
    // An orphaned image is harmless; don't fail the user's action over it
  }
}

export async function getBudgetRequests(): Promise<BudgetRequest[]> {
  const teamId = await getUserTeamId()

  return (await db
    .select()
    .from(budget_requests)
    .where(eq(budget_requests.team_id, teamId))
    .orderBy(asc(budget_requests.priority_category))) as BudgetRequest[]
}

/** Rename (or clear, if `to` is empty) a "who/what" value across every request that uses it. */
export async function renameRequestedFor(from: string, to: string) {
  const teamId = await getWritableTeamId()
  const t = to.trim()
  await db
    .update(budget_requests)
    .set({ requested_for: t || null, updated_at: new Date().toISOString() })
    .where(and(eq(budget_requests.team_id, teamId), eq(budget_requests.requested_for, from)))
  revalidatePath('/upnext')
}

/** Rename (or remove, if `to` is empty) a tag across every request that has it. */
export async function renameRequestTag(from: string, to: string) {
  const teamId = await getWritableTeamId()
  const t = to.trim()
  const data = await db
    .select({ id: budget_requests.id, tags: budget_requests.tags })
    .from(budget_requests)
    .where(and(eq(budget_requests.team_id, teamId), arrayContains(budget_requests.tags, [from])))
  for (const r of data) {
    const cur = r.tags ?? []
    const next = t
      ? [...new Set(cur.map((x) => (x === from ? t : x)))]
      : cur.filter((x) => x !== from)
    await db
      .update(budget_requests)
      .set({ tags: next, updated_at: new Date().toISOString() })
      .where(and(eq(budget_requests.id, r.id), eq(budget_requests.team_id, teamId)))
  }
  revalidatePath('/upnext')
}

/** Fast brain-dump: create a request from a parsed quick-add line (defaults P7 / requested). */
export async function quickAddRequest(name: string, requestedFor: string | null = null, amount = 0) {
  const teamId = await getWritableTeamId()
  const trimmed = name.trim()
  if (!trimmed) return
  await db.insert(budget_requests).values({
    team_id: teamId,
    name: trimmed.slice(0, 200),
    amount: amount || 0,
    requested_for: requestedFor?.trim() || null,
    priority_category: 'P7: UpNext',
    status: 'requested',
  })
  revalidatePath('/upnext')
  // Budget pages list requests too (Requests panel)
  revalidatePath('/periods/[periodId]', 'page')
}

export async function createBudgetRequest(formData: FormData) {
  const teamId = await getWritableTeamId()

  const request = {
    team_id: teamId,
    name: formData.get('name') as string,
    amount: parseFloat(formData.get('amount') as string) || 0,
    priority_category: formData.get('priority_category') as string,
    status: formData.get('status') as string || 'requested',
    tags: (formData.get('tags') as string || '').split(',').map(t => t.trim()).filter(Boolean),
    notes: formData.get('notes') as string || null,
    requested_for: (formData.get('requested_for') as string)?.trim() || null,
    image_url: (formData.get('image_url') as string)?.trim() || null,
    url: (formData.get('url') as string)?.trim() || null,
  }

  await db.insert(budget_requests).values(request)

  revalidatePath('/upnext')
}

export async function updateBudgetRequest(formData: FormData) {
  const teamId = await getWritableTeamId()
  const id = formData.get('id') as string

  // Optional override for the created_at date — lets the user reorder bulk-added
  // items in "Recently added" sort by nudging dates. Empty string = leave as-is.
  const createdRaw = (formData.get('created_at') as string ?? '').trim()
  const createdAtOverride = createdRaw ? new Date(createdRaw).toISOString() : null
  const updates: Partial<typeof budget_requests.$inferInsert> = {
    name: formData.get('name') as string,
    amount: parseFloat(formData.get('amount') as string) || 0,
    priority_category: formData.get('priority_category') as string,
    status: formData.get('status') as string || 'requested',
    tags: (formData.get('tags') as string || '').split(',').map(t => t.trim()).filter(Boolean),
    notes: formData.get('notes') as string || null,
    requested_for: (formData.get('requested_for') as string)?.trim() || null,
    image_url: (formData.get('image_url') as string)?.trim() || null,
    url: (formData.get('url') as string)?.trim() || null,
    updated_at: new Date().toISOString(),
  }
  if (createdAtOverride) updates.created_at = createdAtOverride

  const [before] = await db
    .select({ image_url: budget_requests.image_url })
    .from(budget_requests)
    .where(and(eq(budget_requests.id, id), eq(budget_requests.team_id, teamId)))

  await db
    .update(budget_requests)
    .set(updates)
    .where(and(eq(budget_requests.id, id), eq(budget_requests.team_id, teamId)))

  // Image replaced or removed: drop the old file
  if (before?.image_url && before.image_url !== updates.image_url) {
    await deleteRequestImage(teamId, before.image_url)
  }

  revalidatePath('/upnext')
}

export async function deleteBudgetRequest(id: string) {
  const teamId = await getWritableTeamId()

  const deleted = await db
    .delete(budget_requests)
    .where(and(eq(budget_requests.id, id), eq(budget_requests.team_id, teamId)))
    .returning({ image_url: budget_requests.image_url })

  await deleteRequestImage(teamId, deleted[0]?.image_url)

  revalidatePath('/upnext')
}

/** Upload a request image (file picker or camera) to Cloudflare R2; returns the public URL. */
export async function uploadRequestImage(formData: FormData): Promise<string> {
  const teamId = await getWritableTeamId()

  const file = formData.get('file') as File | null
  if (!file || file.size === 0) throw new Error('No file provided')

  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
  const key = `requests/${teamId}/${crypto.randomUUID()}.${ext}`

  await r2.send(
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      Body: Buffer.from(await file.arrayBuffer()),
      ContentType: file.type || undefined,
    })
  )

  return `${process.env.R2_PUBLIC_URL}/${key}`
}

/** Quick status change from the card. */
export async function setRequestStatus(id: string, status: string) {
  const teamId = await getWritableTeamId()
  await db
    .update(budget_requests)
    .set({ status, updated_at: new Date().toISOString() })
    .where(and(eq(budget_requests.id, id), eq(budget_requests.team_id, teamId)))
  revalidatePath('/upnext')
}

/** Tuck an UpNext item away without deleting it. */
export async function archiveRequest(id: string) {
  const teamId = await getWritableTeamId()
  const now = new Date().toISOString()
  await db
    .update(budget_requests)
    .set({ archived_at: now, updated_at: now })
    .where(and(eq(budget_requests.id, id), eq(budget_requests.team_id, teamId)))
  revalidatePath('/upnext')
}

/** Bring an item back to the list. A Got it item comes back as Up next. */
export async function restoreRequest(id: string) {
  const teamId = await getWritableTeamId()
  await db
    .update(budget_requests)
    .set({
      archived_at: null,
      status: sql`case when ${budget_requests.status} = 'obtained' then 'requested' else ${budget_requests.status} end`,
      updated_at: new Date().toISOString(),
    })
    .where(and(eq(budget_requests.id, id), eq(budget_requests.team_id, teamId)))
  revalidatePath('/upnext')
}

/** The team's latest active period — used to offer "Allocate to {period}". */
export async function getActivePeriodForRequests() {
  const teamId = await getUserTeamId()
  const [data] = await db
    .select({ id: budget_periods.id, period_name: budget_periods.period_name })
    .from(budget_periods)
    .where(and(eq(budget_periods.team_id, teamId), eq(budget_periods.status, 'active')))
    .orderBy(desc(budget_periods.period_month))
    .limit(1)
  return (data ?? null) as { id: string; period_name: string } | null
}

/** Drop a request into the active period's Extra (one-time) expenses, and mark it approved. */
export async function allocateRequestToPeriod(requestId: string, periodId: string) {
  const teamId = await getWritableTeamId()

  const [req] = await db
    .select({
      name: budget_requests.name,
      amount: budget_requests.amount,
      priority_category: budget_requests.priority_category,
      url: budget_requests.url,
    })
    .from(budget_requests)
    .where(and(eq(budget_requests.id, requestId), eq(budget_requests.team_id, teamId)))
  if (!req) throw new Error('Request not found')

  // The period must be this team's too (RLS used to guard this)
  const [period] = await db
    .select({ id: budget_periods.id })
    .from(budget_periods)
    .where(and(eq(budget_periods.id, periodId), eq(budget_periods.team_id, teamId)))
  if (!period) throw new Error('Failed to allocate request: budget not found')

  await db.insert(period_expenses).values({
    period_id: periodId,
    team_id: teamId,
    base_item_id: null,
    name: req.name,
    default_amount: Number(req.amount) || 0,
    priority_category: req.priority_category,
    pay_url: req.url ?? null,
    frequency: 'One-Time',
    pay_now: false,
  })

  await db
    .update(budget_requests)
    .set({ status: 'approved', updated_at: new Date().toISOString() })
    .where(and(eq(budget_requests.id, requestId), eq(budget_requests.team_id, teamId)))

  revalidatePath('/upnext')
  revalidatePath(`/periods/${periodId}`)
}

/* ─── Public (no-login) family request submission ───────────────────── */

/** Resolve a family slug → public-safe { id, name } (or null). */
export async function getPublicTeam(slug: string) {
  const [row] = await db
    .select({ id: teams.id, name: teams.name })
    .from(teams)
    .where(eq(teams.slug, (slug ?? '').toLowerCase()))
    .limit(1)
  return (row ?? null) as { id: string; name: string } | null
}

/** Public submit — only ever inserts one request into the family the slug names. */
export async function submitPublicRequest(formData: FormData) {
  const team = await getPublicTeam((formData.get('slug') as string) || '')
  if (!team) throw new Error('Unknown family')

  const name = ((formData.get('name') as string) || '').trim()
  if (!name) throw new Error('Name is required')

  await db.insert(budget_requests).values({
    team_id: team.id,
    name: name.slice(0, 200),
    amount: parseFloat(formData.get('amount') as string) || 0,
    requested_for: ((formData.get('requested_for') as string) || '').trim() || null,
    image_url: ((formData.get('image_url') as string) || '').trim() || null,
    notes: ((formData.get('notes') as string) || '').trim() || null,
    url: ((formData.get('url') as string) || '').trim() || null,
    status: 'requested',
    priority_category: 'P7: UpNext',
  })
}

/** Anonymous image upload for the public form (no team scoping). */
export async function uploadPublicRequestImage(formData: FormData): Promise<string> {
  const file = formData.get('file') as File | null
  if (!file || file.size === 0) throw new Error('No file provided')
  // Anyone can call this, so keep it to reasonably sized images
  if (!(file.type || '').startsWith('image/')) throw new Error('Image upload failed: not an image')
  if (file.size > 10 * 1024 * 1024) throw new Error('Image upload failed: file too large')

  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
  const key = `requests/public/${crypto.randomUUID()}.${ext}`

  await r2.send(
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      Body: Buffer.from(await file.arrayBuffer()),
      ContentType: file.type || undefined,
    })
  )

  return `${process.env.R2_PUBLIC_URL}/${key}`
}

/** Settings: set the family name + derive a unique shareable slug. */
export async function setFamilyName(formData: FormData) {
  const teamId = await getWritableTeamId()
  const name = ((formData.get('name') as string) || '').trim() || 'My Family'
  let slug =
    name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'family'

  const [clash] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.slug, slug), ne(teams.id, teamId)))
    .limit(1)
  if (clash) slug = `${slug}-${teamId.slice(0, 4)}`

  await db
    .update(teams)
    .set({ name, slug, updated_at: new Date().toISOString() })
    .where(eq(teams.id, teamId))

  revalidatePath('/settings')
  revalidatePath('/upnext')
}

/** Settings: current family name + share slug. */
export async function getFamilyShareInfo() {
  const teamId = await getUserTeamId()
  const [data] = await db
    .select({ name: teams.name, slug: teams.slug })
    .from(teams)
    .where(eq(teams.id, teamId))
    .limit(1)
  return (data ?? null) as { name: string; slug: string | null } | null
}
