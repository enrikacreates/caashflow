'use server'

import { createClient } from '@/lib/supabase/server'
import { getUserTeamId } from '@/lib/supabase/helpers'
import { revalidatePath } from 'next/cache'
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'
import Anthropic from '@anthropic-ai/sdk'
import { DEDUCTION_KEYS } from '@/lib/calculations'
import type { PeriodExpenseTransfer, DeductionKey, IncomeType } from '@/lib/types'

type SupabaseServer = Awaited<ReturnType<typeof createClient>>

const round2 = (n: number) => Math.round(n * 100) / 100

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
  const teamId = await getUserTeamId()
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  // Fetch the expense to check for linked debt or savings goal
  const { data: expense, error: fetchError } = await supabase
    .from('period_expenses')
    .select('debt_id, savings_goal_id, amount_override, default_amount, paid_amount, period_id')
    .eq('id', expenseId)
    .eq('team_id', teamId)
    .single()

  if (fetchError || !expense) throw new Error('Expense not found')

  const effectiveAmount = expense.amount_override ?? expense.default_amount

  // Mark as paid and set paid_amount to full effective amount
  const { error: updateError } = await supabase
    .from('period_expenses')
    .update({ paid: true, paid_amount: effectiveAmount, updated_at: new Date().toISOString() })
    .eq('id', expenseId)
    .eq('team_id', teamId)

  if (updateError) throw new Error(`Failed to mark expense paid: ${updateError.message}`)

  let exceedsMinimum = false
  let savingsExceedsMonthly = false
  let savingsAchieved = false

  // Delta = what's newly being paid (avoid double-counting on re-check)
  const paymentDelta = effectiveAmount - (expense.paid_amount ?? 0)
  const paymentAmount = effectiveAmount

  if (expense.debt_id && paymentDelta > 0) {
    const { data: debt, error: debtFetchError } = await supabase
      .from('debts')
      .select('current_balance, minimum_payment')
      .eq('id', expense.debt_id)
      .eq('team_id', teamId)
      .single()

    if (!debtFetchError && debt) {
      const newBalance = Math.max(0, debt.current_balance - paymentDelta)
      exceedsMinimum =
        debt.minimum_payment !== null && paymentAmount > debt.minimum_payment

      await supabase
        .from('debts')
        .update({ current_balance: newBalance, updated_at: new Date().toISOString() })
        .eq('id', expense.debt_id)
        .eq('team_id', teamId)

      revalidatePath('/debts')
    }
  }

  if (expense.savings_goal_id && paymentDelta > 0) {
    const { data: goal, error: goalFetchError } = await supabase
      .from('savings_goals')
      .select('current_amount, target_amount, monthly_contribution')
      .eq('id', expense.savings_goal_id)
      .eq('team_id', teamId)
      .single()

    if (!goalFetchError && goal) {
      const newAmount = goal.current_amount + paymentDelta
      savingsExceedsMonthly =
        goal.monthly_contribution !== null && paymentAmount > goal.monthly_contribution
      savingsAchieved = newAmount >= goal.target_amount

      await supabase
        .from('savings_goals')
        .update({ current_amount: newAmount, updated_at: new Date().toISOString() })
        .eq('id', expense.savings_goal_id)
        .eq('team_id', teamId)

      revalidatePath('/savings')
    }
  }

  revalidatePath(`/periods/${expense.period_id}`)
  revalidatePath('/periods')
  return { exceedsMinimum, savingsExceedsMonthly, savingsAchieved }
}

export async function updateExpenseField(
  expenseId: string,
  field: string,
  value: boolean | number | string | null
) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data, error } = await supabase
    .from('period_expenses')
    .update({ [field]: value, updated_at: new Date().toISOString() })
    .eq('id', expenseId)
    .eq('team_id', teamId)
    .select('period_id')
    .single()

  if (error) throw new Error(`Failed to update expense field: ${error.message}`)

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
  },
  alsoMasterBaseItemId?: string | null
) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data, error } = await supabase
    .from('period_expenses')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('id', expenseId)
    .eq('team_id', teamId)
    .select('period_id')
    .single()

  if (error) throw new Error(`Failed to update expense: ${error.message}`)

  if (alsoMasterBaseItemId) {
    const { error: masterErr } = await supabase
      .from('base_budget_items')
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq('id', alsoMasterBaseItemId)
      .eq('team_id', teamId)
    if (masterErr) throw new Error(`Failed to update baseline item: ${masterErr.message}`)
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_expenses')
    .update({ ...data, updated_at: new Date().toISOString() })
    .eq('id', expenseId)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to bulk update expense: ${error.message}`)

  revalidatePath('/periods')
}

/** Mark (or clear) a deduction type (tithe|savings|tax|profit|fun_money) as set aside/paid for this period. */
export async function setDeductionPaid(periodId: string, sessionId: string, key: string, done: boolean) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: row } = await supabase
    .from('budget_sessions')
    .select('deduction_paid')
    .eq('id', sessionId)
    .eq('team_id', teamId)
    .single()

  const next = { ...((row?.deduction_paid ?? {}) as Record<string, boolean>) }
  if (done) next[key] = true
  else delete next[key]

  const { error } = await supabase
    .from('budget_sessions')
    .update({ deduction_paid: next, updated_at: new Date().toISOString() })
    .eq('id', sessionId)
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to update deduction status: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
}

/** Toggle whether a deduction (e.g. Giving) is taken as cash this session. */
export async function setDeductionCash(periodId: string, sessionId: string, key: string, on: boolean) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: row } = await supabase
    .from('budget_sessions')
    .select('deduction_cash')
    .eq('id', sessionId)
    .eq('team_id', teamId)
    .single()

  const next = { ...((row?.deduction_cash ?? {}) as Record<string, boolean>) }
  if (on) next[key] = true
  else delete next[key]

  const { error } = await supabase
    .from('budget_sessions')
    .update({ deduction_cash: next, updated_at: new Date().toISOString() })
    .eq('id', sessionId)
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to update deduction cash flag: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
}

/** Mark (or clear) an account's transfer as completed for this period. */
export async function setAccountTransferDone(periodId: string, sessionId: string, accountName: string, done: boolean) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  // Upsert (don't delete) so the row's cash_done flag is preserved.
  const { error } = await supabase
    .from('period_account_transfers')
    .upsert(
      { period_id: periodId, session_id: sessionId, team_id: teamId, account_name: accountName, transferred: done, updated_at: new Date().toISOString() },
      { onConflict: 'session_id,account_name' }
    )
  if (error) throw new Error(`Failed to update transfer: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
}

/** Mark (or clear) that an account's cash has been withdrawn for this period. */
export async function setAccountCashDone(periodId: string, sessionId: string, accountName: string, done: boolean) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_account_transfers')
    .upsert(
      { period_id: periodId, session_id: sessionId, team_id: teamId, account_name: accountName, cash_done: done, updated_at: new Date().toISOString() },
      { onConflict: 'session_id,account_name' }
    )
  if (error) throw new Error(`Failed to update cash status: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
}

export async function updateDeductionOverrides(
  periodId: string,
  sessionId: string,
  overrides: Record<string, number | null>
) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  // Fetch current overrides so we merge instead of replace
  const { data: period, error: fetchError } = await supabase
    .from('budget_sessions')
    .select('deduction_overrides')
    .eq('id', sessionId)
    .eq('team_id', teamId)
    .single()

  if (fetchError) throw new Error(`Failed to fetch session overrides: ${fetchError.message}`)

  const current = (period?.deduction_overrides as Record<string, number | null>) || {}
  const merged = { ...current, ...overrides }

  // Remove null keys (null = reset to default)
  for (const key of Object.keys(merged)) {
    if (merged[key] === null || merged[key] === undefined) {
      delete merged[key]
    }
  }

  const { error } = await supabase
    .from('budget_sessions')
    .update({
      deduction_overrides: merged,
      updated_at: new Date().toISOString(),
    })
    .eq('id', sessionId)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to update deduction overrides: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
}

/** Capture an adjustment line (amount + optional note) into the period ledger. */
export async function addAdjustment(periodId: string, sessionId: string, amount: number, note: string | null) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: existing } = await supabase
    .from('period_adjustments')
    .select('sort_order')
    .eq('period_id', periodId)
    .eq('team_id', teamId)
    .order('sort_order', { ascending: false })
    .limit(1)

  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  const { error } = await supabase.from('period_adjustments').insert({
    team_id: teamId,
    period_id: periodId,
    session_id: sessionId,
    amount,
    note,
    sort_order: nextOrder,
  })

  if (error) throw new Error(`Failed to add adjustment: ${error.message}`)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Update an adjustment line (signed amount and/or note). */
export async function updateAdjustment(
  id: string,
  periodId: string,
  data: Partial<{ amount: number; note: string | null }>
) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_adjustments')
    .update({ ...data, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to update adjustment: ${error.message}`)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Remove an adjustment line. */
export async function removeAdjustment(id: string, periodId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_adjustments')
    .delete()
    .eq('id', id)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to remove adjustment: ${error.message}`)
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: existing } = await supabase
    .from('period_expenses')
    .select('sort_order')
    .eq('period_id', periodId)
    .eq('team_id', teamId)
    .order('sort_order', { ascending: false })
    .limit(1)

  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  const { error } = await supabase.from('period_expenses').insert({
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

  if (error) throw new Error(`Failed to add one-time expense: ${error.message}`)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Delete a period expense (used for ad-hoc one-time items; sub-payments cascade). */
export async function removePeriodExpense(id: string, periodId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_expenses')
    .delete()
    .eq('id', id)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to remove expense: ${error.message}`)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

// ── Split / sub-payments ─────────────────────────────────────────────────────

/** Toggle whether an expense is split into sub-payments. Seeds one row when enabling. */
export async function toggleExpenseSplit(expenseId: string, periodId: string, isSplit: boolean) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_expenses')
    .update({ is_split: isSplit, updated_at: new Date().toISOString() })
    .eq('id', expenseId)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to toggle split: ${error.message}`)

  if (isSplit) {
    const { data: existing } = await supabase
      .from('period_expense_payments')
      .select('id')
      .eq('period_expense_id', expenseId)
      .eq('team_id', teamId)
      .limit(1)

    if (!existing || existing.length === 0) {
      // Payment 1 is what's on the line now and keeps its state: a bill already funded or
      // paid in a session stays that way. When this month's amount was trimmed (Rent $1,850
      // of $3,300), Payment 2 picks up the rest, ready for the next check.
      const { data: line } = await supabase
        .from('period_expenses')
        .select('default_amount, amount_override, pay_now, paid, transferred, cleared, paid_amount, session_id')
        .eq('id', expenseId)
        .eq('team_id', teamId)
        .single()
      const first = Number(line?.amount_override ?? line?.default_amount ?? 0)
      const whole = Math.max(Number(line?.default_amount ?? 0), first)
      const rest = Math.round((whole - first) * 100) / 100
      const rows: Record<string, unknown>[] = [{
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
      const { error: insertError } = await supabase.from('period_expense_payments').insert(rows)
      if (insertError) throw new Error(`Failed to split: ${insertError.message}`)
    }
  }

  revalidatePath(`/periods/${periodId}`)
}

/** Add a new sub-payment row to a split expense. */
/** Add a payment to a split bill. `amount` is what's still left of the bill (worked out on screen). */
export async function addExpensePayment(expenseId: string, periodId: string, amount = 0) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: existing } = await supabase
    .from('period_expense_payments')
    .select('sort_order')
    .eq('period_expense_id', expenseId)
    .eq('team_id', teamId)
    .order('sort_order', { ascending: false })
    .limit(1)

  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  const { error } = await supabase.from('period_expense_payments').insert({
    team_id: teamId,
    period_expense_id: expenseId,
    label: `Payment ${nextOrder + 1}`,
    amount: Math.max(0, Math.round(amount * 100) / 100),
    sort_order: nextOrder,
  })

  if (error) throw new Error(`Failed to add payment: ${error.message}`)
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  let savingsAchieved = false
  let exceedsMinimum = false
  let savingsExceedsMonthly = false

  if (data.paid !== undefined) {
    const { data: payment } = await supabase
      .from('period_expense_payments')
      .select('amount, paid, period_expense_id')
      .eq('id', paymentId)
      .eq('team_id', teamId)
      .single()

    if (payment && payment.paid !== data.paid) {
      const { data: parent } = await supabase
        .from('period_expenses')
        .select('debt_id, savings_goal_id')
        .eq('id', payment.period_expense_id)
        .eq('team_id', teamId)
        .single()

      const amt = data.amount !== undefined ? data.amount : payment.amount
      const delta = data.paid ? amt : -amt

      if (parent?.debt_id && delta !== 0) {
        const { data: debt } = await supabase
          .from('debts')
          .select('current_balance, minimum_payment')
          .eq('id', parent.debt_id)
          .eq('team_id', teamId)
          .single()
        if (debt) {
          exceedsMinimum = debt.minimum_payment !== null && delta > debt.minimum_payment
          await supabase
            .from('debts')
            .update({ current_balance: Math.max(0, debt.current_balance - delta), updated_at: new Date().toISOString() })
            .eq('id', parent.debt_id)
            .eq('team_id', teamId)
          revalidatePath('/debts')
        }
      }

      if (parent?.savings_goal_id && delta !== 0) {
        const { data: goal } = await supabase
          .from('savings_goals')
          .select('current_amount, target_amount, monthly_contribution')
          .eq('id', parent.savings_goal_id)
          .eq('team_id', teamId)
          .single()
        if (goal) {
          const newAmount = Math.max(0, goal.current_amount + delta)
          savingsExceedsMonthly = goal.monthly_contribution !== null && delta > goal.monthly_contribution
          savingsAchieved = newAmount >= goal.target_amount && goal.current_amount < goal.target_amount
          await supabase
            .from('savings_goals')
            .update({ current_amount: newAmount, updated_at: new Date().toISOString() })
            .eq('id', parent.savings_goal_id)
            .eq('team_id', teamId)
          revalidatePath('/savings')
        }
      }
    }
  }

  const { error } = await supabase
    .from('period_expense_payments')
    .update({ ...data, updated_at: new Date().toISOString() })
    .eq('id', paymentId)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to update payment: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
  return { savingsAchieved, exceedsMinimum, savingsExceedsMonthly }
}

/** Remove a sub-payment row. */
export async function removeExpensePayment(paymentId: string, periodId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_expense_payments')
    .delete()
    .eq('id', paymentId)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to remove payment: ${error.message}`)
  revalidatePath(`/periods/${periodId}`)
}

// ── Spend ledger (per-line adjustments) ──────────────────────────────────────

type RippleFlags = { exceedsMinimum: boolean; savingsExceedsMonthly: boolean; savingsAchieved: boolean }
const NO_RIPPLE: RippleFlags = { exceedsMinimum: false, savingsExceedsMonthly: false, savingsAchieved: false }

/** Apply a spend delta to a line's linked debt / savings goal; returns milestone flags for confetti. */
async function applyLedgerDelta(
  supabase: SupabaseServer,
  teamId: string,
  expense: { debt_id: string | null; savings_goal_id: string | null },
  delta: number
): Promise<RippleFlags> {
  const flags: RippleFlags = { ...NO_RIPPLE }
  if (delta === 0) return flags
  if (expense.debt_id) {
    const { data: debt } = await supabase
      .from('debts')
      .select('current_balance, minimum_payment')
      .eq('id', expense.debt_id)
      .eq('team_id', teamId)
      .single()
    if (debt) {
      if (delta > 0 && debt.minimum_payment !== null) flags.exceedsMinimum = delta > Number(debt.minimum_payment)
      await supabase
        .from('debts')
        .update({ current_balance: Math.max(0, Number(debt.current_balance) - delta), updated_at: new Date().toISOString() })
        .eq('id', expense.debt_id)
        .eq('team_id', teamId)
      revalidatePath('/debts')
    }
  }
  if (expense.savings_goal_id) {
    const { data: goal } = await supabase
      .from('savings_goals')
      .select('current_amount, target_amount, monthly_contribution')
      .eq('id', expense.savings_goal_id)
      .eq('team_id', teamId)
      .single()
    if (goal) {
      const newAmount = Math.max(0, Number(goal.current_amount) + delta)
      if (delta > 0) {
        if (goal.monthly_contribution !== null) flags.savingsExceedsMonthly = delta > Number(goal.monthly_contribution)
        flags.savingsAchieved = newAmount >= Number(goal.target_amount) && Number(goal.current_amount) < Number(goal.target_amount)
      }
      await supabase
        .from('savings_goals')
        .update({ current_amount: newAmount, updated_at: new Date().toISOString() })
        .eq('id', expense.savings_goal_id)
        .eq('team_id', teamId)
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
  supabase: SupabaseServer,
  teamId: string,
  expenseId: string,
  opts: { forceClosed?: boolean } = {}
): Promise<RippleFlags> {
  const { data: exp } = await supabase
    .from('period_expenses')
    .select('default_amount, amount_override, paid_amount, paid, is_complete, track_spending, debt_id, savings_goal_id')
    .eq('id', expenseId)
    .eq('team_id', teamId)
    .single()
  if (!exp) return { ...NO_RIPPLE }

  const { data: rows } = await supabase
    .from('period_expense_adjustments')
    .select('amount')
    .eq('period_expense_id', expenseId)
    .eq('team_id', teamId)
    .is('period_expense_payment_id', null) // whole-line spends only; installment spends reconcile per sub-payment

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

  const flags = await applyLedgerDelta(supabase, teamId, exp, delta)

  const update: Record<string, unknown> = {
    paid_amount: newSpent,
    cleared: closed,
    is_complete: closed,
    paid: closed ? true : exp.paid, // funded/paying mode stays on; closing implies it
    updated_at: new Date().toISOString(),
  }
  if (closed) update.pay_now = false

  await supabase
    .from('period_expenses')
    .update(update)
    .eq('id', expenseId)
    .eq('team_id', teamId)

  return flags
}

/**
 * Reconcile a single split installment's booked spend with its own ledger. Mirrors the line-level
 * reconcile but scoped to a sub-payment: paid_amount = its logged total, auto-paid/cleared once
 * fully spent. Ripples the delta to the parent line's linked debt/savings, and seals the parent
 * once every installment is cleared.
 */
async function reconcilePaymentSpend(supabase: SupabaseServer, teamId: string, paymentId: string): Promise<RippleFlags> {
  const { data: pay } = await supabase
    .from('period_expense_payments')
    .select('amount, paid_amount, period_expense_id')
    .eq('id', paymentId)
    .eq('team_id', teamId)
    .single()
  if (!pay) return { ...NO_RIPPLE }

  const { data: rows } = await supabase
    .from('period_expense_adjustments')
    .select('amount')
    .eq('period_expense_payment_id', paymentId)
    .eq('team_id', teamId)

  const ledgerSum = round2((rows ?? []).reduce((s, r) => s + (Number(r.amount) || 0), 0))
  const funded = Number(pay.amount) || 0
  const closed = funded > 0 && ledgerSum >= funded - 0.005
  const newSpent = closed ? round2(Math.max(funded, ledgerSum)) : ledgerSum
  const delta = round2(newSpent - (Number(pay.paid_amount) || 0))

  // Ripple to the parent line's linked debt / savings goal.
  const { data: parent } = await supabase
    .from('period_expenses')
    .select('debt_id, savings_goal_id')
    .eq('id', pay.period_expense_id)
    .eq('team_id', teamId)
    .single()
  const flags = parent ? await applyLedgerDelta(supabase, teamId, parent, delta) : { ...NO_RIPPLE }

  const update: Record<string, unknown> = { paid_amount: newSpent, paid: closed, updated_at: new Date().toISOString() }
  if (closed) { update.cleared = true; update.pay_now = false }
  await supabase
    .from('period_expense_payments')
    .update(update)
    .eq('id', paymentId)
    .eq('team_id', teamId)

  // Seal the parent split once every installment is cleared.
  const { data: subs } = await supabase
    .from('period_expense_payments')
    .select('cleared')
    .eq('period_expense_id', pay.period_expense_id)
    .eq('team_id', teamId)
  const allCleared = (subs ?? []).length > 0 && (subs ?? []).every((s) => s.cleared)
  await supabase
    .from('period_expenses')
    .update({ is_complete: allCleared, updated_at: new Date().toISOString() })
    .eq('id', pay.period_expense_id)
    .eq('team_id', teamId)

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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: existing } = await supabase
    .from('period_expense_adjustments')
    .select('sort_order')
    .eq('period_expense_id', expenseId)
    .eq('team_id', teamId)
    .order('sort_order', { ascending: false })
    .limit(1)
  const nextOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0

  const { error } = await supabase.from('period_expense_adjustments').insert({
    team_id: teamId,
    period_expense_id: expenseId,
    period_expense_payment_id: paymentId,
    amount,
    note,
    image_url: imageUrl,
    sort_order: nextOrder,
  })
  if (error) throw new Error(`Failed to log spend: ${error.message}`)

  if (paymentId) await reconcilePaymentSpend(supabase, teamId, paymentId)
  else await reconcileExpenseSpend(supabase, teamId, expenseId)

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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: row } = await supabase
    .from('period_expense_adjustments')
    .select('period_expense_id, period_expense_payment_id')
    .eq('id', adjustmentId)
    .eq('team_id', teamId)
    .single()
  if (!row) throw new Error('Spend entry not found')

  const { error } = await supabase
    .from('period_expense_adjustments')
    .update({ ...data, updated_at: new Date().toISOString() })
    .eq('id', adjustmentId)
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to update spend: ${error.message}`)

  if (row.period_expense_payment_id) await reconcilePaymentSpend(supabase, teamId, row.period_expense_payment_id)
  else await reconcileExpenseSpend(supabase, teamId, row.period_expense_id)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Remove a spend entry. Reverses its amount on linked debt/savings. */
export async function removeExpenseSpend(adjustmentId: string, periodId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: row } = await supabase
    .from('period_expense_adjustments')
    .select('period_expense_id, period_expense_payment_id')
    .eq('id', adjustmentId)
    .eq('team_id', teamId)
    .single()
  if (!row) throw new Error('Spend entry not found')

  const { error } = await supabase
    .from('period_expense_adjustments')
    .delete()
    .eq('id', adjustmentId)
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to remove spend: ${error.message}`)

  if (row.period_expense_payment_id) await reconcilePaymentSpend(supabase, teamId, row.period_expense_payment_id)
  else await reconcileExpenseSpend(supabase, teamId, row.period_expense_id)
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()
  const amt = round2(amount)
  if (fromExpenseId === toExpenseId) throw new Error('Pick a different destination')
  if (!(amt > 0)) throw new Error('Enter an amount greater than 0')

  const { data: from } = await supabase
    .from('period_expenses')
    .select('default_amount, amount_override, paid_amount, period_id')
    .eq('id', fromExpenseId).eq('team_id', teamId).single()
  const { data: to } = await supabase
    .from('period_expenses')
    .select('default_amount, amount_override, period_id')
    .eq('id', toExpenseId).eq('team_id', teamId).single()
  if (!from || !to) throw new Error('Expense not found')

  const available = availableToTransfer(from)
  if (amt > available + 0.005) throw new Error(`Only ${available} available to move from this line`)

  const fromFunded = from.amount_override ?? from.default_amount ?? 0
  const toFunded = to.amount_override ?? to.default_amount ?? 0
  const newFrom = round2(fromFunded - amt)
  const newTo = round2(toFunded + amt)

  await supabase.from('period_expenses')
    .update({ amount_override: newFrom === from.default_amount ? null : newFrom, updated_at: new Date().toISOString() })
    .eq('id', fromExpenseId).eq('team_id', teamId)
  await supabase.from('period_expenses')
    .update({ amount_override: newTo === to.default_amount ? null : newTo, updated_at: new Date().toISOString() })
    .eq('id', toExpenseId).eq('team_id', teamId)

  const { data: row, error } = await supabase.from('period_expense_transfers').insert({
    team_id: teamId,
    period_id: from.period_id,
    from_expense_id: fromExpenseId,
    to_expense_id: toExpenseId,
    amount: amt,
    note,
  }).select().single()
  if (error) throw new Error(`Failed to log transfer: ${error.message}`)

  revalidatePath(`/periods/${from.period_id}`)
  revalidatePath('/periods')
  revalidatePath('/')
  return row as PeriodExpenseTransfer
}

/** Reverse a logged transfer — give the amount back to the source, take it from the destination. */
export async function undoTransfer(transferId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: t } = await supabase
    .from('period_expense_transfers')
    .select('from_expense_id, to_expense_id, amount, period_id')
    .eq('id', transferId).eq('team_id', teamId).single()
  if (!t) throw new Error('Transfer not found')

  const { data: from } = await supabase.from('period_expenses').select('default_amount, amount_override').eq('id', t.from_expense_id).eq('team_id', teamId).single()
  const { data: to } = await supabase.from('period_expenses').select('default_amount, amount_override').eq('id', t.to_expense_id).eq('team_id', teamId).single()

  if (from) {
    const back = round2((from.amount_override ?? from.default_amount ?? 0) + Number(t.amount))
    await supabase.from('period_expenses').update({ amount_override: back === from.default_amount ? null : back, updated_at: new Date().toISOString() }).eq('id', t.from_expense_id).eq('team_id', teamId)
  }
  if (to) {
    const back = round2(Math.max(0, (to.amount_override ?? to.default_amount ?? 0) - Number(t.amount)))
    await supabase.from('period_expenses').update({ amount_override: back === to.default_amount ? null : back, updated_at: new Date().toISOString() }).eq('id', t.to_expense_id).eq('team_id', teamId)
  }

  await supabase.from('period_expense_transfers').delete().eq('id', transferId).eq('team_id', teamId)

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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  await supabase
    .from('period_expenses')
    .update({ paid: value, updated_at: new Date().toISOString() })
    .eq('id', expenseId)
    .eq('team_id', teamId)

  const flags = await reconcileExpenseSpend(supabase, teamId, expenseId)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
  return flags
}

export async function setExpenseCleared(expenseId: string, periodId: string, value: boolean): Promise<RippleFlags> {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  // Clearing books the line to its funded amount (counts as paid in the roundup) and seals it;
  // unchecking reverses the top-up back to the logged total. reconcile ripples the delta.
  const flags = await reconcileExpenseSpend(supabase, teamId, expenseId, { forceClosed: value })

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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: singles } = await supabase
    .from('period_expenses')
    .select('id')
    .eq('period_id', periodId).eq('team_id', teamId)
    .eq('pay_now', true).eq('is_split', false).eq('session_id', sessionId).eq('is_complete', false)
  for (const e of singles ?? []) {
    await reconcileExpenseSpend(supabase, teamId, e.id, { forceClosed: true })
  }

  const { data: splits } = await supabase
    .from('period_expenses').select('id')
    .eq('period_id', periodId).eq('team_id', teamId)
    .eq('is_split', true).eq('is_complete', false)
  const splitIds = (splits ?? []).map((s) => s.id)
  if (splitIds.length) {
    const { data: subs } = await supabase
      .from('period_expense_payments').select('id, period_expense_id')
      .eq('team_id', teamId).eq('pay_now', true).eq('session_id', sessionId).in('period_expense_id', splitIds)
    if (subs && subs.length) {
      await supabase.from('period_expense_payments')
        .update({ cleared: true, pay_now: false, updated_at: new Date().toISOString() })
        .in('id', subs.map((s) => s.id))
      // Seal a split bill only once every installment is cleared: an unfunded one (Rent's
      // second half) still has to be paid from a later check
      const affected = [...new Set(subs.map((s) => s.period_expense_id))]
      const { data: remaining } = await supabase
        .from('period_expense_payments').select('period_expense_id')
        .eq('team_id', teamId).eq('cleared', false).in('period_expense_id', affected)
      const stillActive = new Set((remaining ?? []).map((r) => r.period_expense_id))
      const sealed = affected.filter((id) => !stillActive.has(id))
      if (sealed.length) {
        await supabase.from('period_expenses')
          .update({ is_complete: true, updated_at: new Date().toISOString() })
          .eq('team_id', teamId).in('id', sealed)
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_expenses')
    .update({ is_overdue: value, updated_at: new Date().toISOString() })
    .eq('id', expenseId)
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to mark late: ${error.message}`)

  const { data: copies } = await supabase
    .from('period_expenses')
    .select('id, pay_now, paid, cleared, paid_amount, is_split, is_complete')
    .eq('team_id', teamId)
    .eq('late_copy_of', expenseId)

  if (value) {
    if (!copies?.length) {
      const { data: l, error: findError } = await supabase
        .from('period_expenses').select('*').eq('id', expenseId).eq('team_id', teamId).single()
      if (findError) throw new Error(`Failed to find that bill: ${findError.message}`)
      const { error: insertError } = await supabase.from('period_expenses').insert({
        ...freshLineFrom(l, periodId, teamId),
        // This month's bill is the line's usual amount, whatever was typed on the late one
        default_amount: l.default_amount,
        urgent: true,
        late_copy_of: expenseId,
      })
      if (insertError) throw new Error(`Failed to add this month's bill: ${insertError.message}`)
    }
  } else {
    const untouched = (copies ?? []).filter(
      (c) => !c.pay_now && !c.paid && !c.cleared && !c.is_split && !c.is_complete && !Number(c.paid_amount)
    )
    if (untouched.length) {
      await supabase.from('period_expenses').delete().eq('team_id', teamId).in('id', untouched.map((c) => c.id))
    }
  }

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Link income to a budget session — the newest session when none is given (e.g. from the Invoices page). */
export async function linkInvoiceToPeriod(periodId: string, invoiceId: string, sessionId?: string) {
  const supabase = await createClient()

  const { error } = await supabase
    .from('period_linked_invoices')
    .insert({
      period_id: periodId,
      session_id: sessionId ?? (await newestSessionId(supabase, periodId)),
      invoice_id: invoiceId,
      skip_deductions: await defaultSkipDeductions(supabase, periodId),
    })

  if (error) throw new Error(`Failed to link invoice to period: ${error.message}`)

  // Assigning income to a period means the money has landed: promote it to received
  // (set received date if missing) and flag it budgeted.
  const { data: existing } = await supabase
    .from('invoices')
    .select('actual_received_date')
    .eq('id', invoiceId)
    .single()

  await supabase
    .from('invoices')
    .update({
      status: 'received',
      actual_received_date: existing?.actual_received_date ?? new Date().toISOString().slice(0, 10),
      budgeted: true,
      updated_at: new Date().toISOString(),
    })
    .eq('id', invoiceId)

  await recalculatePeriodIncome(periodId)
  revalidatePath('/invoices')
}

export async function unlinkInvoiceFromPeriod(periodId: string, invoiceId: string) {
  const supabase = await createClient()

  const { error } = await supabase
    .from('period_linked_invoices')
    .delete()
    .eq('period_id', periodId)
    .eq('invoice_id', invoiceId)

  if (error) throw new Error(`Failed to unlink invoice from period: ${error.message}`)

  // Check if invoice is still linked to any other periods — clear budgeted flag only if not
  const { count } = await supabase
    .from('period_linked_invoices')
    .select('*', { count: 'exact', head: true })
    .eq('invoice_id', invoiceId)

  if ((count ?? 0) === 0) {
    await supabase
      .from('invoices')
      .update({ budgeted: false, updated_at: new Date().toISOString() })
      .eq('id', invoiceId)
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_manual_income')
    .insert({
      period_id: periodId,
      session_id: sessionId,
      team_id: teamId,
      description,
      amount,
      skip_deductions: await defaultSkipDeductions(supabase, periodId),
    })

  if (error) throw new Error(`Failed to add manual income: ${error.message}`)

  await recalculatePeriodIncome(periodId)
}

/**
 * A fresh, unfunded copy of a budget line: same bill, priority, account and place in the
 * order, starting at what was budgeted on it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function freshLineFrom(l: any, periodId: string, teamId: string) {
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
  }
}

/**
 * Bring a bill settled earlier this month back into the pool as a fresh, unfunded line, for
 * when it still needs paying (a late bill, a second fill-up). The earlier line keeps its
 * history; the new one picks up the same priority, account and place in the order.
 */
export async function payExpenseAgain(expenseId: string, periodId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: l, error } = await supabase
    .from('period_expenses')
    .select('*')
    .eq('id', expenseId)
    .eq('team_id', teamId)
    .eq('period_id', periodId)
    .single()
  if (error) throw new Error(`Failed to find that bill: ${error.message}`)

  const { error: insertError } = await supabase.from('period_expenses').insert(freshLineFrom(l, periodId, teamId))
  if (insertError) throw new Error(`Failed to add that bill again: ${insertError.message}`)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Fix a manual income entry in place (a typo in the name or the cents). */
export async function updateManualIncome(id: string, data: { description?: string; amount?: number }) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const update: Record<string, unknown> = {}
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

  const { data: row, error } = await supabase
    .from('period_manual_income')
    .update(update)
    .eq('id', id)
    .eq('team_id', teamId)
    .select('period_id')
    .single()
  if (error) throw new Error(`Failed to update income: ${error.message}`)

  await recalculatePeriodIncome(row.period_id)
}

export async function removeManualIncome(id: string) {
  const supabase = await createClient()

  // Fetch the record first to get periodId for revalidation
  const { data: record, error: fetchError } = await supabase
    .from('period_manual_income')
    .select('period_id')
    .eq('id', id)
    .single()

  if (fetchError) throw new Error(`Failed to find manual income entry: ${fetchError.message}`)

  const { error } = await supabase
    .from('period_manual_income')
    .delete()
    .eq('id', id)

  if (error) throw new Error(`Failed to remove manual income: ${error.message}`)

  await recalculatePeriodIncome(record.period_id)
}

async function newestSessionId(supabase: SupabaseServer, periodId: string): Promise<string | null> {
  const { data } = await supabase
    .from('budget_sessions').select('id').eq('period_id', periodId)
    .order('seq', { ascending: false }).limit(1).maybeSingle()
  return data?.id ?? null
}

/** Event budgets default new income to skip deductions; monthly budgets take them all. */
async function defaultSkipDeductions(supabase: SupabaseServer, periodId: string): Promise<string[]> {
  const { data } = await supabase.from('budget_periods').select('kind').eq('id', periodId).single()
  return data?.kind === 'event' ? [...DEDUCTION_KEYS] : []
}

type IncomeSource = 'manual' | 'invoice'
const incomeTable = (source: IncomeSource) =>
  source === 'manual' ? 'period_manual_income' : 'period_linked_invoices'

/**
 * Set an income item's type. The type is a preset: paycheck takes every deduction
 * and counts in reports; gift/refund skip every deduction and (manual income) stay
 * out of reports. Individual deductions can still be toggled afterwards.
 */
export async function setIncomeType(source: IncomeSource, id: string, periodId: string, type: IncomeType) {
  const supabase = await createClient()
  const skip = type === 'paycheck' ? [] : [...DEDUCTION_KEYS]
  const update: Record<string, unknown> = { income_type: type, skip_deductions: skip }
  if (source === 'manual') update.exclude_from_reports = type !== 'paycheck'

  const { error } = await supabase.from(incomeTable(source)).update(update).eq('id', id)
  if (error) throw new Error(`Failed to set income type: ${error.message}`)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/** Turn one deduction on/off for a single income item. */
export async function setIncomeDeduction(source: IncomeSource, id: string, periodId: string, key: DeductionKey, on: boolean) {
  const supabase = await createClient()
  const { data: row, error: fetchError } = await supabase
    .from(incomeTable(source)).select('skip_deductions').eq('id', id).single()
  if (fetchError) throw new Error(`Failed to load income: ${fetchError.message}`)

  const current = new Set<string>((row?.skip_deductions as string[] | null) ?? [])
  if (on) current.delete(key)
  else current.add(key)

  const { error } = await supabase
    .from(incomeTable(source)).update({ skip_deductions: [...current] }).eq('id', id)
  if (error) throw new Error(`Failed to update income deductions: ${error.message}`)
  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

export async function recalculatePeriodIncome(periodId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  // Month total across every session: received linked invoices + manual income
  const { data: linkedInvoices, error: linkedError } = await supabase
    .from('period_linked_invoices')
    .select('invoice_id, invoices(amount, status)')
    .eq('period_id', periodId)

  if (linkedError) throw new Error(`Failed to fetch linked invoices: ${linkedError.message}`)

  const invoiceTotal = (linkedInvoices || []).reduce((sum, link) => {
    const invoice = link.invoices as unknown as { amount: number | string; status: string }
    if (invoice && invoice.status === 'received') {
      return sum + (Number(invoice.amount) || 0)
    }
    return sum
  }, 0)

  const { data: manualIncomeRows, error: manualError } = await supabase
    .from('period_manual_income')
    .select('amount')
    .eq('period_id', periodId)
    .eq('team_id', teamId)

  if (manualError) throw new Error(`Failed to fetch manual income: ${manualError.message}`)

  const manualTotal = (manualIncomeRows || []).reduce(
    (sum, row) => sum + (Number(row.amount) || 0),
    0
  )

  // Update the period's income_amount
  const { error: updateError } = await supabase
    .from('budget_periods')
    .update({
      income_amount: invoiceTotal + manualTotal,
      updated_at: new Date().toISOString(),
    })
    .eq('id', periodId)
    .eq('team_id', teamId)

  if (updateError) throw new Error(`Failed to update period income: ${updateError.message}`)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Flag a manual income row to be excluded from income reports/charts (gifts, paybacks, etc.). */
export async function setManualIncomeExcluded(id: string, periodId: string, value: boolean) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_manual_income')
    .update({ exclude_from_reports: value })
    .eq('id', id)
    .eq('team_id', teamId)

  if (error) throw new Error(`Failed to update manual income: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
  revalidatePath('/cashflow')
  revalidatePath('/invoices')
}

/** Bulk-set "transferred" on every to-pay item (single expenses + pay-checked installments). */
export async function bulkSetTransferred(periodId: string, sessionId: string, value: boolean) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  await supabase
    .from('period_expenses')
    .update({ transferred: value, updated_at: new Date().toISOString() })
    .eq('period_id', periodId).eq('team_id', teamId)
    .eq('pay_now', true).eq('is_split', false).eq('session_id', sessionId).eq('is_complete', false)

  const { data: splits } = await supabase
    .from('period_expenses')
    .select('id').eq('period_id', periodId).eq('team_id', teamId)
    .eq('is_split', true).eq('is_complete', false)
  const splitIds = (splits ?? []).map((e) => e.id)
  if (splitIds.length) {
    await supabase
      .from('period_expense_payments')
      .update({ transferred: value, updated_at: new Date().toISOString() })
      .eq('team_id', teamId).eq('pay_now', true).eq('session_id', sessionId).in('period_expense_id', splitIds)
  }

  revalidatePath(`/periods/${periodId}`)
}

/** Bulk-mark "paid" on every unpaid to-pay item — applies debt/savings ripples per item. */
export async function bulkMarkPaid(periodId: string, sessionId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: exps } = await supabase
    .from('period_expenses')
    .select('id').eq('period_id', periodId).eq('team_id', teamId)
    .eq('pay_now', true).eq('is_split', false).eq('session_id', sessionId).eq('paid', false).eq('is_complete', false)
  for (const e of exps ?? []) {
    await markExpensePaid(e.id)
  }

  const { data: splits } = await supabase
    .from('period_expenses')
    .select('id').eq('period_id', periodId).eq('team_id', teamId)
    .eq('is_split', true).eq('is_complete', false)
  const splitIds = (splits ?? []).map((e) => e.id)
  if (splitIds.length) {
    const { data: pays } = await supabase
      .from('period_expense_payments')
      .select('id').eq('team_id', teamId)
      .eq('pay_now', true).eq('paid', false).eq('session_id', sessionId).in('period_expense_id', splitIds)
    for (const p of pays ?? []) {
      await updateExpensePayment(p.id, periodId, { paid: true })
    }
  }

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/')
}

/* ─── Bills paid outside a budget ───────────────────────────────────── */

/** The line for a baseline bill in a month's budget: newest active budget, else newest. */
async function findBudgetLine(supabase: SupabaseServer, teamId: string, baseItemId: string, month: string): Promise<string | null> {
  const { data: periods } = await supabase
    .from('budget_periods')
    .select('id, status')
    .eq('team_id', teamId).eq('kind', 'monthly').eq('period_month', `${month}-01`)
    .order('created_at', { ascending: false })
  const period = (periods ?? []).find((p) => p.status !== 'complete') ?? periods?.[0]
  if (!period) return null
  const { data: line } = await supabase
    .from('period_expenses')
    .select('id')
    .eq('team_id', teamId).eq('period_id', period.id).eq('base_item_id', baseItemId)
    .limit(1).maybeSingle()
  return line?.id ?? null
}

/**
 * Close a budget line as paid outside the budget. Goes through the normal closing path so
 * linked debts and savings still move; paid_outside then keeps it out of the budget's math.
 * Clearing the session returns any funds it had committed from that session's income.
 */
async function closeLineAsPaidOutside(supabase: SupabaseServer, teamId: string, expenseId: string, amount: number) {
  const { data: line, error } = await supabase
    .from('period_expenses')
    .select('default_amount, amount_override')
    .eq('id', expenseId).eq('team_id', teamId).single()
  if (error || !line) throw new Error('Expense not found')
  const owed = line.amount_override ?? line.default_amount ?? 0
  await supabase
    .from('period_expenses')
    .update({
      paid_outside: true,
      pay_now: false,
      session_id: null,
      amount_override: round2(amount) === Number(owed) ? line.amount_override : round2(amount),
      updated_at: new Date().toISOString(),
    })
    .eq('id', expenseId).eq('team_id', teamId)
  return reconcileExpenseSpend(supabase, teamId, expenseId, { forceClosed: true })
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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  let targetId = input.expenseId ?? null
  let baseItemId = input.baseItemId ?? null
  if (targetId) {
    const { data: source } = await supabase
      .from('period_expenses')
      .select('base_item_id, budget_periods(period_month)')
      .eq('id', targetId).eq('team_id', teamId).single()
    baseItemId = source?.base_item_id ?? null
    const sourceMonth = (source?.budget_periods as unknown as { period_month: string | null } | null)?.period_month?.slice(0, 7)
    if (input.forMonth && baseItemId && input.forMonth !== sourceMonth) {
      targetId = await findBudgetLine(supabase, teamId, baseItemId, input.forMonth)
    }
  } else if (baseItemId && input.forMonth) {
    targetId = await findBudgetLine(supabase, teamId, baseItemId, input.forMonth)
  }
  if (!targetId && !(baseItemId && input.forMonth)) throw new Error('Pick the month this payment was for')

  let priorOverride: number | null = null
  if (targetId) {
    const { data: line } = await supabase
      .from('period_expenses')
      .select('amount_override, cleared, is_complete')
      .eq('id', targetId).eq('team_id', teamId).single()
    if (line?.cleared || line?.is_complete) throw new Error('That bill is already paid for that month')
    priorOverride = line?.amount_override ?? null
  }

  const { error } = await supabase.from('bill_payments').insert({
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
  if (error) throw new Error(`Failed to record payment: ${error.message}`)

  const flags = targetId ? await closeLineAsPaidOutside(supabase, teamId, targetId, input.amount) : { ...NO_RIPPLE }

  revalidatePath('/periods', 'layout')
  revalidatePath('/')
  return flags
}

/** Undo a bill paid outside a budget: the line goes back to unfunded and any debt/savings move reverses. */
export async function undoBillPaid(paymentId: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: payment, error } = await supabase
    .from('bill_payments')
    .select('expense_id, prior_amount_override')
    .eq('id', paymentId).eq('team_id', teamId).single()
  if (error || !payment) throw new Error('Payment not found')

  if (payment.expense_id) {
    await supabase
      .from('period_expenses')
      .update({
        paid_outside: false,
        paid: false,
        amount_override: payment.prior_amount_override,
        updated_at: new Date().toISOString(),
      })
      .eq('id', payment.expense_id).eq('team_id', teamId)
    await reconcileExpenseSpend(supabase, teamId, payment.expense_id, { forceClosed: false })
  }
  await supabase.from('bill_payments').delete().eq('id', paymentId).eq('team_id', teamId)

  revalidatePath('/periods', 'layout')
  revalidatePath('/')
}

/** A new budget picks up payments already made for its month, before it existed. */
export async function applyWaitingBillPayments(periodId: string, periodMonth: string) {
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: waiting } = await supabase
    .from('bill_payments')
    .select('id, base_item_id, amount')
    .eq('team_id', teamId).is('expense_id', null).eq('for_month', periodMonth)
  for (const payment of waiting ?? []) {
    if (!payment.base_item_id) continue
    const { data: line } = await supabase
      .from('period_expenses')
      .select('id, amount_override')
      .eq('team_id', teamId).eq('period_id', periodId).eq('base_item_id', payment.base_item_id)
      .limit(1).maybeSingle()
    if (!line) continue
    await supabase
      .from('bill_payments')
      .update({ expense_id: line.id, prior_amount_override: line.amount_override })
      .eq('id', payment.id).eq('team_id', teamId)
    await closeLineAsPaidOutside(supabase, teamId, line.id, Number(payment.amount))
  }
}

/* ─── Fill + reorder ────────────────────────────────────────────────── */

/** Check (or uncheck) Pay on several split payments at once: Fill, and its Undo. */
export async function setPaymentPayNowMany(periodId: string, ids: string[], value: boolean) {
  if (ids.length === 0) return
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_expense_payments')
    .update({ pay_now: value, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
    .in('id', ids)
  if (error) throw new Error(`Failed to update Pay: ${error.message}`)

  revalidatePath(`/periods/${periodId}`)
  revalidatePath('/periods')
  revalidatePath('/')
}

/** Check (or uncheck) Pay on several lines at once: Fill, and its Undo. */
export async function setPayNowMany(periodId: string, ids: string[], value: boolean) {
  if (ids.length === 0) return
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { error } = await supabase
    .from('period_expenses')
    .update({ pay_now: value, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
    .eq('period_id', periodId)
    .in('id', ids)
  if (error) throw new Error(`Failed to update Pay: ${error.message}`)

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
  const supabase = await createClient()
  const teamId = await getUserTeamId()

  const { data: rows, error: readError } = await supabase
    .from('period_expenses')
    .select('id, sort_order')
    .eq('team_id', teamId)
    .eq('period_id', periodId)
    .in('id', ids)
  if (readError) throw new Error(`Failed to load lines: ${readError.message}`)
  if ((rows ?? []).length !== ids.length) throw new Error('Some lines are no longer in this budget')

  const base = Math.min(...(rows ?? []).map((r) => r.sort_order ?? 0))
  const now = new Date().toISOString()
  const results = await Promise.all(
    ids.map((id, i) =>
      supabase.from('period_expenses').update({ sort_order: base + i, updated_at: now }).eq('id', id).eq('team_id', teamId)
    )
  )
  const failed = results.find((r) => r.error)
  if (failed?.error) throw new Error(`Failed to reorder: ${failed.error.message}`)

  revalidatePath(`/periods/${periodId}`)
}
