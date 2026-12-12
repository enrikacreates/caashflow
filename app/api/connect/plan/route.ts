import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { authConnectedApp } from '@/lib/connect'

const { budget_periods: periods, period_expenses: pe, period_expense_adjustments: pea } = schema
const round2 = (n: number) => Math.round(n * 100) / 100

type Entry = { ref: string; label: string; amount: number }

/**
 * Add planned spends to a spending-tracker line. Body:
 *   { expense_id, entries: [{ ref, label, amount }] }
 * `ref` is the sending app's own id for the entry (e.g. "item:<id>" or "total:list:<id>").
 * Sending the same ref again updates a still-planned entry; one already checked off as spent
 * is left as it is. Planned entries don't count as spent until checked off in Caashflow.
 */
export async function POST(request: Request) {
  const conn = await authConnectedApp(request)
  if (!conn) return NextResponse.json({ error: 'Not connected' }, { status: 401 })

  const body = await request.json().catch(() => null) as { expense_id?: unknown; entries?: unknown } | null
  const expenseId = typeof body?.expense_id === 'string' ? body.expense_id : ''
  const raw = Array.isArray(body?.entries) ? body.entries : null
  if (!/^[0-9a-f-]{36}$/i.test(expenseId) || !raw || raw.length === 0 || raw.length > 500) {
    return NextResponse.json({ error: 'Send expense_id and 1 to 500 entries' }, { status: 400 })
  }
  const entries: Entry[] = []
  const seen = new Set<string>()
  for (const e of raw as Record<string, unknown>[]) {
    const ref = typeof e?.ref === 'string' ? e.ref.trim().slice(0, 200) : ''
    const label = typeof e?.label === 'string' ? e.label.trim().slice(0, 200) : ''
    const amount = typeof e?.amount === 'number' ? round2(e.amount) : NaN
    if (!ref || !Number.isFinite(amount) || amount < 0 || amount > 1_000_000) {
      return NextResponse.json({ error: 'Each entry needs a ref and an amount of 0 or more' }, { status: 400 })
    }
    if (seen.has(ref)) continue
    seen.add(ref)
    entries.push({ ref, label: label || 'Item', amount })
  }

  // The line must be this family's, in an open budget, and a plain spending tracker.
  const [line] = await db
    .select({ id: pe.id, period_id: pe.period_id, name: pe.name })
    .from(pe)
    .innerJoin(periods, eq(periods.id, pe.period_id))
    .where(and(
      eq(pe.id, expenseId),
      eq(pe.team_id, conn.team_id),
      eq(periods.status, 'active'),
      eq(pe.track_spending, true),
      eq(pe.is_split, false),
      isNull(pe.debt_id),
      isNull(pe.savings_goal_id),
    ))
  if (!line) return NextResponse.json({ error: 'That budget line was not found or is not a spending tracker' }, { status: 404 })

  const result = await db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: pea.id, source_ref: pea.source_ref, planned: pea.planned })
      .from(pea)
      .where(and(
        eq(pea.period_expense_id, line.id),
        eq(pea.team_id, conn.team_id),
        eq(pea.source, conn.app),
        inArray(pea.source_ref, entries.map((e) => e.ref)),
      ))
    const byRef = new Map(existing.map((r) => [r.source_ref as string, r]))

    const [last] = await tx
      .select({ sort_order: pea.sort_order })
      .from(pea)
      .where(and(eq(pea.period_expense_id, line.id), eq(pea.team_id, conn.team_id)))
      .orderBy(desc(pea.sort_order))
      .limit(1)
    let nextOrder = (last?.sort_order ?? -1) + 1

    let added = 0, updated = 0, kept = 0
    const now = new Date().toISOString()
    const inserts: (typeof pea.$inferInsert)[] = []
    for (const e of entries) {
      const row = byRef.get(e.ref)
      if (!row) {
        inserts.push({
          team_id: conn.team_id, period_expense_id: line.id, amount: e.amount, note: e.label,
          planned: true, source: conn.app, source_ref: e.ref, sort_order: nextOrder++,
        })
        added++
      } else if (row.planned) {
        await tx.update(pea).set({ amount: e.amount, note: e.label, updated_at: now }).where(eq(pea.id, row.id))
        updated++
      } else {
        kept++ // already checked off as spent in Caashflow: leave it
      }
    }
    if (inserts.length) await tx.insert(pea).values(inserts)
    return { added, updated, kept }
  })

  revalidatePath(`/periods/${line.period_id}`)
  revalidatePath('/periods')
  revalidatePath('/')
  return NextResponse.json({ ok: true, line: line.name, ...result })
}
