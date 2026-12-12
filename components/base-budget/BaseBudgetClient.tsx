'use client'

import { CostTypePill } from '@/components/ui/CostTypePicker'
import { useOptimistic, useState, useTransition, useEffect } from 'react'
import { ChevronDown } from 'lucide-react'
import { localToday } from '@/lib/sessions'
import { useSearchParams, useRouter } from 'next/navigation'
import { archiveBaseItem, restoreBaseItem, deleteBaseBudgetItem, resetBaseBudgetToDefaults, setBaseItemTrackSpending, setBaseItemAccount, reorderBaseItems } from '@/app/actions/base-budget'
import { startDragReorder } from '@/lib/dragReorder'
import DotCorner from '@/components/ui/DotCorner'
import AccountPicker from '@/components/ui/AccountPicker'
import { notifyError, notifyUndo } from '@/lib/toast'
import { formatCurrency, getPriorityColor, linkHref } from '@/lib/utils'
import type { BaseBudgetItem, Frequency, Account, PriorityCategoryRecord } from '@/lib/types'
import ExpenseFormModal from './ExpenseFormModal'

const FREQUENCY_ORDER: Frequency[] = ['Monthly', 'Weekly', 'Annually', 'One-Time']

/** Short priority code (e.g. "P1") from a category name like "P1: UpNext". */
function priorityCode(name: string): string {
  const m = name.match(/p\s*\d+/i)
  return (m ? m[0] : name.split(':')[0]).replace(/\s+/g, '').toUpperCase().slice(0, 3)
}

type SortKey = 'name' | 'default_amount' | 'due_day' | 'account' | 'priority_category' | 'track_spending' | 'auto_pay'

interface Props {
  items: BaseBudgetItem[]
  archivedItems: BaseBudgetItem[]
  accounts: Account[]
  categories: PriorityCategoryRecord[]
}

export default function BaseBudgetClient({ items, archivedItems, accounts, categories }: Props) {
  const [showArchived, setShowArchived] = useState(false)
  const [isPending, startTransition] = useTransition()
  const [modalOpen, setModalOpen] = useState(false)
  const [editItem, setEditItem] = useState<BaseBudgetItem | null>(null)
  const [sortKey, setSortKey] = useState<SortKey | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const searchParams = useSearchParams()
  const router = useRouter()

  // Optimistic mirror — deletes drop instantly, track-spending flips instantly.
  const [optItems, applyItemsOpt] = useOptimistic(
    items,
    (state: BaseBudgetItem[], u: { kind: 'delete'; id: string } | { kind: 'track'; id: string; value: boolean } | { kind: 'account'; id: string; value: string | null } | { kind: 'order'; ids: string[]; base: number }) => {
      if (u.kind === 'delete') return state.filter((i) => i.id !== u.id)
      if (u.kind === 'account') return state.map((i) => (i.id === u.id ? { ...i, account: u.value } : i))
      if (u.kind === 'order') return state.map((i) => (u.ids.includes(i.id) ? { ...i, sort_order: u.base + u.ids.indexOf(i.id) } : i))
      return state.map((i) => (i.id === u.id ? { ...i, track_spending: u.value } : i))
    }
  )

  // Deep-link: ?edit=<itemId> auto-opens the edit modal
  useEffect(() => {
    const editId = searchParams.get('edit')
    if (editId) {
      const item = items.find((i) => i.id === editId)
      if (item) {
        setEditItem(item)
        setModalOpen(true)
      }
      // Clear the query param so refreshing doesn't re-open
      router.replace('/base-budget', { scroll: false })
    }
  }, [searchParams, items, router])

  // Build a lookup map: category name → color_key
  const categoryColorMap = new Map(categories.map(c => [c.name, c.color_key]))

  // Distinct tags already in use — offered as toggle chips in the form
  const tagOptions = [...new Set(optItems.flatMap((i) => i.tags ?? []))].sort()

  const grouped = FREQUENCY_ORDER.map((freq) => ({
    frequency: freq,
    items: optItems.filter((i) => i.frequency === freq),
    total: optItems.filter((i) => i.frequency === freq).reduce((s, i) => s + i.default_amount, 0),
  })).filter((g) => g.items.length > 0)

  // Drag to reorder: the order while dragging, and the row being dragged
  const [dragPreview, setDragPreview] = useState<string[] | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  // Your order, shown live while dragging; it's the tie-break for every column sort
  const byOrder = (a: BaseBudgetItem, b: BaseBudgetItem) => {
    if (dragPreview) {
      const ia = dragPreview.indexOf(a.id)
      const ib = dragPreview.indexOf(b.id)
      if (ia !== -1 && ib !== -1) return ia - ib
    }
    return (a.sort_order ?? 0) - (b.sort_order ?? 0)
  }
  // Drag works in your order, or within one priority when sorted by Priority (low to high)
  const canReorder = sortKey === null || (sortKey === 'priority_category' && sortDir === 'asc')
  const startRowDrag = (e: React.PointerEvent, item: BaseBudgetItem, list: BaseBudgetItem[], box: HTMLElement | null) => {
    e.stopPropagation()
    if (!box || draggingId) return
    const group = list
      .filter((x) => sortKey !== 'priority_category' || x.priority_category === item.priority_category)
      .map((x) => x.id)
    if (group.length < 2) return
    setDraggingId(item.id)
    startDragReorder(
      e,
      item.id,
      group,
      box,
      (order) => setDragPreview(order),
      (order) => {
        const base = Math.min(...order.map((id) => optItems.find((x) => x.id === id)?.sort_order ?? 0))
        startTransition(async () => {
          applyItemsOpt({ kind: 'order', ids: order, base })
          setDragPreview(null)
          try { await reorderBaseItems(order) }
          catch { notifyError('Could not save that order. Please try again.') }
        })
      },
      () => setDraggingId(null)
    )
  }

  const sortItems = (list: BaseBudgetItem[]) => {
    if (!sortKey) return [...list].sort(byOrder)
    return [...list].sort((a, b) => {
      let vA: string | number, vB: string | number
      switch (sortKey) {
        case 'name': vA = a.name.toLowerCase(); vB = b.name.toLowerCase(); break
        case 'default_amount': vA = a.default_amount; vB = b.default_amount; break
        case 'due_day': vA = a.due_day || 99; vB = b.due_day || 99; break
        case 'account': vA = a.account || ''; vB = b.account || ''; break
        case 'priority_category': vA = a.priority_category || 'Z'; vB = b.priority_category || 'Z'; break
        case 'track_spending': vA = Number(a.track_spending); vB = Number(b.track_spending); break
        case 'auto_pay': vA = Number(a.auto_pay); vB = Number(b.auto_pay); break
        default: return 0
      }
      const cmp = vA < vB ? -1 : vA > vB ? 1 : 0
      return (sortDir === 'desc' ? -cmp : cmp) || byOrder(a, b)
    })
  }

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortKey(key); setSortDir('asc') }
  }

  const handleDelete = (id: string, name: string) => {
    if (!confirm(`Delete "${name}"?`)) return
    startTransition(async () => {
      applyItemsOpt({ kind: 'delete', id })
      try { await deleteBaseBudgetItem(id) }
      catch { notifyError() }
    })
  }

  const [optArchived, applyRestoreOpt] = useOptimistic(
    archivedItems,
    (state: BaseBudgetItem[], id: string) => state.filter((i) => i.id !== id)
  )
  const handleRestore = (id: string) =>
    startTransition(async () => {
      applyRestoreOpt(id)
      try { await restoreBaseItem(id, localToday().slice(0, 7)) }
      catch { notifyError('Could not restore that bill. Please try again.') }
    })

  // One tap, no confirm: archiving is reversible (Undo, or Restore in Archived below).
  // Bills you switch on and off, like a streaming service, come and go without retyping.
  const handleArchive = (item: BaseBudgetItem) =>
    startTransition(async () => {
      applyItemsOpt({ kind: 'delete', id: item.id })
      try {
        await archiveBaseItem(item.id, localToday().slice(0, 7))
        notifyUndo(`Archived ${item.name}`, () =>
          startTransition(async () => {
            try { await restoreBaseItem(item.id, localToday().slice(0, 7)) }
            catch { notifyError('Could not restore that bill. Please try again.') }
          })
        )
      } catch { notifyError('Could not archive that bill. Please try again.') }
    })

  const handleReset = () => {
    if (!confirm('Reset all base budget items to defaults? This will delete your current items.')) return
    startTransition(async () => {
      try { await resetBaseBudgetToDefaults() }
      catch { notifyError() }
    })
  }

  const handleAccountChange = (id: string, value: string | null) =>
    startTransition(async () => {
      applyItemsOpt({ kind: 'account', id, value })
      try { await setBaseItemAccount(id, value) }
      catch { notifyError('Could not change that account. Please try again.') }
    })

  const handleTrackChange = (id: string, value: boolean) =>
    startTransition(async () => {
      applyItemsOpt({ kind: 'track', id, value })
      try { await setBaseItemTrackSpending(id, value) }
      catch { notifyError() }
    })

  const thClass = (key: SortKey) =>
    `text-left text-caption font-bold uppercase text-text-muted px-4 py-3 cursor-pointer select-none hover:text-primary transition-colors ${
      sortKey === key ? 'text-primary' : ''
    }`

  return (
    <>
      <div className="flex gap-3 mb-6">
        <button onClick={() => { setEditItem(null); setModalOpen(true) }}
          className="bg-primary-teal text-text-inverse rounded-full px-5 py-2.5 text-label font-bold hover:opacity-90 transition-opacity">
          + Add Expense
        </button>
        <button onClick={handleReset} disabled={isPending}
          className="bg-bg-white text-text-heading border border-border rounded-full px-5 py-2.5 text-label font-bold hover:border-primary disabled:opacity-50 transition-colors">
          Reset to Defaults
        </button>
      </div>

      {grouped.map((group) => (
        <div key={group.frequency} className="mb-8">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-h3 font-bold text-text-heading">{group.frequency}</h2>
            <span className="text-caption font-bold text-text-muted">{formatCurrency(group.total)}</span>
          </div>
          <div className="rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-bg-white border-b border-[#e9e9e9]">
                  <tr>
                    <th className={thClass('name')} onClick={() => toggleSort('name')}>Name {sortKey === 'name' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th className={thClass('default_amount')} onClick={() => toggleSort('default_amount')}>Amount {sortKey === 'default_amount' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th className={thClass('due_day')} onClick={() => toggleSort('due_day')}>Due {sortKey === 'due_day' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th className={thClass('account')} onClick={() => toggleSort('account')}>Account {sortKey === 'account' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th className={thClass('priority_category')} onClick={() => toggleSort('priority_category')}>Priority {sortKey === 'priority_category' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th className={`${thClass('track_spending')} text-center`} onClick={() => toggleSort('track_spending')} title="Track spending — draw this line down as you spend (groceries, gas, etc.). Click to sort.">Track {sortKey === 'track_spending' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th className={thClass('auto_pay')} onClick={() => toggleSort('auto_pay')} title="Auto-pay — this bill pays itself. Click to sort.">AutoPay {sortKey === 'auto_pay' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th className="text-left text-caption font-bold uppercase text-text-muted px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortItems(group.items).map((item, _i, visible) => (
                    <tr
                      key={item.id}
                      data-drag-id={item.id}
                      onClick={() => { setEditItem(item); setModalOpen(true) }}
                      title="Click to edit"
                      className={`odd:bg-bg-white even:bg-[#ebf0f0] hover:bg-[#f2e9e9] transition-colors cursor-pointer ${draggingId === item.id ? 'outline outline-2 -outline-offset-2 outline-primary-teal/60' : ''}`}
                    >
                      <td className="relative px-4 py-3">
                        {canReorder && (
                          <button
                            type="button"
                            aria-label={`Drag to reorder ${item.name}`}
                            title="Drag to reorder"
                            onClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => startRowDrag(e, item, visible, e.currentTarget.closest('tbody'))}
                            className="touch-none absolute left-0 bottom-0 w-6 h-6 flex items-end justify-start p-1 text-text-muted/40 hover:text-urgent cursor-grab active:cursor-grabbing"
                          >
                            <DotCorner />
                          </button>
                        )}
                        <span className="text-caption font-medium text-text-heading underline decoration-dotted decoration-text-muted underline-offset-4">
                          {item.name}
                        </span>
                        <CostTypePill costType={item.cost_type} />
                        {linkHref(item.pay_url) && (
                          <a
                            href={linkHref(item.pay_url)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[10px] text-primary ml-1.5 font-bold hover:underline whitespace-nowrap"
                          >
                            PAY →
                          </a>
                        )}
                      </td>
                      <td className="px-4 py-3 text-caption font-bold text-text-heading">{formatCurrency(item.default_amount)}</td>
                      <td className="px-4 py-3 text-caption text-text-muted">{item.due_day || '—'}</td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <AccountPicker
                          value={item.account}
                          accounts={accounts.map((a) => a.name)}
                          onChange={(v) => handleAccountChange(item.id, v)}
                        />
                      </td>
                      <td className="px-4 py-3">
                        {item.priority_category ? (
                          <span title={item.priority_category} className={`inline-block px-2.5 py-1 rounded-full text-caption font-bold uppercase ${getPriorityColor(categoryColorMap.get(item.priority_category))}`}>
                            {priorityCode(item.priority_category)}
                          </span>
                        ) : (
                          <span className="text-text-muted">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={item.track_spending}
                          disabled={isPending}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => handleTrackChange(item.id, e.target.checked)}
                          title={item.track_spending ? 'Tracking spending — tap to turn off' : 'Track spending on this line'}
                          className="w-4 h-4 accent-primary-teal cursor-pointer disabled:opacity-50"
                        />
                      </td>
                      <td className="px-4 py-3 text-caption text-text-muted">{item.auto_pay ? '✓' : ''}</td>
                      <td className="px-4 py-3">
                        <div className="flex gap-2">
                          <button onClick={(e) => { e.stopPropagation(); setEditItem(item); setModalOpen(true) }}
                            className="text-caption text-primary font-semibold hover:underline">Edit</button>
                          <button onClick={(e) => { e.stopPropagation(); handleArchive(item) }}
                            title="Archive: off for now, back with one tap from Archived below"
                            className="text-caption text-text-muted hover:text-text-heading font-semibold transition-colors">Archive</button>
                          <button onClick={(e) => { e.stopPropagation(); handleDelete(item.id, item.name) }}
                            className="text-caption text-text-muted hover:text-warning font-semibold transition-colors">Delete</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ))}

      {optArchived.length > 0 && (
        <section className="mt-8">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            className="flex items-center gap-1.5 text-caption font-bold text-text-muted hover:text-text-heading transition-colors"
          >
            <ChevronDown size={16} aria-hidden="true" className={`transition-transform ${showArchived ? '' : '-rotate-90'}`} />
            Archived ({optArchived.length})
          </button>
          {showArchived && (
            <ul className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {optArchived.map((item) => (
                <li key={item.id} className="bg-bg-white rounded-lg shadow-card p-4 flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-caption font-medium text-text-heading truncate">{item.name}</span>
                    <span className="text-[11px] text-text-muted">
                      {formatCurrency(item.default_amount)} {item.frequency.toLowerCase()}
                      {item.archived_at ? `, archived ${new Date(item.archived_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}
                    </span>
                  </span>
                  <button type="button" onClick={() => handleRestore(item.id)} className="bg-surface-beige rounded-full px-4 py-2 text-caption font-semibold text-text-heading shrink-0">Restore</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {modalOpen && (
        <ExpenseFormModal
          onArchived={() => { if (editItem) applyItemsOpt({ kind: 'delete', id: editItem.id }) }}
          editItem={editItem}
          onClose={() => { setModalOpen(false); setEditItem(null) }}
          accounts={accounts}
          categories={categories}
          tagOptions={tagOptions}
        />
      )}
    </>
  )
}
