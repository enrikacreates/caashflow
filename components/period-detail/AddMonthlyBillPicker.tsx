'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Plus, Search } from 'lucide-react'
import { addBaselineToEvent, getBaselineForEvent, type BaselinePick } from '@/app/actions/period-expenses'
import { notifyError } from '@/lib/toast'
import { formatCurrency } from '@/lib/utils'

/**
 * Pick a Baseline bill to pay from an event budget. Checking it Paid in the event
 * closes the same bill in its monthly budget ("Paid from <event>").
 */
export default function AddMonthlyBillPicker({ periodId, onClose }: { periodId: string; onClose: () => void }) {
  const router = useRouter()
  const [items, setItems] = useState<BaselinePick[] | null>(null)
  const [query, setQuery] = useState('')
  const [addingId, setAddingId] = useState<string | null>(null)
  const [, startTransition] = useTransition()

  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    getBaselineForEvent(periodId).then(setItems).catch(() => { notifyError(); closeRef.current() })
  }, [periodId])

  const add = (item: BaselinePick) => {
    if (item.added || addingId) return
    setAddingId(item.id)
    startTransition(async () => {
      try {
        await addBaselineToEvent(periodId, item.id)
        setItems((list) => list?.map((i) => (i.id === item.id ? { ...i, added: true } : i)) ?? list)
        router.refresh()
      } catch {
        notifyError()
      } finally {
        setAddingId(null)
      }
    })
  }

  const q = query.trim().toLowerCase()
  const shown = (items ?? []).filter((i) => !q || i.name.toLowerCase().includes(q))

  return (
    <div className="fixed inset-0 bg-black/30 z-50 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Add a monthly bill"
        className="bg-bg-white rounded-t-2xl sm:rounded-lg shadow-lg w-full sm:max-w-lg max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6 pb-3">
          <div className="flex items-center justify-between mb-1">
            <h2 className="text-h3 font-bold text-text-heading">Add a monthly bill</h2>
            <button onClick={onClose} aria-label="Close" className="text-text-muted hover:text-text-heading text-xl transition-colors">✕</button>
          </div>
          <p className="text-caption text-text-muted mb-4">
            Pay it from this event. When you check it Paid here, it&apos;s marked paid in its monthly budget too.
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
            shown.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => add(item)}
                disabled={item.added || addingId !== null}
                className={`w-full flex items-center justify-between gap-3 rounded-lg px-4 py-3.5 text-left transition-colors ${
                  item.added ? 'bg-primary-teal/10' : 'bg-bg-white shadow-card hover:bg-surface-beige/50'
                } disabled:cursor-default`}
              >
                <span className="min-w-0">
                  <span className="block font-semibold text-text-heading truncate">{item.name}</span>
                  <span className="block text-[12px] text-text-muted">
                    {formatCurrency(item.default_amount)}
                    {item.frequency ? ` · ${item.frequency}` : ''}
                  </span>
                </span>
                <span className={`shrink-0 inline-flex items-center gap-1 text-caption font-semibold ${item.added ? 'text-primary-teal' : 'text-primary'}`}>
                  {item.added ? (<><Check size={15} /> Added</>) : addingId === item.id ? 'Adding…' : (<><Plus size={15} /> Add</>)}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
