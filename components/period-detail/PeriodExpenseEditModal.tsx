'use client'

import { notifyError } from '@/lib/toast'
import { useState, useTransition, useRef, useEffect } from 'react'
import Link from 'next/link'
import { updatePeriodExpenseDetails, transferFunds, undoTransfer, undoBillPaid } from '@/app/actions/period-expenses'
import MarkPaidModal from '@/components/period-detail/MarkPaidModal'
import { archiveBaseItem } from '@/app/actions/base-budget'
import { localToday } from '@/lib/sessions'
import { formatCurrency } from '@/lib/utils'
import { getBudgetedAmount, getSpentSoFar } from '@/lib/calculations'
import MathInput from '@/components/ui/MathInput'
import { evalMath } from '@/lib/math-input'
import type { BillPayment, PeriodExpense, PeriodExpenseTransfer, Account, PriorityCategoryRecord, CostType } from '@/lib/types'
import CostTypePicker from '@/components/ui/CostTypePicker'

const round2 = (n: number) => Math.round(n * 100) / 100

export default function PeriodExpenseEditModal({
  expense, expenses = [], transfers = [], accounts, categories, onClose,
  onSaved, onArchived, focusMove = false, quick = false, billMonth, outsidePayment,
}: {
  expense: PeriodExpense
  expenses?: PeriodExpense[]
  transfers?: PeriodExpenseTransfer[]
  accounts: Account[]
  categories: PriorityCategoryRecord[]
  onClose: () => void
  // Applies the saved edits to the budget row immediately (optimistic)
  onSaved?: (patch: Partial<PeriodExpense>) => void
  // The bill was archived and this untouched line comes off: drop the row right away
  onArchived?: () => void
  focusMove?: boolean
  // Opened away from the budget's table (dashboard, Month tab): no Move funds, since the
  // other lines aren't at hand, and edits carry to the baseline unless unchecked
  quick?: boolean
  // The budget month this line belongs to (preselects the month when marking it paid)
  billMonth?: string
  // Set when this line was already paid outside a budget
  outsidePayment?: BillPayment
}) {
  const [markingPaid, setMarkingPaid] = useState(false)
  const [, startTransition] = useTransition()
  // A split part's amount is only a slice of the bill, so it never saves back to the baseline
  const isSplitPart = !!expense.annual_parts
  const [alsoMaster, setAlsoMaster] = useState(quick && !isSplitPart)
  const [trackSpending, setTrackSpending] = useState(expense.track_spending)
  const [costType, setCostType] = useState<CostType | null>(expense.cost_type ?? null)
  // Local amount state so the MathInput can hold an unresolved expression mid-typing.
  // Submit re-evaluates from `amountRaw` to catch un-blurred edits like "5*3".
  const [amount, setAmount] = useState<number>(expense.default_amount || 0)
  const [amountRaw, setAmountRaw] = useState<string>(expense.default_amount ? String(expense.default_amount) : '')
  const inputClass = 'w-full bg-bg-white border border-border rounded-sm px-4 py-2.5 text-caption focus:outline-none focus:border-primary transition-colors'

  // ─── Move funds — reallocate committed dollars between this line and another (zero-sum) ──
  // Only lines marked Pay hold real funds this check, so we work in committed dollars
  // (budgeted − booked spend), not the line's face amount. Local optimistic overrides track
  // the committed amount of single Pay lines as moves land in this session.
  const [funds, setFunds] = useState<Record<string, number>>({})
  // Is this line actually funded this check? Single → marked Pay & not settled; split → has Pay installments.
  const isActive = (e: PeriodExpense) => (e.is_split ? getBudgetedAmount(e) > 0 : !!e.pay_now && !e.is_complete)
  // Committed dollars on a line — reflects in-session moves for single Pay lines.
  const committedOf = (e: PeriodExpense) => {
    if (e.is_split) return getBudgetedAmount(e)
    if (!isActive(e)) return 0
    return funds[e.id] ?? (e.amount_override ?? e.default_amount ?? 0)
  }
  const availOf = (e: PeriodExpense) => round2(committedOf(e) - getSpentSoFar(e))
  const applyDelta = (id: string, delta: number) => {
    const e = expenses.find((x) => x.id === id)
    const base = e ? (e.amount_override ?? e.default_amount ?? 0) : 0
    setFunds((f) => ({ ...f, [id]: round2((f[id] ?? base) + delta) }))
  }

  const [moveDir, setMoveDir] = useState<'to' | 'from'>(focusMove ? 'from' : 'to')
  const [moveOther, setMoveOther] = useState('')
  const moveSectionRef = useRef<HTMLDivElement>(null)
  // When deep-linked from an overage prompt, scroll the Move funds section into view.
  useEffect(() => {
    if (focusMove) moveSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [focusMove])
  const [moveAmount, setMoveAmount] = useState('')
  const [moveError, setMoveError] = useState<string | null>(null)
  const [moving, startMove] = useTransition()
  const [history, setHistory] = useState<PeriodExpenseTransfer[]>(
    transfers.filter((t) => t.from_expense_id === expense.id || t.to_expense_id === expense.id),
  )
  const nameById = new Map(expenses.map((e) => [e.id, e.name]))
  // Eligible lines depend on direction: a destination just needs to be Pay (active); a source
  // also needs spare committed funds. Either way, non-Pay lines never appear (no real funds).
  const moveCandidates = expenses
    .filter((e) => e.id !== expense.id)
    .filter((e) => (moveDir === 'to' ? isActive(e) : availOf(e) > 0.005))
  const otherExp = expenses.find((e) => e.id === moveOther)
  // The line money comes OUT of in the move: "to" drains this line, "from" drains the other.
  const capSource = moveDir === 'to' ? expense : otherExp ?? null
  const moveCap = capSource ? availOf(capSource) : 0
  // This line must itself be Pay to take part (give in "to" mode, receive in "from" mode).
  const thisActive = isActive(expense)

  const handleMove = () => {
    const amt = round2(parseFloat(moveAmount))
    setMoveError(null)
    if (!thisActive) { setMoveError('Mark this line Pay to move funds'); return }
    if (!moveOther) { setMoveError(moveDir === 'to' ? 'Pick a destination line' : 'Pick a source line'); return }
    if (!(amt > 0)) { setMoveError('Enter an amount greater than 0'); return }
    if (amt > moveCap + 0.005) { setMoveError(`Only ${formatCurrency(moveCap)} available to move`); return }
    const fromId = moveDir === 'to' ? expense.id : moveOther
    const toId = moveDir === 'to' ? moveOther : expense.id
    // Show the move right away; roll it back if the server refuses it
    applyDelta(fromId, -amt)
    applyDelta(toId, amt)
    setMoveAmount('')
    setMoveOther('')
    startMove(async () => {
      try {
        const row = await transferFunds(fromId, toId, amt)
        if (row) setHistory((h) => [row, ...h])
      } catch (err) {
        applyDelta(fromId, amt)
        applyDelta(toId, -amt)
        setMoveError(err instanceof Error ? err.message : 'Move failed')
      }
    })
  }

  const handleUndo = (t: PeriodExpenseTransfer) => {
    startMove(async () => {
      try {
        await undoTransfer(t.id)
        setHistory((h) => h.filter((x) => x.id !== t.id))
        applyDelta(t.from_expense_id, Number(t.amount))
        applyDelta(t.to_expense_id, -Number(t.amount))
      } catch {
        setMoveError('Undo failed')
      }
    })
  }

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const due = (fd.get('due_day') as string)?.trim()
    // Resolve any un-blurred expression (e.g. "1.50*10") before save.
    const resolvedAmount = evalMath(amountRaw)
    const finalAmount = resolvedAmount != null ? Math.round(resolvedAmount * 100) / 100 : amount
    const patch = {
      name: (fd.get('name') as string).trim(),
      default_amount: finalAmount,
      account: ((fd.get('account') as string) || '').trim() || null,
      priority_category: ((fd.get('priority_category') as string) || '').trim() || null,
      due_day: due ? parseInt(due, 10) : null,
      pay_url: ((fd.get('pay_url') as string) || '').trim() || null,
      notes: ((fd.get('notes') as string) || '').trim() || null,
      track_spending: trackSpending,
      cost_type: costType,
    }
    // Close now and show the edits on the row; the server saves in the background
    onClose()
    startTransition(async () => {
      onSaved?.(patch)
      try { await updatePeriodExpenseDetails(expense.id, patch, alsoMaster ? expense.base_item_id : null) }
      catch { notifyError('Could not save that expense. Please try again.') }
    })
  }

  const handleUndoPaid = () => {
    if (!outsidePayment) return
    onClose()
    startTransition(async () => {
      onSaved?.({ paid_outside: false, is_complete: false, cleared: false, paid: false })
      try { await undoBillPaid(outsidePayment.id) }
      catch { notifyError('Could not undo that payment. Please try again.') }
    })
  }

  const handleArchive = () => {
    if (!expense.base_item_id) return
    if (!confirm(`Archive ${expense.name}?\n\nIt stays in past budgets and stops showing up going forward. You can restore it from Baseline anytime.`)) return
    const untouched = !expense.pay_now && !expense.paid && !expense.cleared && !expense.is_complete && !(expense.paid_amount > 0)
    const baseId = expense.base_item_id
    onClose()
    startTransition(async () => {
      if (untouched) onArchived?.()
      try { await archiveBaseItem(baseId, localToday().slice(0, 7)) }
      catch { notifyError('Could not archive that bill. Please try again.') }
    })
  }

  if (markingPaid) {
    return (
      <MarkPaidModal
        expenseId={expense.id}
        name={expense.name}
        amount={expense.amount_override ?? expense.default_amount}
        account={expense.account}
        accounts={accounts}
        billMonth={billMonth}
        onClose={onClose}
        onMarked={(month) => {
          // Paid for another month: that month's line is the one that changes, not this one
          if (month === null || month === billMonth) onSaved?.({ paid_outside: true, is_complete: true, cleared: true, paid: true, pay_now: false, session_id: null })
        }}
      />
    )
  }

  return (
    <div className="fixed inset-0 bg-black/30 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-bg-white rounded-lg shadow-lg p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-[36px] leading-tight font-bold text-text-heading">Edit Expense</h2>
          <button onClick={onClose} className="text-text-muted hover:text-text-heading text-xl transition-colors">✕</button>
        </div>
        <p className="text-caption text-text-muted mb-5">
          {quick
            ? 'Saves to this budget, and to future budgets while the box below stays checked.'
            : 'Changes apply to this budget only — your baseline template stays untouched.'}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-caption font-semibold text-text-heading mb-1">Name *</label>
            <input type="text" name="name" required defaultValue={expense.name} className={inputClass} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-caption font-semibold text-text-heading mb-1">Amount</label>
              <MathInput
                defaultValue={expense.default_amount || ''}
                onChange={(n) => { setAmount(n); setAmountRaw(String(n)) }}
                onRawChange={setAmountRaw}
                placeholder="0.00"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-caption font-semibold text-text-heading mb-1">Due Day (1-31)</label>
              <input type="number" name="due_day" min="1" max="31" defaultValue={expense.due_day || ''} className={inputClass} />
            </div>
          </div>

          <div>
            <label className="block text-caption font-semibold text-text-heading mb-1">Link (where to pay)</label>
            <input type="url" name="pay_url" placeholder="https://..." defaultValue={expense.pay_url || ''} className={inputClass} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-caption font-semibold text-text-heading mb-1">Account</label>
              <select name="account" defaultValue={expense.account || ''} className={inputClass}>
                <option value="">—</option>
                {accounts.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-caption font-semibold text-text-heading mb-1">Priority</label>
              <select name="priority_category" defaultValue={expense.priority_category || ''} className={inputClass}>
                <option value="">—</option>
                {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-caption font-semibold text-text-heading mb-1">Notes</label>
            <textarea name="notes" rows={2} defaultValue={expense.notes || ''} className={inputClass + ' resize-y'} />
          </div>

          {/* Move funds — reallocate funded dollars to/from another line (zero-sum, both directions) */}
          {!quick && <div ref={moveSectionRef} className={`bg-surface-beige rounded-sm p-3 space-y-2.5 transition-shadow ${focusMove ? 'ring-2 ring-primary-teal' : ''}`}>
            <div className="flex items-baseline justify-between">
              <span className="text-caption font-semibold text-text-heading">Move funds</span>
              <span className="text-caption text-text-muted">
                {thisActive ? `${formatCurrency(availOf(expense))} available here` : 'not marked Pay'}
              </span>
            </div>
            <div className="flex gap-2">
              <div className="inline-flex rounded-full border border-border overflow-hidden text-[11px] font-bold shrink-0">
                <button type="button" onClick={() => { setMoveDir('to'); setMoveError(null) }} className={`px-3 py-2.5 transition-colors ${moveDir === 'to' ? 'bg-text-heading text-white' : 'bg-bg-white text-text-muted hover:text-text-heading'}`}>To</button>
                <button type="button" onClick={() => { setMoveDir('from'); setMoveError(null) }} className={`px-3 py-2.5 transition-colors ${moveDir === 'from' ? 'bg-text-heading text-white' : 'bg-bg-white text-text-muted hover:text-text-heading'}`}>From</button>
              </div>
              <select
                value={moveOther}
                onChange={(e) => { setMoveOther(e.target.value); setMoveError(null) }}
                className={inputClass + ' flex-1'}
              >
                <option value="">{moveDir === 'to' ? 'Move to…' : 'Move from…'}</option>
                {moveCandidates.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
              <div className="relative w-28 shrink-0">
                <input
                  type="number"
                  step="0.01"
                  value={moveAmount}
                  onChange={(e) => { setMoveAmount(e.target.value); setMoveError(null) }}
                  placeholder="0.00"
                  className={inputClass + ' pr-12'}
                />
                <button
                  type="button"
                  onClick={() => { setMoveAmount(String(moveCap)); setMoveError(null) }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-primary hover:underline"
                >
                  All
                </button>
              </div>
              <button
                type="button"
                onClick={handleMove}
                disabled={moving || !thisActive || moveCap <= 0}
                className="bg-primary-teal text-text-inverse rounded-full px-4 py-2.5 text-caption font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0"
              >
                Move
              </button>
            </div>
            {!thisActive && (
              <p className="text-[11px] text-text-muted">Mark this line Pay to move committed funds in or out.</p>
            )}
            {moveDir === 'from' && otherExp && (
              <p className="text-[11px] text-text-muted">{otherExp.name} has {formatCurrency(availOf(otherExp))} available</p>
            )}
            {moveError && <p className="text-[11px] text-red-500">{moveError}</p>}
            {history.length > 0 && (
              <ul className="space-y-1 pt-0.5">
                {history.map((t) => {
                  const outgoing = t.from_expense_id === expense.id
                  const other = outgoing ? nameById.get(t.to_expense_id) : nameById.get(t.from_expense_id)
                  return (
                    <li key={t.id} className="flex items-center justify-between text-[11px] text-text-muted">
                      <span>
                        {outgoing ? '→ ' : '← '}{formatCurrency(Number(t.amount))} {outgoing ? 'to' : 'from'} {other ?? 'another line'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleUndo(t)}
                        disabled={moving}
                        className="font-semibold text-primary hover:underline disabled:opacity-50"
                      >
                        Undo
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>}

          {/* Paid outside a budget: record it, or see and undo it */}
          {outsidePayment ? (
            <div className="bg-surface-mint rounded-sm p-3 flex items-center justify-between gap-3">
              <span className="text-caption text-text-heading min-w-0">
                <span className="font-semibold">Paid outside budget</span>
                <span className="block text-text-muted">
                  {formatCurrency(outsidePayment.amount)} on {new Date(`${outsidePayment.paid_on}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  {outsidePayment.account ? ` from ${outsidePayment.account}` : ''}
                  {outsidePayment.note ? `. ${outsidePayment.note}` : ''}
                </span>
              </span>
              <button type="button" onClick={handleUndoPaid} className="text-caption font-semibold text-primary hover:underline shrink-0">Undo</button>
            </div>
          ) : !expense.is_split && !expense.paid && !expense.cleared && !expense.is_complete && !expense.id.startsWith('tmp-') && (
            <div className="bg-surface-beige rounded-sm p-3 flex items-center justify-between gap-3">
              <span className="text-caption text-text-muted">Already paid without budgeting it?</span>
              <button type="button" onClick={() => setMarkingPaid(true)} className="bg-bg-white shadow-card rounded-full px-4 py-2 text-caption font-semibold text-text-heading shrink-0">Mark paid</button>
            </div>
          )}

          <CostTypePicker value={costType} onChange={setCostType} />

          {/* Track spending — turns this line into a draw-down category (log spends, attach receipts) */}
          <label className="flex items-start gap-2.5 bg-surface-beige rounded-sm p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={trackSpending}
              onChange={(e) => setTrackSpending(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-primary-teal shrink-0"
            />
            <span className="text-caption text-text-heading">
              <span className="font-semibold">Track spending</span>
              <span className="text-text-muted"> — draw this down as you spend (log spends + receipts). Leave off for fixed bills you just pay in full.</span>
            </span>
          </label>

          {expense.base_item_id && !isSplitPart && (
            <label className="flex items-start gap-2.5 bg-surface-beige rounded-sm p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={alsoMaster}
                onChange={(e) => setAlsoMaster(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-primary-teal shrink-0"
              />
              <span className="text-caption text-text-heading">
                <span className="font-semibold">Also save to master</span>
                <span className="text-text-muted"> — apply these changes to the recurring template so future budgets inherit them.</span>
              </span>
            </label>
          )}

          {expense.base_item_id && (
            <div className="bg-surface-beige rounded-sm p-3 flex items-center justify-between gap-3">
              <span className="text-caption text-text-muted">No longer paying this?</span>
              <button type="button" onClick={handleArchive} className="bg-bg-white shadow-card rounded-full px-4 py-2 text-caption font-semibold text-text-heading shrink-0">Archive</button>
            </div>
          )}

          {/* Save stays in view at the bottom, however long the form */}
          <div className="flex items-center justify-between gap-3 sticky bottom-0 z-10 -mx-6 -mb-6 px-6 py-4 bg-bg-white border-t border-text-muted/15 rounded-b-lg">
            {quick ? (
              <Link
                href={`/periods/${expense.period_id}`}
                className="text-caption text-text-muted hover:text-primary font-semibold transition-colors"
              >
                Open budget →
              </Link>
            ) : expense.base_item_id ? (
              <Link
                href={`/base-budget?edit=${expense.base_item_id}`}
                className="text-caption text-text-muted hover:text-primary font-semibold transition-colors"
              >
                Edit recurring item →
              </Link>
            ) : <span />}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={onClose}
                className="bg-bg-white text-text-heading border border-border rounded-full px-5 py-2.5 text-caption font-semibold hover:border-primary transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="bg-primary-teal text-text-inverse rounded-full px-5 py-2.5 text-caption font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity"
              >
                Save
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
