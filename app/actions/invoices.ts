'use server'

import { db, schema } from '@/lib/db'
import type { Invoice } from '@/lib/types'
import { getUserTeamId, getWritableTeamId } from '@/lib/session'
import { revalidatePath } from 'next/cache'
import { and, count, desc, eq } from 'drizzle-orm'

const { invoices, period_linked_invoices, budget_periods } = schema

export async function getInvoices(): Promise<Invoice[]> {
  const teamId = await getUserTeamId()

  const rows = await db.query.invoices.findMany({
    where: eq(invoices.team_id, teamId),
    orderBy: desc(invoices.created_at),
    with: {
      period_linked_invoices: {
        columns: { period_id: true },
        with: { budget_period: { columns: { id: true, period_name: true } } },
      },
    },
  })

  // Keep the old Supabase shape: period_linked_invoices[].budget_periods
  return rows.map(({ period_linked_invoices: links, ...inv }) => ({
    ...inv,
    period_linked_invoices: links.map((l) => ({ period_id: l.period_id, budget_periods: l.budget_period })),
  })) as Invoice[]
}

export async function createInvoice(formData: FormData) {
  const teamId = await getWritableTeamId()

  const invoice = {
    team_id: teamId,
    client_name: formData.get('client_name') as string,
    project_name: formData.get('project_name') as string || null,
    amount: parseFloat(formData.get('amount') as string) || 0,
    status: formData.get('status') as string || 'projected',
    projected_date: formData.get('projected_date') as string || null,
    actual_received_date: formData.get('actual_received_date') as string || null,
    month: formData.get('month') as string || null,
  }

  await db.insert(invoices).values(invoice)

  revalidatePath('/cashflow')
  revalidatePath('/invoices')
}

export async function updateInvoice(formData: FormData) {
  const teamId = await getWritableTeamId()
  const id = formData.get('id') as string

  const updates = {
    client_name: formData.get('client_name') as string,
    project_name: formData.get('project_name') as string || null,
    amount: parseFloat(formData.get('amount') as string) || 0,
    status: formData.get('status') as string || 'projected',
    projected_date: formData.get('projected_date') as string || null,
    actual_received_date: formData.get('actual_received_date') as string || null,
    month: formData.get('month') as string || null,
    updated_at: new Date().toISOString(),
  }

  await db
    .update(invoices)
    .set(updates)
    .where(and(eq(invoices.id, id), eq(invoices.team_id, teamId)))

  revalidatePath('/cashflow')
  revalidatePath('/invoices')
}

/**
 * Add an income row to a budget period in one click — works regardless of current status.
 * Marks the income received (sets received date if missing), flags it budgeted, and links it
 * to the period (idempotent: skips the link if it already exists).
 */
export async function addIncomeToBudget(invoiceId: string, periodId: string) {
  const teamId = await getWritableTeamId()

  const [invoice] = await db
    .select({ actual_received_date: invoices.actual_received_date })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.team_id, teamId)))
  if (!invoice) throw new Error('Failed to load income: not found')

  // period_linked_invoices has no team_id (RLS used to scope it), so make sure the period is ours
  const [period] = await db
    .select({ id: budget_periods.id })
    .from(budget_periods)
    .where(and(eq(budget_periods.id, periodId), eq(budget_periods.team_id, teamId)))
  if (!period) throw new Error('Failed to link income to budget: budget not found')

  const today = new Date().toISOString().slice(0, 10)
  await db
    .update(invoices)
    .set({
      status: 'received',
      actual_received_date: invoice.actual_received_date ?? today,
      budgeted: true,
      updated_at: new Date().toISOString(),
    })
    .where(and(eq(invoices.id, invoiceId), eq(invoices.team_id, teamId)))

  // Link to the period unless it's already linked
  const [{ n }] = await db
    .select({ n: count() })
    .from(period_linked_invoices)
    .where(and(eq(period_linked_invoices.period_id, periodId), eq(period_linked_invoices.invoice_id, invoiceId)))

  if (n === 0) {
    await db.insert(period_linked_invoices).values({ period_id: periodId, invoice_id: invoiceId })
  }

  revalidatePath('/cashflow')
  revalidatePath('/invoices')
  revalidatePath('/periods')
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

export async function updateInvoiceStatus(id: string, status: 'projected' | 'sent' | 'received') {
  const teamId = await getWritableTeamId()

  const updates: Partial<typeof invoices.$inferInsert> = { status, updated_at: new Date().toISOString() }
  // Stamp a received date when moving to received and one isn't set yet.
  if (status === 'received') {
    const [existing] = await db
      .select({ actual_received_date: invoices.actual_received_date })
      .from(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.team_id, teamId)))
    if (!existing?.actual_received_date) updates.actual_received_date = new Date().toISOString().slice(0, 10)
  }

  await db
    .update(invoices)
    .set(updates)
    .where(and(eq(invoices.id, id), eq(invoices.team_id, teamId)))

  revalidatePath('/cashflow')
  revalidatePath('/invoices')
}

export async function deleteInvoice(id: string) {
  const teamId = await getWritableTeamId()

  await db.delete(invoices).where(and(eq(invoices.id, id), eq(invoices.team_id, teamId)))

  revalidatePath('/cashflow')
  revalidatePath('/invoices')
}
