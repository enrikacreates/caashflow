'use server'

import { and, asc, count, desc, eq, getTableColumns, inArray, isNotNull, isNull, ne } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getWritableTeamId } from '@/lib/session'
import { syncEventCover, uncoverEventLines } from '@/lib/event-cover'
import { revalidatePath } from 'next/cache'
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import Anthropic from '@anthropic-ai/sdk'
import { DEDUCTION_KEYS } from '@/lib/calculations'
import type { PeriodExpenseTransfer, DeductionKey, IncomeType } from '@/lib/types'

const {
  period_expenses: pe,
  period_expense_payments: pep,
  period_expense_adjustments: pea,
  period_expense_transfers: pet,
  debts,
  savings_goals: goals,
  budget_sessions: sessions,
  budget_periods: periods,
  period_account_transfers: pat,
  period_adjustments: padj,
  base_budget_items: baseItems,
  period_linked_invoices: pli,
  period_manual_income: pmi,
  invoices,
  bill_payments: billPayments,
} = schema

type ExpenseInsert = typeof pe.$inferInsert
type PaymentInsert = typeof pep.$inferInsert

const round2 = (n: number) => Math.round(n * 100) / 100

/** This team's budget ids, as a subquery: tables without a team_id are scoped through their period. */
const teamPeriodIds = (teamId: string) => db.select({ id: periods.id }).from(periods).where(eq(periods.team_id, teamId))

/**
 * Keep only real period_expenses columns from a caller-supplied update (never id or team_id).
 * Supabase rejected unknown columns; drizzle would drop them silently, so we reject them here.
 */
function expenseUpdateFrom(data: Record<string, unknown>, errorPrefix: string): Partial<ExpenseInsert> {
  const columns = getTableColumns(pe)
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data)) {
    if (key === 'id' || key === 'team_id' || !(key in columns)) {
      throw new Error(`${errorPrefix}: unknown field "${key}"`)
    }
    out[key] = value
  }
  return out as Partial<ExpenseInsert>
}

// Cloudflare R2 (S3-compatible) — shared image store; receipts live under a receipts/ prefix.
const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
  },
})

/** Upload a receipt photo for a spend entry; returns its public URL. */
export async function uploadReceiptImage(formData: FormData): Promise<string> {
  const teamId = await getWritableTeamId()
  const file = formData.get('file') as File | null
  if (!file || file.size === 0) throw new Error('No file provided')

  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
  const key = `${teamId}/receipts/${crypto.randomUUID()}.${ext}`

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

/**
 * Read the grand total off a receipt photo via Claude vision. Returns null when the key is
 * unset or the total can't be parsed — callers fall back to manual entry.
 */
export async function extractReceiptTotal(imageUrl: string): Promise<number | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey || !imageUrl) return null
  try {
    const anthropic = new Anthropic({ apiKey })
    const msg = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 32,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'url', url: imageUrl } },
            {
              type: 'text',
              text: 'This image is a purchase receipt. Reply with ONLY the final grand total as a plain number — no currency symbol, no words (e.g. 42.18). If you cannot determine a total, reply exactly: none',
            },
          ],
        },
      ],
    })
    const block = msg.content.find((b) => b.type === 'text')
    const text = block && 'text' in block ? block.text.trim() : ''
    const num = parseFloat(text.replace(/[^0-9.]/g, ''))
    return Number.isFinite(num) && num > 0 ? round2(num) : null
  } catch (err) {
    console.error('Receipt OCR failed', err)
    return null
  }
}

export async function markExpensePaid(expenseId: string): Promise<{
  exceedsMinimum: boolean
  savingsExceedsMonthly: boolean
  savingsAchieved: boolean
}> {
  const teamId = await getWritableTeamId()

  // Fetch the expense to check for linked debt or savings goal
  const [expense] = await db
    .select({
      debt_id: pe.debt_id,
      savings_goal_id: pe.savings_goal_id,
      amount_override: pe.amount_override,
      default_amount: pe.default_amount,
      paid_amount: pe.paid_amount,
      period_id: pe.period_id,
    })
    .from(pe)
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))

  if (!expense) throw new Error('Expense not found')

  const effectiveAmount = expense.amount_override ?? expense.default_amount

  // Mark as paid and set paid_amount to full effective amount
  await db
    .update(pe)
    .set({ paid: true, paid_amount: effectiveAmount, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))

  let exceedsMinimum = false
  let savingsExceedsMonthly = false
  let savingsAchieved = false

  // Delta = what's newly being paid (avoid double-counting on re-check)
  const paymentDelta = effectiveAmount - (expense.paid_amount ?? 0)
  const paymentAmount = effectiveAmount

  if (expense.debt_id && paymentDelta > 0) {
    const [debt] = await db
      .select({ current_balance: debts.current_balance, minimum_payment: debts.minimum_payment })
      .from(debts)
      .where(and(eq(debts.id, expense.debt_id), eq(debts.team_id, teamId)))

    if (debt) {
      const newBalance = Math.max(0, debt.current_balance - paymentDelta)
      exceedsMinimum =
        debt.minimum_payment !== null && paymentAmount > debt.minimum_payment

      await db
        .update(debts)
        .set({ current_balance: newBalance, updated_at: new Date().toISOString() })
        .where(and(eq(debts.id, expense.debt_id), eq(debts.team_id, teamId)))

      revalidatePath('/debts')
    }
  }

  if (expense.savings_goal_id && paymentDelta > 0) {
    const [goal] = await db
      .select({
        current_amount: goals.current_amount,
        target_amount: goals.target_amount,
        monthly_contribution: goals.monthly_contribution,
      })
      .from(goals)
      .where(and(eq(goals.id, expense.savings_goal_id), eq(goals.team_id, teamId)))

    if (goal) {
      const newAmount = goal.current_amount + paymentDelta
      savingsExceedsMonthly =
        goal.monthly_contribution !== null && paymentAmount > goal.monthly_contribution
      savingsAchieved = newAmount >= goal.target_amount

      await db
        .update(goals)
        .set({ current_amount: newAmount, updated_at: new Date().toISOString() })
        .where(and(eq(goals.id, expense.savings_goal_id), eq(goals.team_id, teamId)))

      revalidatePath('/savings')
    }
  }

  await syncEventCover(teamId, expenseId)

  revalidatePath(`/periods/${expense.period_id}`)
  revalidatePath('/periods')
  return { exceedsMinimum, savingsExceedsMonthly, savingsAchieved }
}

export async function updateExpenseField(
  expenseId: string,
  field: string,
  value: boolean | number | string | null
) {
  const teamId = await getWritableTeamId()

  const [data] = await db
    .update(pe)
    .set({ ...expenseUpdateFrom({ [field]: value }, 'Failed to update expense field'), updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
    .returning({ period_id: pe.period_id })

  if (!data) throw new Error('Failed to update expense field: expense not found')
  await syncEventCover(teamId, expenseId)

  revalidatePath('/periods')
  if (data?.period_id) revalidatePath(`/periods/${data.period_id}`)
  revalidatePath('/')
}

/**
 * Edit a period expense's details in place (this budget's copy).
 * Pass `alsoMasterBaseItemId` to also apply the same edits to the recurring
 * baseline template (base_budget_items) — so future budgets inherit them too.
 */
export async function updatePeriodExpenseDetails(
  expenseId: string,
  fields: {
    name: string
    default_amount: number
    account: string | null
    priority_category: string | null
    due_day: number | null
    pay_url: string | null
    notes: string | null
    track_spending: boolean
    cost_type?: 'cogs' | 'overhead' | null
  },
  alsoMasterBaseItemId?: string | null
) {
  const teamId = await getWritableTeamId()

  const [data] = await db
    .update(pe)
    .set({ ...fields, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
    .returning({ period_id: pe.period_id })

  if (!data) throw new Error('Failed to update expense: expense not found')

  if (alsoMasterBaseItemId) {
    await db
      .update(baseItems)
      .set({ ...fields, updated_at: new Date().toISOString() })
      .where(and(eq(baseItems.id, alsoMasterBaseItemId), eq(baseItems.team_id, teamId)))
    revalidatePath('/base-budget')
  }

  revalidatePath('/periods')
  if (data?.period_id) revalidatePath(`/periods/${data.period_id}`)
  revalidatePath('/')
}

export async function updateExpenseBulk(
  expenseId: string,
  data: Record<string, unknown>
) {
  const teamId = await getWritableTeamId()

  await db
    .update(pe)
    .set({ ...expenseUpdateFrom(data, 'Failed to bulk update expense'), updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  await syncEventCover(teamId, expenseId)

  revalidatePath('/periods')
}

/** Mark (or clear) a deduction type (tithe|savings|tax|profit|fun_money) as set aside/paid for this period. */
export async function setDeductionPaid(periodId: string, sessionId: string, key: string, done: boolean) {
  const teamId = await getWritableTeamId()

  const [row] = await db
    .select({ deduction_paid: sessions.deduction_paid })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.team_id, teamId)))

  const next = { ...((row?.deduction_paid ?? {}) as Record<string, boolean>) }
  if (done) next[key] = true
  else delete next[key]

  await db
    .update(sessions)
    .set({ deduction_paid: next, updated_at: new Date().toISOString() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
}

/** Toggle whether a deduction (e.g. Giving) is taken as cash this session. */
export async function setDeductionCash(periodId: string, sessionId: string, key: string, on: boolean) {
  const teamId = await getWritableTeamId()

  const [row] = await db
    .select({ deduction_cash: sessions.deduction_cash })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.team_id, teamId)))

  const next = { ...((row?.deduction_cash ?? {}) as Record<string, boolean>) }
  if (on) next[key] = true
  else delete next[key]

  await db
    .update(sessions)
    .set({ deduction_cash: next, updated_at: new Date().toISOString() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
}

/** Mark (or clear) an account's transfer as completed for this period. */
export async function setAccountTransferDone(periodId: string, sessionId: string, accountName: string, done: boolean) {
  const teamId = await getWritableTeamId()
  const now = new Date().toISOString()

  // Upsert (don't delete) so the row's cash_done flag is preserved.
  // setWhere: an existing row only updates when it's this team's.
  await db
    .insert(pat)
    .values({ period_id: periodId, session_id: sessionId, team_id: teamId, account_name: accountName, transferred: done, updated_at: now })
    .onConflictDoUpdate({
      target: [pat.session_id, pat.account_name],
      set: { period_id: periodId, transferred: done, updated_at: now },
      setWhere: eq(pat.team_id, teamId),
    })

  revalidatePath(`/periods/${periodId}`)
}

/** Mark (or clear) that an account's cash has been withdrawn for this period. */
export async function setAccountCashDone(periodId: string, sessionId: string, accountName: string, done: boolean) {
  const teamId = await getWritableTeamId()
  const now = new Date().toISOString()

  await db
    .insert(pat)
    .values({ period_id: periodId, session_id: sessionId, team_id: teamId, account_name: accountName, cash_done: done, updated_at: now })
    .onConflictDoUpdate({
      target: [pat.session_id, pat.account_name],
      set: { period_id: periodId, cash_done: done, updated_at: now },
      setWhere: eq(pat.team_id, teamId),
    })

  revalidatePath(`/periods/${periodId}`)
}

export async function updateDeductionOverrides(
  periodId: string,
  sessionId: string,
  overrides: Record<string, number | null>
) {
  const teamId = await getWritableTeamId()

  // Fetch current overrides so we merge instead of replace
  const [period] = await db
    .select({ deduction_overrides: sessions.deduction_overrides })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.team_id, teamId)))

  if (!period) throw new Error('Failed to fetch session overrides: session not found')

  const current = (period?.deduction_overrides as Record<string, number | null>) || {}
  const merged = { ...current, ...overrides }

  // Remove null keys (null = reset to default)
  for (const key of Object.keys(merged)) {
    if (merged[key] === null || merged[key] === undefined) {
      delete merged[key]
    }
  }

  await db
    .update(sessions)
    .set({
      deduction_overrides: merged,
      updated_at: new Date().toISOString(),
    })
    .where(and(eq(sessions.id, sessionId), eq(sessions.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
}

/** Flip an adjustment between off the top (from gross) and a plain +/− on what's left. */
export async function setAdjustmentOffTop(id: string, periodId: string, on: boolean) {
  const teamId = await getWritableTeamId()
  await db.update(padj).set({ off_top: on, updated_at: new Date().toISOString() })
    .where(and(eq(padj.id, id), eq(padj.team_id, teamId)))
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Capture an adjustment line (amount + optional note) into the period ledger. */
export async function addAdjustment(periodId: string, sessionId: string, amount: number, note: string | null, offTop = false) {
  const teamId = await getWritableTeamId()

  const existing = await db
    .select({ sort_order: padj.sort_order })
    .from(padj)
    .where(and(eq(padj.period_id, periodId), eq(padj.team_id, teamId)))
    .orderBy(desc(padj.sort_order))
    .limit(1)

  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  await db.insert(padj).values({
    team_id: teamId,
    period_id: periodId,
    session_id: sessionId,
    amount,
    note,
    off_top: offTop,
    sort_order: nextOrder,
  })

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Update an adjustment line (signed amount and/or note). */
export async function updateAdjustment(
  id: string,
  periodId: string,
  data: Partial<{ amount: number; note: string | null }>
) {
  const teamId = await getWritableTeamId()

  await db
    .update(padj)
    .set({ ...data, updated_at: new Date().toISOString() })
    .where(and(eq(padj.id, id), eq(padj.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Remove an adjustment line. */
export async function removeAdjustment(id: string, periodId: string) {
  const teamId = await getWritableTeamId()

  await db
    .delete(padj)
    .where(and(eq(padj.id, id), eq(padj.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Add an ad-hoc, this-period-only expense (not tied to the settings baseline). */
export async function addOneTimeExpense(
  periodId: string,
  data: {
    name: string
    default_amount: number
    account: string | null
    priority_category: string | null
    due_day: number | null
  }
) {
  const teamId = await getWritableTeamId()

  const existing = await db
    .select({ sort_order: pe.sort_order })
    .from(pe)
    .where(and(eq(pe.period_id, periodId), eq(pe.team_id, teamId)))
    .orderBy(desc(pe.sort_order))
    .limit(1)

  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  await db.insert(pe).values({
    period_id: periodId,
    team_id: teamId,
    base_item_id: null,
    name: data.name,
    default_amount: data.default_amount,
    account: data.account,
    priority_category: data.priority_category,
    due_day: data.due_day,
    frequency: 'One-Time',
    auto_pay: false,
    pay_url: null,
    notes: null,
    tags: [],
    debt_id: null,
    savings_goal_id: null,
    pay_now: false,
    transferred: false,
    paid: false,
    cleared: false,
    amount_override: null,
    override_notes: null,
    paid_amount: 0,
    sort_order: nextOrder,
  })

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Delete a period expense (used for ad-hoc one-time items; sub-payments cascade). */
export async function removePeriodExpense(id: string, periodId: string) {
  const teamId = await getWritableTeamId()
  await uncoverEventLines(teamId, [id])

  await db
    .delete(pe)
    .where(and(eq(pe.id, id), eq(pe.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

// ── Split / sub-payments ─────────────────────────────────────────────────────

/** Toggle whether an expense is split into sub-payments. Seeds one row when enabling. */
export async function toggleExpenseSplit(expenseId: string, periodId: string, isSplit: boolean) {
  const teamId = await getWritableTeamId()

  await db
    .update(pe)
    .set({ is_split: isSplit, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))

  if (isSplit) {
    const existing = await db
      .select({ id: pep.id })
      .from(pep)
      .where(and(eq(pep.period_expense_id, expenseId), eq(pep.team_id, teamId)))
      .limit(1)

    if (!existing || existing.length === 0) {
      // Payment 1 is what's on the line now and keeps its state: a bill already funded or
      // paid in a session stays that way. When this month's amount was trimmed (Rent $1,850
      // of $3,300), Payment 2 picks up the rest, ready for the next check.
      const [line] = await db
        .select({
          default_amount: pe.default_amount,
          amount_override: pe.amount_override,
          pay_now: pe.pay_now,
          paid: pe.paid,
          transferred: pe.transferred,
          cleared: pe.cleared,
          paid_amount: pe.paid_amount,
          session_id: pe.session_id,
        })
        .from(pe)
        .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
      const first = Number(line?.amount_override ?? line?.default_amount ?? 0)
      const whole = Math.max(Number(line?.default_amount ?? 0), first)
      const rest = Math.round((whole - first) * 100) / 100
      const rows: PaymentInsert[] = [{
        team_id: teamId,
        period_expense_id: expenseId,
        label: 'Payment 1',
        amount: first,
        pay_now: line?.pay_now ?? false,
        paid: line?.paid ?? false,
        transferred: line?.transferred ?? false,
        cleared: line?.cleared ?? false,
        paid_amount: Number(line?.paid_amount ?? 0),
        session_id: line?.session_id ?? null,
        sort_order: 0,
      }]
      if (rest > 0.005) {
        rows.push({ team_id: teamId, period_expense_id: expenseId, label: 'Payment 2', amount: rest, sort_order: 1 })
      }
      await db.insert(pep).values(rows)
    }
  }

  revalidatePath(`/periods/${periodId}`)
}

/** Add a new sub-payment row to a split expense. */
/** Add a payment to a split bill. `amount` is what's still left of the bill (worked out on screen). */
export async function addExpensePayment(expenseId: string, periodId: string, amount = 0) {
  const teamId = await getWritableTeamId()

  const existing = await db
    .select({ sort_order: pep.sort_order })
    .from(pep)
    .where(and(eq(pep.period_expense_id, expenseId), eq(pep.team_id, teamId)))
    .orderBy(desc(pep.sort_order))
    .limit(1)

  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  await db.insert(pep).values({
    team_id: teamId,
    period_expense_id: expenseId,
    label: `Payment ${nextOrder + 1}`,
    amount: Math.max(0, Math.round(amount * 100) / 100),
    sort_order: nextOrder,
  })

  revalidatePath(`/periods/${periodId}`)
}

/** Update a sub-payment. Marking it paid/unpaid ripples to a linked debt or savings goal. */
export async function updateExpensePayment(
  paymentId: string,
  periodId: string,
  data: Partial<{
    label: string | null
    amount: number
    due_day: number | null
    pay_now: boolean
    transferred: boolean
    paid: boolean
    cleared: boolean
  }>
): Promise<{ savingsAchieved: boolean; exceedsMinimum: boolean; savingsExceedsMonthly: boolean }> {
  const teamId = await getWritableTeamId()

  let savingsAchieved = false
  let exceedsMinimum = false
  let savingsExceedsMonthly = false

  if (data.paid !== undefined) {
    const [payment] = await db
      .select({ amount: pep.amount, paid: pep.paid, period_expense_id: pep.period_expense_id })
      .from(pep)
      .where(and(eq(pep.id, paymentId), eq(pep.team_id, teamId)))

    if (payment && payment.paid !== data.paid) {
      const [parent] = await db
        .select({ debt_id: pe.debt_id, savings_goal_id: pe.savings_goal_id })
        .from(pe)
        .where(and(eq(pe.id, payment.period_expense_id), eq(pe.team_id, teamId)))

      const amt = data.amount !== undefined ? data.amount : payment.amount
      const delta = data.paid ? amt : -amt

      if (parent?.debt_id && delta !== 0) {
        const [debt] = await db
          .select({ current_balance: debts.current_balance, minimum_payment: debts.minimum_payment })
          .from(debts)
          .where(and(eq(debts.id, parent.debt_id), eq(debts.team_id, teamId)))
        if (debt) {
          exceedsMinimum = debt.minimum_payment !== null && delta > debt.minimum_payment
          await db
            .update(debts)
            .set({ current_balance: Math.max(0, debt.current_balance - delta), updated_at: new Date().toISOString() })
            .where(and(eq(debts.id, parent.debt_id), eq(debts.team_id, teamId)))
          revalidatePath('/debts')
        }
      }

      if (parent?.savings_goal_id && delta !== 0) {
        const [goal] = await db
          .select({
            current_amount: goals.current_amount,
            target_amount: goals.target_amount,
            monthly_contribution: goals.monthly_contribution,
          })
          .from(goals)
          .where(and(eq(goals.id, parent.savings_goal_id), eq(goals.team_id, teamId)))
        if (goal) {
          const newAmount = Math.max(0, goal.current_amount + delta)
          savingsExceedsMonthly = goal.monthly_contribution !== null && delta > goal.monthly_contribution
          savingsAchieved = newAmount >= goal.target_amount && goal.current_amount < goal.target_amount
          await db
            .update(goals)
            .set({ current_amount: newAmount, updated_at: new Date().toISOString() })
            .where(and(eq(goals.id, parent.savings_goal_id), eq(goals.team_id, teamId)))
          revalidatePath('/savings')
        }
      }
    }
  }

  await db
    .update(pep)
    .set({ ...data, updated_at: new Date().toISOString() })
    .where(and(eq(pep.id, paymentId), eq(pep.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
  return { savingsAchieved, exceedsMinimum, savingsExceedsMonthly }
}

/** Remove a sub-payment row. */
export async function removeExpensePayment(paymentId: string, periodId: string) {
  const teamId = await getWritableTeamId()

  await db
    .delete(pep)
    .where(and(eq(pep.id, paymentId), eq(pep.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
}

// ── Spend ledger (per-line adjustments) ──────────────────────────────────────

type RippleFlags = { exceedsMinimum: boolean; savingsExceedsMonthly: boolean; savingsAchieved: boolean }
const NO_RIPPLE: RippleFlags = { exceedsMinimum: false, savingsExceedsMonthly: false, savingsAchieved: false }

/** Apply a spend delta to a line's linked debt / savings goal; returns milestone flags for confetti. */
async function applyLedgerDelta(
  teamId: string,
  expense: { debt_id: string | null; savings_goal_id: string | null },
  delta: number
): Promise<RippleFlags> {
  const flags: RippleFlags = { ...NO_RIPPLE }
  if (delta === 0) return flags
  if (expense.debt_id) {
    const [debt] = await db
      .select({ current_balance: debts.current_balance, minimum_payment: debts.minimum_payment })
      .from(debts)
      .where(and(eq(debts.id, expense.debt_id), eq(debts.team_id, teamId)))
    if (debt) {
      if (delta > 0 && debt.minimum_payment !== null) flags.exceedsMinimum = delta > Number(debt.minimum_payment)
      await db
        .update(debts)
        .set({ current_balance: Math.max(0, Number(debt.current_balance) - delta), updated_at: new Date().toISOString() })
        .where(and(eq(debts.id, expense.debt_id), eq(debts.team_id, teamId)))
      revalidatePath('/debts')
    }
  }
  if (expense.savings_goal_id) {
    const [goal] = await db
      .select({
        current_amount: goals.current_amount,
        target_amount: goals.target_amount,
        monthly_contribution: goals.monthly_contribution,
      })
      .from(goals)
      .where(and(eq(goals.id, expense.savings_goal_id), eq(goals.team_id, teamId)))
    if (goal) {
      const newAmount = Math.max(0, Number(goal.current_amount) + delta)
      if (delta > 0) {
        if (goal.monthly_contribution !== null) flags.savingsExceedsMonthly = delta > Number(goal.monthly_contribution)
        flags.savingsAchieved = newAmount >= Number(goal.target_amount) && Number(goal.current_amount) < Number(goal.target_amount)
      }
      await db
        .update(goals)
        .set({ current_amount: newAmount, updated_at: new Date().toISOString() })
        .where(and(eq(goals.id, expense.savings_goal_id), eq(goals.team_id, teamId)))
      revalidatePath('/savings')
    }
  }
  return flags
}

/**
 * Reconcile a line's booked spend with its ledger + settle state. The invariant:
 * `paid_amount` always equals the amount currently booked (and rippled to any linked
 * debt/savings). On each call we recompute the target booked spend and ripple only the
 * delta, so debt/savings stay correct across logging, editing, clearing, and reopening.
 *
 *   • Booked spend = funded amount when the line is closed (cleared / fully drawn down);
 *     otherwise the logged ledger total.
 *   • Debt/savings lines aren't pay-as-you-go: funding them (Paid) books the full amount
 *     immediately (the payment is made, just waiting to clear) and ripples to the balance.
 *   • Closing (cleared) = "the money actually left the account" → counts as paid in the
 *     roundup, tops the line up to its funded amount, and drops it from the live balance.
 */
async function reconcileExpenseSpend(
  teamId: string,
  expenseId: string,
  opts: { forceClosed?: boolean } = {}
): Promise<RippleFlags> {
  const [exp] = await db
    .select({
      default_amount: pe.default_amount,
      amount_override: pe.amount_override,
      paid_amount: pe.paid_amount,
      paid: pe.paid,
      is_complete: pe.is_complete,
      track_spending: pe.track_spending,
      debt_id: pe.debt_id,
      savings_goal_id: pe.savings_goal_id,
    })
    .from(pe)
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  if (!exp) return { ...NO_RIPPLE }

  const rows = await db
    .select({ amount: pea.amount })
    .from(pea)
    .where(and(
      eq(pea.period_expense_id, expenseId),
      eq(pea.team_id, teamId),
      isNull(pea.period_expense_payment_id), // whole-line spends only; installment spends reconcile per sub-payment
    ))

  const ledgerSum = round2((rows ?? []).reduce((s, r) => s + (Number(r.amount) || 0), 0))
  const funded = exp.amount_override ?? exp.default_amount ?? 0
  // A line is "draw-down" (logs spends, starts $0) only when it's a tracked, non-linked category.
  // Everything else — fixed bills + debt/savings — books the full amount the moment it's funded.
  const linked = !!(exp.debt_id || exp.savings_goal_id)
  const drawDown = exp.track_spending && !linked
  const bookFull = exp.paid && !drawDown
  const autoClose = funded > 0 && ledgerSum >= funded - 0.005
  const closed = opts.forceClosed !== undefined ? opts.forceClosed || autoClose : exp.is_complete || autoClose

  const newSpent = closed || bookFull ? round2(Math.max(funded, ledgerSum)) : ledgerSum
  const prevBooked = Number(exp.paid_amount) || 0
  const delta = round2(newSpent - prevBooked)

  const flags = await applyLedgerDelta(teamId, exp, delta)

  const update: Partial<ExpenseInsert> = {
    paid_amount: newSpent,
    cleared: closed,
    is_complete: closed,
    paid: closed ? true : exp.paid, // funded/paying mode stays on; closing implies it
    updated_at: new Date().toISOString(),
  }
  if (closed) update.pay_now = false

  await db
    .update(pe)
    .set(update)
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  await syncEventCover(teamId, expenseId)

  return flags
}

/**
 * Reconcile a single split installment's booked spend with its own ledger. Mirrors the line-level
 * reconcile but scoped to a sub-payment: paid_amount = its logged total, auto-paid/cleared once
 * fully spent. Ripples the delta to the parent line's linked debt/savings, and seals the parent
 * once every installment is cleared.
 */
async function reconcilePaymentSpend(teamId: string, paymentId: string): Promise<RippleFlags> {
  const [pay] = await db
    .select({ amount: pep.amount, paid_amount: pep.paid_amount, period_expense_id: pep.period_expense_id })
    .from(pep)
    .where(and(eq(pep.id, paymentId), eq(pep.team_id, teamId)))
  if (!pay) return { ...NO_RIPPLE }

  const rows = await db
    .select({ amount: pea.amount })
    .from(pea)
    .where(and(eq(pea.period_expense_payment_id, paymentId), eq(pea.team_id, teamId)))

  const ledgerSum = round2((rows ?? []).reduce((s, r) => s + (Number(r.amount) || 0), 0))
  const funded = Number(pay.amount) || 0
  const closed = funded > 0 && ledgerSum >= funded - 0.005
  const newSpent = closed ? round2(Math.max(funded, ledgerSum)) : ledgerSum
  const delta = round2(newSpent - (Number(pay.paid_amount) || 0))

  // Ripple to the parent line's linked debt / savings goal.
  const [parent] = await db
    .select({ debt_id: pe.debt_id, savings_goal_id: pe.savings_goal_id })
    .from(pe)
    .where(and(eq(pe.id, pay.period_expense_id), eq(pe.team_id, teamId)))
  const flags = parent ? await applyLedgerDelta(teamId, parent, delta) : { ...NO_RIPPLE }

  const update: Partial<PaymentInsert> = { paid_amount: newSpent, paid: closed, updated_at: new Date().toISOString() }
  if (closed) { update.cleared = true; update.pay_now = false }
  await db
    .update(pep)
    .set(update)
    .where(and(eq(pep.id, paymentId), eq(pep.team_id, teamId)))

  // Seal the parent split once every installment is cleared.
  const subs = await db
    .select({ cleared: pep.cleared })
    .from(pep)
    .where(and(eq(pep.period_expense_id, pay.period_expense_id), eq(pep.team_id, teamId)))
  const allCleared = (subs ?? []).length > 0 && (subs ?? []).every((s) => s.cleared)
  await db
    .update(pe)
    .set({ is_complete: allCleared, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, pay.period_expense_id), eq(pe.team_id, teamId)))

  return flags
}

/** Log a spend against a line (the resolved spend amount; Spent/Left math is done client-side). */
export async function addExpenseSpend(
  expenseId: string,
  periodId: string,
  amount: number,
  note: string | null,
  imageUrl: string | null = null,
  paymentId: string | null = null
) {
  const teamId = await getWritableTeamId()

  const existing = await db
    .select({ sort_order: pea.sort_order })
    .from(pea)
    .where(and(eq(pea.period_expense_id, expenseId), eq(pea.team_id, teamId)))
    .orderBy(desc(pea.sort_order))
    .limit(1)
  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  await db.insert(pea).values({
    team_id: teamId,
    period_expense_id: expenseId,
    period_expense_payment_id: paymentId,
    amount,
    note,
    image_url: imageUrl,
    sort_order: nextOrder,
  })

  if (paymentId) await reconcilePaymentSpend(teamId, paymentId)
  else await reconcileExpenseSpend(teamId, expenseId)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Edit a spend entry (amount and/or note). Ripples the amount delta to linked debt/savings. */
export async function updateExpenseSpend(
  adjustmentId: string,
  periodId: string,
  data: Partial<{ amount: number; note: string | null; image_url: string | null }>
) {
  const teamId = await getWritableTeamId()

  const [row] = await db
    .select({ period_expense_id: pea.period_expense_id, period_expense_payment_id: pea.period_expense_payment_id })
    .from(pea)
    .where(and(eq(pea.id, adjustmentId), eq(pea.team_id, teamId)))
  if (!row) throw new Error('Spend entry not found')

  await db
    .update(pea)
    .set({ ...data, updated_at: new Date().toISOString() })
    .where(and(eq(pea.id, adjustmentId), eq(pea.team_id, teamId)))

  if (row.period_expense_payment_id) await reconcilePaymentSpend(teamId, row.period_expense_payment_id)
  else await reconcileExpenseSpend(teamId, row.period_expense_id)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Remove a spend entry. Reverses its amount on linked debt/savings. */
export async function removeExpenseSpend(adjustmentId: string, periodId: string) {
  const teamId = await getWritableTeamId()

  const [row] = await db
    .select({ period_expense_id: pea.period_expense_id, period_expense_payment_id: pea.period_expense_payment_id })
    .from(pea)
    .where(and(eq(pea.id, adjustmentId), eq(pea.team_id, teamId)))
  if (!row) throw new Error('Spend entry not found')

  await db
    .delete(pea)
    .where(and(eq(pea.id, adjustmentId), eq(pea.team_id, teamId)))

  if (row.period_expense_payment_id) await reconcilePaymentSpend(teamId, row.period_expense_payment_id)
  else await reconcileExpenseSpend(teamId, row.period_expense_id)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

// ── Fund transfers between expense lines (zero-sum reallocation) ──────────────

/** Funded amount minus already-booked spend — the most you can move out of a line. */
function availableToTransfer(e: { amount_override: number | null; default_amount: number; paid_amount: number | null }) {
  const funded = e.amount_override ?? e.default_amount ?? 0
  return round2(funded - (Number(e.paid_amount) || 0))
}

/**
 * Move funded dollars from one expense line to another (zero-sum): lower the source's funded
 * amount, raise the destination's by the same, and log the move for history/undo. Capped at the
 * source's available (funded − spent).
 */
export async function transferFunds(fromExpenseId: string, toExpenseId: string, amount: number, note: string | null = null) {
  const teamId = await getWritableTeamId()
  const amt = round2(amount)
  if (fromExpenseId === toExpenseId) throw new Error('Pick a different destination')
  if (!(amt > 0)) throw new Error('Enter an amount greater than 0')

  const [from] = await db
    .select({
      default_amount: pe.default_amount,
      amount_override: pe.amount_override,
      paid_amount: pe.paid_amount,
      period_id: pe.period_id,
    })
    .from(pe)
    .where(and(eq(pe.id, fromExpenseId), eq(pe.team_id, teamId)))
  const [to] = await db
    .select({ default_amount: pe.default_amount, amount_override: pe.amount_override, period_id: pe.period_id })
    .from(pe)
    .where(and(eq(pe.id, toExpenseId), eq(pe.team_id, teamId)))
  if (!from || !to) throw new Error('Expense not found')

  const available = availableToTransfer(from)
  if (amt > available + 0.005) throw new Error(`Only ${available} available to move from this line`)

  const fromFunded = from.amount_override ?? from.default_amount ?? 0
  const toFunded = to.amount_override ?? to.default_amount ?? 0
  const newFrom = round2(fromFunded - amt)
  const newTo = round2(toFunded + amt)

  await db.update(pe)
    .set({ amount_override: newFrom === from.default_amount ? null : newFrom, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, fromExpenseId), eq(pe.team_id, teamId)))
  await db.update(pe)
    .set({ amount_override: newTo === to.default_amount ? null : newTo, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, toExpenseId), eq(pe.team_id, teamId)))

  const [row] = await db.insert(pet).values({
    team_id: teamId,
    period_id: from.period_id,
    from_expense_id: fromExpenseId,
    to_expense_id: toExpenseId,
    amount: amt,
    note,
  }).returning()
  if (!row) throw new Error('Failed to log transfer')

  revalidatePath(`/periods/${from.period_id}`)
  revalidatePath('/periods')
  revalidatePath('/')
  return row as PeriodExpenseTransfer
}

/** Reverse a logged transfer — give the amount back to the source, take it from the destination. */
export async function undoTransfer(transferId: string) {
  const teamId = await getWritableTeamId()

  const [t] = await db
    .select({ from_expense_id: pet.from_expense_id, to_expense_id: pet.to_expense_id, amount: pet.amount, period_id: pet.period_id })
    .from(pet)
    .where(and(eq(pet.id, transferId), eq(pet.team_id, teamId)))
  if (!t) throw new Error('Transfer not found')

  const [from] = await db.select({ default_amount: pe.default_amount, amount_override: pe.amount_override }).from(pe).where(and(eq(pe.id, t.from_expense_id), eq(pe.team_id, teamId)))
  const [to] = await db.select({ default_amount: pe.default_amount, amount_override: pe.amount_override }).from(pe).where(and(eq(pe.id, t.to_expense_id), eq(pe.team_id, teamId)))

  if (from) {
    const back = round2((from.amount_override ?? from.default_amount ?? 0) + Number(t.amount))
    await db.update(pe).set({ amount_override: back === from.default_amount ? null : back, updated_at: new Date().toISOString() }).where(and(eq(pe.id, t.from_expense_id), eq(pe.team_id, teamId)))
  }
  if (to) {
    const back = round2(Math.max(0, (to.amount_override ?? to.default_amount ?? 0) - Number(t.amount)))
    await db.update(pe).set({ amount_override: back === to.default_amount ? null : back, updated_at: new Date().toISOString() }).where(and(eq(pe.id, t.to_expense_id), eq(pe.team_id, teamId)))
  }

  await db.delete(pet).where(and(eq(pet.id, transferId), eq(pet.team_id, teamId)))

  revalidatePath(`/periods/${t.period_id}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/**
 * "Clear" doubles as the terminal settle: a cleared bill is finished, so it drops
 * out of the live balance (pay_now off) and seals the line (is_complete + locked).
 * Unchecking reopens it. Done remains available as a manual seal.
 */
/**
 * Toggle a line's "funded" flag (the Paid checkbox = money set aside → spend-tracking phase).
 * Reconciles booked spend so funding/unfunding keeps paid_amount in step with the ledger
 * (and releases any stale booking back to the logged total when unfunded).
 */
export async function setExpenseFunded(expenseId: string, periodId: string, value: boolean): Promise<RippleFlags> {
  const teamId = await getWritableTeamId()

  await db
    .update(pe)
    .set({ paid: value, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))

  const flags = await reconcileExpenseSpend(teamId, expenseId)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
  return flags
}

export async function setExpenseCleared(expenseId: string, periodId: string, value: boolean): Promise<RippleFlags> {
  const teamId = await getWritableTeamId()

  // Clearing books the line to its funded amount (counts as paid in the roundup) and seals it;
  // unchecking reverses the top-up back to the logged total. reconcile ripples the delta.
  const flags = await reconcileExpenseSpend(teamId, expenseId, { forceClosed: value })

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
  return flags
}

/**
 * Bulk "clear" — settles every line that's checked to Pay (like clicking each row's Clear),
 * leaving pay-now=false rows untouched. Single lines book to funded + seal; split lines clear
 * their pay-now installments and seal once none remain.
 */
export async function clearAllPayNow(periodId: string, sessionId: string) {
  const teamId = await getWritableTeamId()

  const singles = await db
    .select({ id: pe.id })
    .from(pe)
    .where(and(
      eq(pe.period_id, periodId), eq(pe.team_id, teamId),
      eq(pe.pay_now, true), eq(pe.is_split, false), eq(pe.session_id, sessionId), eq(pe.is_complete, false),
    ))
  for (const e of singles ?? []) {
    await reconcileExpenseSpend(teamId, e.id, { forceClosed: true })
  }

  const splits = await db
    .select({ id: pe.id })
    .from(pe)
    .where(and(eq(pe.period_id, periodId), eq(pe.team_id, teamId), eq(pe.is_split, true), eq(pe.is_complete, false)))
  const splitIds = (splits ?? []).map((s) => s.id)
  if (splitIds.length) {
    const subs = await db
      .select({ id: pep.id, period_expense_id: pep.period_expense_id })
      .from(pep)
      .where(and(eq(pep.team_id, teamId), eq(pep.pay_now, true), eq(pep.session_id, sessionId), inArray(pep.period_expense_id, splitIds)))
    if (subs && subs.length) {
      await db.update(pep)
        .set({ cleared: true, pay_now: false, updated_at: new Date().toISOString() })
        .where(and(eq(pep.team_id, teamId), inArray(pep.id, subs.map((s) => s.id))))
      // Seal a split bill only once every installment is cleared: an unfunded one (Rent's
      // second half) still has to be paid from a later check
      const affected = [...new Set(subs.map((s) => s.period_expense_id))]
      const remaining = await db
        .select({ period_expense_id: pep.period_expense_id })
        .from(pep)
        .where(and(eq(pep.team_id, teamId), eq(pep.cleared, false), inArray(pep.period_expense_id, affected)))
      const stillActive = new Set((remaining ?? []).map((r) => r.period_expense_id))
      const sealed = affected.filter((id) => !stillActive.has(id))
      if (sealed.length) {
        await db.update(pe)
          .set({ is_complete: true, updated_at: new Date().toISOString() })
          .where(and(eq(pe.team_id, teamId), inArray(pe.id, sealed)))
      }
    }
  }

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/**
 * Flag a line as overdue (carried over from a prior period).
 * On flag, a non-split bill auto-doubles its amount (last month + this month) and
 * marks itself to-pay so this period's income covers it. Clearing restores the default.
 */
/**
 * Mark a bill Late: the line you're paying is last month's bill. This month's bill comes
 * back right away as its own fresh line, pinned to the top with !!, so it can't slip out of
 * sight. Unticking takes the fresh line away again, as long as nothing has been funded on it.
 */
export async function toggleExpenseOverdue(expenseId: string, periodId: string, value: boolean) {
  const teamId = await getWritableTeamId()

  await db
    .update(pe)
    .set({ is_overdue: value, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))

  const copies = await db
    .select({
      id: pe.id,
      pay_now: pe.pay_now,
      paid: pe.paid,
      cleared: pe.cleared,
      paid_amount: pe.paid_amount,
      is_split: pe.is_split,
      is_complete: pe.is_complete,
    })
    .from(pe)
    .where(and(eq(pe.team_id, teamId), eq(pe.late_copy_of, expenseId)))

  if (value) {
    if (!copies?.length) {
      const [l] = await db.select().from(pe).where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
      if (!l) throw new Error('Failed to find that bill: not found')
      await db.insert(pe).values({
        ...freshLineFrom(l, periodId, teamId),
        // This month's bill is the line's usual amount, whatever was typed on the late one
        default_amount: l.default_amount,
        urgent: true,
        late_copy_of: expenseId,
      })
    }
  } else {
    const untouched = (copies ?? []).filter(
      (c) => !c.pay_now && !c.paid && !c.cleared && !c.is_split && !c.is_complete && !Number(c.paid_amount)
    )
    if (untouched.length) {
      await db.delete(pe).where(and(eq(pe.team_id, teamId), inArray(pe.id, untouched.map((c) => c.id))))
    }
  }

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Link income to a budget session — the newest session when none is given (e.g. from the Invoices page). */
export async function linkInvoiceToPeriod(periodId: string, invoiceId: string, sessionId?: string) {
  const teamId = await getWritableTeamId()

  // period_linked_invoices has no team_id: both ends must be this team's.
  const [period] = await db.select({ id: periods.id }).from(periods).where(and(eq(periods.id, periodId), eq(periods.team_id, teamId)))
  const [existing] = await db
    .select({ actual_received_date: invoices.actual_received_date })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.team_id, teamId)))
  if (!period || !existing) throw new Error('Failed to link invoice to period: not found')

  await db
    .insert(pli)
    .values({
      period_id: periodId,
      session_id: sessionId ?? (await newestSessionId(teamId, periodId)),
      invoice_id: invoiceId,
      skip_deductions: await defaultSkipDeductions(teamId, periodId),
    })

  // Assigning income to a period means the money has landed: promote it to received
  // (set received date if missing) and flag it budgeted.
  await db
    .update(invoices)
    .set({
      status: 'received',
      actual_received_date: existing?.actual_received_date ?? new Date().toISOString().slice(0, 10),
      budgeted: true,
      updated_at: new Date().toISOString(),
    })
    .where(and(eq(invoices.id, invoiceId), eq(invoices.team_id, teamId)))

  await recalculatePeriodIncome(periodId)
  revalidatePath('/invoices')
}

export async function unlinkInvoiceFromPeriod(periodId: string, invoiceId: string) {
  const teamId = await getWritableTeamId()

  const [period] = await db.select({ id: periods.id }).from(periods).where(and(eq(periods.id, periodId), eq(periods.team_id, teamId)))
  if (!period) throw new Error('Failed to unlink invoice from period: period not found')

  await db
    .delete(pli)
    .where(and(eq(pli.period_id, periodId), eq(pli.invoice_id, invoiceId)))

  // Check if invoice is still linked to any other periods — clear budgeted flag only if not
  const [{ n }] = await db
    .select({ n: count() })
    .from(pli)
    .where(eq(pli.invoice_id, invoiceId))

  if ((n ?? 0) === 0) {
    await db
      .update(invoices)
      .set({ budgeted: false, updated_at: new Date().toISOString() })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.team_id, teamId)))
  }

  await recalculatePeriodIncome(periodId)
  revalidatePath('/invoices')
}

export async function addManualIncome(
  periodId: string,
  sessionId: string,
  description: string,
  amount: number
) {
  const teamId = await getWritableTeamId()

  await db
    .insert(pmi)
    .values({
      period_id: periodId,
      session_id: sessionId,
      team_id: teamId,
      description,
      amount,
      skip_deductions: await defaultSkipDeductions(teamId, periodId),
    })

  await recalculatePeriodIncome(periodId)
}

/**
 * A fresh, unfunded copy of a budget line: same bill, priority, account and place in the
 * order, starting at what was budgeted on it.
 */
function freshLineFrom(l: typeof pe.$inferSelect, periodId: string, teamId: string) {
  return {
    period_id: periodId,
    team_id: teamId,
    base_item_id: l.base_item_id,
    name: l.name,
    default_amount: l.is_split ? l.default_amount : (l.amount_override ?? l.default_amount),
    due_day: l.due_day,
    account: l.account,
    priority_category: l.priority_category,
    frequency: l.frequency,
    auto_pay: l.auto_pay,
    pay_url: l.pay_url,
    notes: l.notes,
    tags: l.tags ?? [],
    debt_id: l.debt_id,
    savings_goal_id: l.savings_goal_id,
    track_spending: l.track_spending ?? false,
    is_cash: l.is_cash ?? false,
    sort_order: l.sort_order,
    pay_now: false,
    transferred: false,
    paid: false,
    cleared: false,
    amount_override: null,
    paid_amount: 0,
  } satisfies ExpenseInsert
}

/**
 * Bring a bill settled earlier this month back into the pool as a fresh, unfunded line, for
 * when it still needs paying (a late bill, a second fill-up). The earlier line keeps its
 * history; the new one picks up the same priority, account and place in the order.
 */
export async function payExpenseAgain(expenseId: string, periodId: string) {
  const teamId = await getWritableTeamId()

  const [l] = await db
    .select()
    .from(pe)
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId), eq(pe.period_id, periodId)))
  if (!l) throw new Error('Failed to find that bill: not found')

  await db.insert(pe).values(freshLineFrom(l, periodId, teamId))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Fix a manual income entry in place (a typo in the name or the cents). */
export async function updateManualIncome(id: string, data: { description?: string; amount?: number }) {
  const teamId = await getWritableTeamId()

  const update: Partial<typeof pmi.$inferInsert> = {}
  if (data.description !== undefined) {
    const d = data.description.trim()
    if (!d) throw new Error('Income needs a name')
    update.description = d
  }
  if (data.amount !== undefined) {
    if (!Number.isFinite(data.amount) || data.amount < 0) throw new Error('Amount must be zero or more')
    update.amount = round2(data.amount)
  }
  if (!Object.keys(update).length) return

  const [row] = await db
    .update(pmi)
    .set(update)
    .where(and(eq(pmi.id, id), eq(pmi.team_id, teamId)))
    .returning({ period_id: pmi.period_id })
  if (!row) throw new Error('Failed to update income: not found')

  await recalculatePeriodIncome(row.period_id)
}

export async function removeManualIncome(id: string) {
  const teamId = await getWritableTeamId()

  // Fetch the record first to get periodId for revalidation
  const [record] = await db
    .select({ period_id: pmi.period_id })
    .from(pmi)
    .where(and(eq(pmi.id, id), eq(pmi.team_id, teamId)))

  if (!record) throw new Error('Failed to find manual income entry: not found')

  await db
    .delete(pmi)
    .where(and(eq(pmi.id, id), eq(pmi.team_id, teamId)))

  await recalculatePeriodIncome(record.period_id)
}

async function newestSessionId(teamId: string, periodId: string): Promise<string | null> {
  const [data] = await db
    .select({ id: sessions.id }).from(sessions)
    .where(and(eq(sessions.period_id, periodId), eq(sessions.team_id, teamId)))
    .orderBy(desc(sessions.seq)).limit(1)
  return data?.id ?? null
}

/**
 * Event budgets default new income to skip deductions unless the event has
 * deductions turned on; monthly budgets take them all.
 */
async function defaultSkipDeductions(teamId: string, periodId: string): Promise<string[]> {
  const [data] = await db
    .select({ kind: periods.kind, apply: periods.apply_deductions })
    .from(periods)
    .where(and(eq(periods.id, periodId), eq(periods.team_id, teamId)))
  return data?.kind === 'event' && !data.apply ? [...DEDUCTION_KEYS] : []
}

/**
 * The event budget's one switch for deductions. On: every contribution takes
 * every deduction, and new ones do too. Off: none do. Single items can still be
 * fine-tuned afterwards from the Income list.
 */
export async function setEventDeductions(periodId: string, on: boolean) {
  const teamId = await getWritableTeamId()
  const [period] = await db
    .select({ id: periods.id }).from(periods)
    .where(and(eq(periods.id, periodId), eq(periods.team_id, teamId)))
  if (!period) throw new Error('Budget not found')

  const skip = on ? [] : [...DEDUCTION_KEYS]
  await db.update(periods)
    .set({ apply_deductions: on, updated_at: new Date().toISOString() })
    .where(eq(periods.id, periodId))
  await db.update(pmi).set({ skip_deductions: skip })
    .where(and(eq(pmi.period_id, periodId), eq(pmi.team_id, teamId)))
  await db.update(pli).set({ skip_deductions: skip })
    .where(eq(pli.period_id, periodId))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

type IncomeSource = 'manual' | 'invoice'

/**
 * Set an income item's type. The type is a preset: paycheck takes every deduction
 * and counts in reports; gift/refund skip every deduction and (manual income) stay
 * out of reports. Individual deductions can still be toggled afterwards.
 */
export async function setIncomeType(source: IncomeSource, id: string, periodId: string, type: IncomeType) {
  const teamId = await getWritableTeamId()
  const skip = type === 'paycheck' ? [] : [...DEDUCTION_KEYS]

  if (source === 'manual') {
    await db
      .update(pmi)
      .set({ income_type: type, skip_deductions: skip, exclude_from_reports: type !== 'paycheck' })
      .where(and(eq(pmi.id, id), eq(pmi.team_id, teamId)))
  } else {
    await db
      .update(pli)
      .set({ income_type: type, skip_deductions: skip })
      .where(and(eq(pli.id, id), inArray(pli.period_id, teamPeriodIds(teamId))))
  }
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Turn one deduction on/off for a single income item. */
export async function setIncomeDeduction(source: IncomeSource, id: string, periodId: string, key: DeductionKey, on: boolean) {
  const teamId = await getWritableTeamId()
  const where = source === 'manual'
    ? and(eq(pmi.id, id), eq(pmi.team_id, teamId))
    : and(eq(pli.id, id), inArray(pli.period_id, teamPeriodIds(teamId)))

  const [row] = source === 'manual'
    ? await db.select({ skip_deductions: pmi.skip_deductions }).from(pmi).where(where)
    : await db.select({ skip_deductions: pli.skip_deductions }).from(pli).where(where)
  if (!row) throw new Error('Failed to load income: not found')

  const current = new Set<string>((row?.skip_deductions as string[] | null) ?? [])
  if (on) current.delete(key)
  else current.add(key)

  if (source === 'manual') await db.update(pmi).set({ skip_deductions: [...current] }).where(where)
  else await db.update(pli).set({ skip_deductions: [...current] }).where(where)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

export async function recalculatePeriodIncome(periodId: string) {
  const teamId = await getWritableTeamId()

  // Month total across every session: received linked invoices + manual income
  const linkedInvoices = await db
    .select({ amount: invoices.amount, status: invoices.status })
    .from(pli)
    .innerJoin(invoices, eq(invoices.id, pli.invoice_id))
    .where(and(eq(pli.period_id, periodId), eq(invoices.team_id, teamId)))

  const invoiceTotal = (linkedInvoices || []).reduce((sum, invoice) => {
    if (invoice && invoice.status === 'received') {
      return sum + (Number(invoice.amount) || 0)
    }
    return sum
  }, 0)

  const manualIncomeRows = await db
    .select({ amount: pmi.amount })
    .from(pmi)
    .where(and(eq(pmi.period_id, periodId), eq(pmi.team_id, teamId)))

  const manualTotal = (manualIncomeRows || []).reduce(
    (sum, row) => sum + (Number(row.amount) || 0),
    0
  )

  // Update the period's income_amount
  await db
    .update(periods)
    .set({
      income_amount: invoiceTotal + manualTotal,
      updated_at: new Date().toISOString(),
    })
    .where(and(eq(periods.id, periodId), eq(periods.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Flag a manual income row to be excluded from income reports/charts (gifts, paybacks, etc.). */
export async function setManualIncomeExcluded(id: string, periodId: string, value: boolean) {
  const teamId = await getWritableTeamId()

  await db
    .update(pmi)
    .set({ exclude_from_reports: value })
    .where(and(eq(pmi.id, id), eq(pmi.team_id, teamId)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
  revalidatePath('/cashflow')
  revalidatePath('/invoices')
}

/** Bulk-set "transferred" on every to-pay item (single expenses + pay-checked installments). */
export async function bulkSetTransferred(periodId: string, sessionId: string, value: boolean) {
  const teamId = await getWritableTeamId()

  await db
    .update(pe)
    .set({ transferred: value, updated_at: new Date().toISOString() })
    .where(and(
      eq(pe.period_id, periodId), eq(pe.team_id, teamId),
      eq(pe.pay_now, true), eq(pe.is_split, false), eq(pe.session_id, sessionId), eq(pe.is_complete, false),
    ))

  const splits = await db
    .select({ id: pe.id })
    .from(pe)
    .where(and(eq(pe.period_id, periodId), eq(pe.team_id, teamId), eq(pe.is_split, true), eq(pe.is_complete, false)))
  const splitIds = (splits ?? []).map((e) => e.id)
  if (splitIds.length) {
    await db
      .update(pep)
      .set({ transferred: value, updated_at: new Date().toISOString() })
      .where(and(eq(pep.team_id, teamId), eq(pep.pay_now, true), eq(pep.session_id, sessionId), inArray(pep.period_expense_id, splitIds)))
  }

  revalidatePath(`/periods/${periodId}`)
}

/** Bulk-mark "paid" on every unpaid to-pay item — applies debt/savings ripples per item. */
export async function bulkMarkPaid(periodId: string, sessionId: string) {
  const teamId = await getWritableTeamId()

  const exps = await db
    .select({ id: pe.id })
    .from(pe)
    .where(and(
      eq(pe.period_id, periodId), eq(pe.team_id, teamId),
      eq(pe.pay_now, true), eq(pe.is_split, false), eq(pe.session_id, sessionId), eq(pe.paid, false), eq(pe.is_complete, false),
    ))
  for (const e of exps ?? []) {
    await markExpensePaid(e.id)
  }

  const splits = await db
    .select({ id: pe.id })
    .from(pe)
    .where(and(eq(pe.period_id, periodId), eq(pe.team_id, teamId), eq(pe.is_split, true), eq(pe.is_complete, false)))
  const splitIds = (splits ?? []).map((e) => e.id)
  if (splitIds.length) {
    const pays = await db
      .select({ id: pep.id })
      .from(pep)
      .where(and(
        eq(pep.team_id, teamId),
        eq(pep.pay_now, true), eq(pep.paid, false), eq(pep.session_id, sessionId), inArray(pep.period_expense_id, splitIds),
      ))
    for (const p of pays ?? []) {
      await updateExpensePayment(p.id, periodId, { paid: true })
    }
  }

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/* ─── Bills paid outside a budget ───────────────────────────────────── */

/** The line for a baseline bill in a month's budget: newest active budget, else newest. */
async function findBudgetLine(teamId: string, baseItemId: string, month: string): Promise<string | null> {
  const monthPeriods = await db
    .select({ id: periods.id, status: periods.status })
    .from(periods)
    .where(and(eq(periods.team_id, teamId), eq(periods.kind, 'monthly'), eq(periods.period_month, `${month}-01`)))
    .orderBy(desc(periods.created_at))
  const period = monthPeriods.find((p) => p.status !== 'complete') ?? monthPeriods[0]
  if (!period) return null
  const [line] = await db
    .select({ id: pe.id })
    .from(pe)
    .where(and(eq(pe.team_id, teamId), eq(pe.period_id, period.id), eq(pe.base_item_id, baseItemId)))
    .limit(1)
  return line?.id ?? null
}

/**
 * Close a budget line as paid outside the budget. Goes through the normal closing path so
 * linked debts and savings still move; paid_outside then keeps it out of the budget's math.
 * Clearing the session returns any funds it had committed from that session's income.
 */
async function closeLineAsPaidOutside(teamId: string, expenseId: string, amount: number) {
  const [line] = await db
    .select({ default_amount: pe.default_amount, amount_override: pe.amount_override })
    .from(pe)
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  if (!line) throw new Error('Expense not found')
  const owed = line.amount_override ?? line.default_amount ?? 0
  await db
    .update(pe)
    .set({
      paid_outside: true,
      pay_now: false,
      session_id: null,
      amount_override: round2(amount) === Number(owed) ? line.amount_override : round2(amount),
      updated_at: new Date().toISOString(),
    })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  return reconcileExpenseSpend(teamId, expenseId, { forceClosed: true })
}

/**
 * Record a bill as paid without budgeting it. `forMonth` ("YYYY-MM") can point at another
 * month's line; when that month has no budget yet the payment waits for it. Baseline bills
 * with no budget line must say which month they're for.
 */
export async function markBillPaid(input: {
  expenseId?: string | null
  baseItemId?: string | null
  name: string
  amount: number
  account: string | null
  paidOn: string
  forMonth: string | null
  note: string | null
}): Promise<RippleFlags> {
  const teamId = await getWritableTeamId()

  let targetId = input.expenseId ?? null
  let baseItemId = input.baseItemId ?? null
  if (targetId) {
    const [source] = await db
      .select({ base_item_id: pe.base_item_id, period_month: periods.period_month })
      .from(pe)
      .leftJoin(periods, eq(periods.id, pe.period_id))
      .where(and(eq(pe.id, targetId), eq(pe.team_id, teamId)))
    baseItemId = source?.base_item_id ?? null
    const sourceMonth = source?.period_month?.slice(0, 7)
    if (input.forMonth && baseItemId && input.forMonth !== sourceMonth) {
      targetId = await findBudgetLine(teamId, baseItemId, input.forMonth)
    }
  } else if (baseItemId && input.forMonth) {
    targetId = await findBudgetLine(teamId, baseItemId, input.forMonth)
  }
  if (!targetId && !(baseItemId && input.forMonth)) throw new Error('Pick the month this payment was for')

  let priorOverride: number | null = null
  if (targetId) {
    const [line] = await db
      .select({ amount_override: pe.amount_override, cleared: pe.cleared, is_complete: pe.is_complete })
      .from(pe)
      .where(and(eq(pe.id, targetId), eq(pe.team_id, teamId)))
    if (line?.cleared || line?.is_complete) throw new Error('That bill is already paid for that month')
    priorOverride = line?.amount_override ?? null
  }

  await db.insert(billPayments).values({
    team_id: teamId,
    expense_id: targetId,
    base_item_id: baseItemId,
    name: input.name,
    amount: round2(input.amount),
    account: input.account,
    paid_on: input.paidOn,
    for_month: input.forMonth ? `${input.forMonth}-01` : null,
    note: input.note?.trim() || null,
    prior_amount_override: priorOverride,
  })

  const flags = targetId ? await closeLineAsPaidOutside(teamId, targetId, input.amount) : { ...NO_RIPPLE }

  revalidatePath('/periods', 'layout')
  revalidatePath('/')
  return flags
}

/** Undo a bill paid outside a budget: the line goes back to unfunded and any debt/savings move reverses. */
export async function undoBillPaid(paymentId: string) {
  const teamId = await getWritableTeamId()

  const [payment] = await db
    .select({ expense_id: billPayments.expense_id, prior_amount_override: billPayments.prior_amount_override })
    .from(billPayments)
    .where(and(eq(billPayments.id, paymentId), eq(billPayments.team_id, teamId)))
  if (!payment) throw new Error('Payment not found')

  if (payment.expense_id) {
    await db
      .update(pe)
      .set({
        paid_outside: false,
        paid: false,
        amount_override: payment.prior_amount_override,
        updated_at: new Date().toISOString(),
      })
      .where(and(eq(pe.id, payment.expense_id), eq(pe.team_id, teamId)))
    await reconcileExpenseSpend(teamId, payment.expense_id, { forceClosed: false })
  }
  await db.delete(billPayments).where(and(eq(billPayments.id, paymentId), eq(billPayments.team_id, teamId)))

  revalidatePath('/periods', 'layout')
  revalidatePath('/')
}

/** A new budget picks up payments already made for its month, before it existed. */
export async function applyWaitingBillPayments(periodId: string, periodMonth: string) {
  const teamId = await getWritableTeamId()

  const waiting = await db
    .select({ id: billPayments.id, base_item_id: billPayments.base_item_id, amount: billPayments.amount })
    .from(billPayments)
    .where(and(eq(billPayments.team_id, teamId), isNull(billPayments.expense_id), eq(billPayments.for_month, periodMonth)))
  for (const payment of waiting ?? []) {
    if (!payment.base_item_id) continue
    const [line] = await db
      .select({ id: pe.id, amount_override: pe.amount_override })
      .from(pe)
      .where(and(eq(pe.team_id, teamId), eq(pe.period_id, periodId), eq(pe.base_item_id, payment.base_item_id)))
      .limit(1)
    if (!line) continue
    await db
      .update(billPayments)
      .set({ expense_id: line.id, prior_amount_override: line.amount_override })
      .where(and(eq(billPayments.id, payment.id), eq(billPayments.team_id, teamId)))
    await closeLineAsPaidOutside(teamId, line.id, Number(payment.amount))
  }
}

/* ─── Fill + reorder ────────────────────────────────────────────────── */

/** Check (or uncheck) Pay on several split payments at once: Fill, and its Undo. */
export async function setPaymentPayNowMany(periodId: string, ids: string[], value: boolean) {
  if (ids.length === 0) return
  const teamId = await getWritableTeamId()

  await db
    .update(pep)
    .set({ pay_now: value, updated_at: new Date().toISOString() })
    .where(and(eq(pep.team_id, teamId), inArray(pep.id, ids)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Check (or uncheck) Pay on several lines at once: Fill, and its Undo. */
export async function setPayNowMany(periodId: string, ids: string[], value: boolean) {
  if (ids.length === 0) return
  const teamId = await getWritableTeamId()

  await db
    .update(pe)
    .set({ pay_now: value, updated_at: new Date().toISOString() })
    .where(and(eq(pe.team_id, teamId), eq(pe.period_id, periodId), inArray(pe.id, ids)))

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/**
 * Save a new order for a group of a budget's lines (`ids` top to bottom). The group reuses
 * its lowest existing position and counts up, so other groups keep their places.
 */
export async function reorderPeriodLines(periodId: string, ids: string[]) {
  if (ids.length < 2) return
  const teamId = await getWritableTeamId()

  const rows = await db
    .select({ id: pe.id, sort_order: pe.sort_order })
    .from(pe)
    .where(and(eq(pe.team_id, teamId), eq(pe.period_id, periodId), inArray(pe.id, ids)))
  if ((rows ?? []).length !== ids.length) throw new Error('Some lines are no longer in this budget')

  const base = Math.min(...(rows ?? []).map((r) => r.sort_order ?? 0))
  const now = new Date().toISOString()
  // One transaction, so a failed write can't leave the group half reordered
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) {
      await tx.update(pe).set({ sort_order: base + i, updated_at: now }).where(and(eq(pe.id, id), eq(pe.team_id, teamId)))
    }
  })

  revalidatePath(`/periods/${periodId}`)
}

/* ─── Monthly bills inside an event budget ─────────────────────────── */

export type BaselineMonth = { expense_id: string; period_name: string; open: boolean }

export type BaselinePick = {
  id: string
  name: string
  default_amount: number
  frequency: string | null
  /** This event's line for the bill, when already added */
  line_id: string | null
  /** That line is funded, paid or settled (removing it reopens the monthly bill it paid) */
  line_paid: boolean
  /** The monthly line the event line pays; null with cover_skip = event only */
  covers_expense_id: string | null
  cover_skip: boolean
  /** Monthly budgets (not complete) that have this bill, newest first */
  months: BaselineMonth[]
}

/** Baseline bills to pick from in an event budget, with the monthly budgets each could pay. */
export async function getBaselineForEvent(periodId: string): Promise<BaselinePick[]> {
  const teamId = await getWritableTeamId()
  const [items, inEvent, monthly] = await Promise.all([
    db
      .select({
        id: baseItems.id,
        name: baseItems.name,
        default_amount: baseItems.default_amount,
        frequency: baseItems.frequency,
      })
      .from(baseItems)
      .where(and(eq(baseItems.team_id, teamId), isNull(baseItems.archived_at)))
      .orderBy(asc(baseItems.sort_order)),
    db
      .select({ id: pe.id, base_item_id: pe.base_item_id, covers_expense_id: pe.covers_expense_id, cover_skip: pe.cover_skip, paid: pe.paid, cleared: pe.cleared, is_complete: pe.is_complete })
      .from(pe)
      .where(and(eq(pe.team_id, teamId), eq(pe.period_id, periodId))),
    db
      .select({
        expense_id: pe.id,
        base_item_id: pe.base_item_id,
        period_name: periods.period_name,
        paid_outside: pe.paid_outside,
        paid: pe.paid,
        cleared: pe.cleared,
        is_complete: pe.is_complete,
        is_split: pe.is_split,
      })
      .from(pe)
      .innerJoin(periods, eq(periods.id, pe.period_id))
      .where(and(eq(pe.team_id, teamId), eq(periods.kind, 'monthly'), ne(periods.status, 'complete')))
      .orderBy(desc(periods.period_month), desc(periods.created_at)),
  ])
  const lineByBase = new Map(inEvent.filter((l) => l.base_item_id).map((l) => [l.base_item_id as string, l]))
  const monthsByBase = new Map<string, BaselineMonth[]>()
  for (const m of monthly) {
    if (!m.base_item_id) continue
    const list = monthsByBase.get(m.base_item_id) ?? []
    monthsByBase.set(m.base_item_id, list)
    list.push({
      expense_id: m.expense_id,
      period_name: m.period_name,
      open: !m.paid_outside && !m.paid && !m.cleared && !m.is_complete && !m.is_split,
    })
  }
  return items.map((i) => {
    const line = lineByBase.get(i.id)
    return {
      ...i,
      default_amount: Number(i.default_amount) || 0,
      line_id: line?.id ?? null,
      line_paid: !!line && (line.paid || line.cleared || line.is_complete),
      covers_expense_id: line?.covers_expense_id ?? null,
      cover_skip: line?.cover_skip ?? false,
      months: monthsByBase.get(i.id) ?? [],
    }
  })
}

/**
 * Take a monthly bill back out of an event budget. If it had paid a month's bill,
 * that bill reopens in its monthly budget first.
 */
export async function removeBillFromEvent(periodId: string, lineId: string) {
  const teamId = await getWritableTeamId()
  const [line] = await db
    .select({ id: pe.id })
    .from(pe)
    .innerJoin(periods, eq(periods.id, pe.period_id))
    .where(and(
      eq(pe.id, lineId), eq(pe.team_id, teamId), eq(pe.period_id, periodId),
      eq(periods.kind, 'event'), isNotNull(pe.base_item_id),
    ))
  if (!line) throw new Error('That bill is not in this event')
  await uncoverEventLines(teamId, [lineId])
  await db.delete(pe).where(and(eq(pe.id, lineId), eq(pe.team_id, teamId)))
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** The monthly line an event line may pay: same team and bill, in a monthly budget. */
async function checkCoverTarget(teamId: string, baseItemId: string, target: string | null) {
  if (!target) return
  const [row] = await db
    .select({ id: pe.id })
    .from(pe)
    .innerJoin(periods, eq(periods.id, pe.period_id))
    .where(and(eq(pe.id, target), eq(pe.team_id, teamId), eq(pe.base_item_id, baseItemId), eq(periods.kind, 'monthly')))
  if (!row) throw new Error('That monthly bill was not found')
}

/**
 * Add a Baseline bill to an event budget so it can be paid from the event.
 * `coversExpenseId` is the monthly line it pays ("For Nov 2026"); null = event only.
 */
export async function addBaselineToEvent(periodId: string, baseItemId: string, coversExpenseId: string | null) {
  const teamId = await getWritableTeamId()

  const [period] = await db
    .select({ kind: periods.kind })
    .from(periods)
    .where(and(eq(periods.id, periodId), eq(periods.team_id, teamId)))
  if (!period) throw new Error('Budget not found')
  if (period.kind !== 'event') throw new Error('Monthly bills can only be added to event budgets')

  const [item] = await db
    .select()
    .from(baseItems)
    .where(and(eq(baseItems.id, baseItemId), eq(baseItems.team_id, teamId)))
  if (!item) throw new Error('Bill not found')
  await checkCoverTarget(teamId, baseItemId, coversExpenseId)

  const [dupe] = await db
    .select({ id: pe.id })
    .from(pe)
    .where(and(eq(pe.team_id, teamId), eq(pe.period_id, periodId), eq(pe.base_item_id, baseItemId)))
    .limit(1)
  if (dupe) return setEventLineCover(dupe.id, coversExpenseId)

  const [{ n }] = await db
    .select({ n: count() })
    .from(pe)
    .where(and(eq(pe.team_id, teamId), eq(pe.period_id, periodId)))

  await db.insert(pe).values({
    period_id: periodId,
    team_id: teamId,
    base_item_id: item.id,
    name: item.name,
    default_amount: item.default_amount,
    due_day: item.due_day,
    account: item.account,
    priority_category: item.priority_category,
    frequency: item.frequency,
    auto_pay: item.auto_pay,
    pay_url: item.pay_url,
    notes: item.notes,
    tags: item.tags || [],
    debt_id: item.debt_id ?? null,
    savings_goal_id: item.savings_goal_id ?? null,
    track_spending: item.track_spending ?? false,
    cost_type: item.cost_type ?? null,
    pay_now: false,
    transferred: false,
    paid: false,
    cleared: false,
    amount_override: null,
    override_notes: null,
    paid_amount: 0,
    sort_order: Number(n) || 0,
    covers_expense_id: coversExpenseId,
    cover_skip: coversExpenseId === null,
  })

  revalidatePath(`/periods/${periodId}`)
}

/**
 * Change which monthly bill an event line pays (or make it event only). If it's already
 * paid, the old monthly bill reopens and the new one closes.
 */
export async function setEventLineCover(expenseId: string, coversExpenseId: string | null) {
  const teamId = await getWritableTeamId()

  const [line] = await db
    .select({ base_item_id: pe.base_item_id, period_id: pe.period_id, kind: periods.kind })
    .from(pe)
    .innerJoin(periods, eq(periods.id, pe.period_id))
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  if (!line || line.kind !== 'event' || !line.base_item_id) throw new Error('Not a monthly bill in an event budget')
  await checkCoverTarget(teamId, line.base_item_id, coversExpenseId)

  await uncoverEventLines(teamId, [expenseId])
  await db
    .update(pe)
    .set({ covers_expense_id: coversExpenseId, cover_skip: coversExpenseId === null, updated_at: new Date().toISOString() })
    .where(and(eq(pe.id, expenseId), eq(pe.team_id, teamId)))
  await syncEventCover(teamId, expenseId)

  revalidatePath(`/periods/${line.period_id}`)
  revalidatePath('/periods', 'layout')
  revalidatePath('/')
}
