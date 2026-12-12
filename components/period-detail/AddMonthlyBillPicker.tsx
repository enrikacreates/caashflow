'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, ChevronDown, Plus, Search, Trash2 } from 'lucide-react'
import { addBaselineToEvent, getBaselineForEvent, removeBillFromEvent, setEventLineCover, type BaselinePick } from '@/app/actions/period-expenses'
import { notifyError, notifyUndo } from '@/lib/toast'
import { formatCurrency } from '@/lib/utils'

const MONTHS_SHOWN = 4

/** Short label for what an event line pays: "For Nov 2026" or "Event only". */
function coverLabel(item: BaselinePick) {
  if (item.covers_expense_id) {
    const m = item.months.find((x) => x.expense_id === item.covers_expense_id)
    return m ? `For ${m.period_name}` : 'For a monthly bill'
  }
  return 'Event only'
}

/**
 * Pick a Baseline bill to pay from an event budget, and which month's bill it is.
 * Checking it Paid in the event closes that month's bill ("Paid from <event>").
 */
export default function AddMonthlyBillPicker({
  periodId,
  focusBaseItemId,
  onClose,
}: {
  periodId: string
  focusBaseItemId?: string | null
  onClose: () => void
}) {
  const router = useRouter()
  const [items, setItems] = useState<BaselinePick[] | null>(null)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(focusBaseItemId ?? null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [, startTransition] = useTransition()

  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    getBaselineForEvent(periodId).then(setItems).catch(() => { notifyError(); closeRef.current() })
  }, [periodId])

  const choose = (item: BaselinePick, coversExpenseId: string | null) => {
    if (busyId) return
    setBusyId(item.id)
    startTransition(async () => {
      try {
        if (item.line_id) await setEventLineCover(item.line_id, coversExpenseId)
        else await addBaselineToEvent(periodId, item.id, coversExpenseId)
        setItems(await getBaselineForEvent(periodId))
        setOpenId(null)
        router.refresh()
      } catch {
        notifyError()
      } finally {
        setBusyId(null)
      }
    })
  }

  // A paid bill takes a second tap to remove, since its month's bill reopens
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const remove = (item: BaselinePick) => {
    if (busyId || !item.line_id) return
    if (item.line_paid && confirmId !== item.id) { setConfirmId(item.id); return }
    setConfirmId(null)
    setBusyId(item.id)
    const lineId = item.line_id
    const cover = item.covers_expense_id
    startTransition(async () => {
      try {
        await removeBillFromEvent(periodId, lineId)
        setItems(await getBaselineForEvent(periodId))
        setOpenId(null)
        router.refresh()
        // Unpaid bills come straight back with the same month; a paid one would lose its payment
        if (!item.line_paid) {
          notifyUndo(`Removed ${item.name}.`, async () => {
            try {
              await addBaselineToEvent(periodId, item.id, cover)
              router.refresh()
            } catch { notifyError() }
          })
        }
      } catch {
        notifyError()
      } finally {
        setBusyId(null)
      }
    })
  }

  const q = query.trim().toLowerCase()
  const shown = (items ?? []).filter((i) => !q || i.name.toLowerCase().includes(q))
  // The bill tapped from a row goes first
  if (focusBaseItemId) shown.sort((a, b) => Number(b.id === focusBaseItemId) - Number(a.id === focusBaseItemId))

  const chip = (selected: boolean, disabled: boolean, onClick: () => void, label: string, note?: string) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full px-3.5 py-2 text-[12px] font-semibold text-left transition-colors ${
        selected
          ? 'bg-primary-teal/15 text-primary-teal'
          : disabled
            ? 'bg-surface-beige/50 text-text-muted/60 cursor-default'
            : 'bg-bg-white shadow-card text-text-heading hover:bg-surface-beige/60'
      }`}
    >
      {label}
      {note && <span className="font-medium text-text-muted"> · {note}</span>}
    </button>
  )

  return (
    <div className="fixed inset-0 bg-black/30 z-50 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Add a monthly bill"
        className="bg-bg-white rounded-t-2xl sm:rounded-lg shadow-lg w-full sm:max-w-lg h-[85vh] sm:h-auto sm:max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6 pb-3">
          <div className="flex items-center justify-between mb-1">
            <h2 className="text-h3 font-bold text-text-heading">Add a monthly bill</h2>
            <button onClick={onClose} aria-label="Close" className="text-text-muted hover:text-text-heading text-xl transition-colors">✕</button>
          </div>
          <p className="text-caption text-text-muted mb-4">
            Pick the bill, then the month it&apos;s for. When you check it Paid here, it&apos;s marked paid in that month&apos;s budget.
          </p>
          <label className="flex items-center gap-2 bg-surface-beige/60 rounded-full px-4 py-2.5">
            <Search size={16} className="text-text-muted shrink-0" aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search bills"
              className="bg-transparent w-full text-sm focus:outline-none"
            />
          </label>
        </div>

        <div className="overflow-y-auto px-6 pb-6 space-y-2">
          {items === null ? (
            <p className="text-caption text-text-muted py-6 text-center">Loading your bills…</p>
          ) : shown.length === 0 ? (
            <p className="text-caption text-text-muted py-6 text-center">No bills match</p>
          ) : (
            shown.map((item) => {
              const isOpen = openId === item.id
              // An inherited bill you haven't touched isn't "added" yet
              const added = !!item.line_id && (!!item.covers_expense_id || item.cover_skip)
              const months = item.months.slice(0, MONTHS_SHOWN)
              return (
                <div key={item.id} className={`rounded-lg ${added ? 'bg-primary-teal/10' : 'bg-bg-white shadow-card'}`}>
                  <button
                    type="button"
                    onClick={() => setOpenId(isOpen ? null : item.id)}
                    aria-expanded={isOpen}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block font-semibold text-text-heading truncate">{item.name}</span>
                      <span className="block text-[12px] text-text-muted">
                        {formatCurrency(item.default_amount)}
                        {item.frequency ? ` · ${item.frequency}` : ''}
                      </span>
                    </span>
                    <span className={`shrink-0 inline-flex items-center gap-1 text-caption font-semibold ${added ? 'text-primary-teal' : 'text-primary'}`}>
                      {busyId === item.id ? 'Saving…' : added ? (<><Check size={15} /> {coverLabel(item)}</>) : (<><Plus size={15} /> Add</>)}
                      <ChevronDown size={14} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                    </span>
                  </button>

                  {isOpen && (
                    <div className="px-4 pb-4">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-text-muted mb-2">Which month&apos;s bill?</p>
                      <div className="flex flex-wrap gap-2">
                        {months.map((m) => {
                          const selected = added && item.covers_expense_id === m.expense_id
                          return (
                            <span key={m.expense_id}>
                              {chip(selected, (!m.open && !selected) || busyId !== null, () => choose(item, m.expense_id), m.period_name, !m.open && !selected ? 'paid' : undefined)}
                            </span>
                          )
                        })}
                        {chip(added && !item.covers_expense_id, busyId !== null, () => choose(item, null), 'Event only')}
                      </div>
                      {months.length === 0 && (
                        <p className="text-[12px] text-text-muted mt-2">No open monthly budget has this bill.</p>
                      )}
                      {added && (
                        <button
                          type="button"
                          onClick={() => remove(item)}
                          disabled={busyId !== null}
                          className="mt-3 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold text-warning hover:bg-warning/10 transition-colors disabled:opacity-50"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          {confirmId === item.id
                            ? `Tap again to remove. ${item.covers_expense_id ? `${coverLabel(item).replace('For ', '')}'s bill reopens.` : 'Its payment is removed.'}`
                            : 'Remove from this event'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
