'use client'

import type { CostType } from '@/lib/types'

const OPTIONS: { value: CostType | null; label: string; hint: string }[] = [
  { value: null, label: 'Household', hint: 'Not a business cost' },
  { value: 'cogs', label: 'COGS', hint: "A client project's direct cost. Comes out before taxes" },
  { value: 'overhead', label: 'Overhead', hint: 'Ongoing cost to run the business. Comes out before taxes in Lean mode' },
]

/** Household / COGS / Overhead. Renders a hidden `cost_type` input when `name` is given (form posts). */
export default function CostTypePicker({
  value,
  onChange,
  name,
}: {
  value: CostType | null
  onChange: (v: CostType | null) => void
  name?: string
}) {
  const current = OPTIONS.find((o) => o.value === value) ?? OPTIONS[0]
  return (
    <div>
      <span className="block text-caption font-semibold text-text-heading mb-1.5">Business cost</span>
      {name && <input type="hidden" name={name} value={value ?? ''} />}
      <div role="radiogroup" aria-label="Business cost" className="flex gap-1 bg-surface-beige/60 rounded-full p-1">
        {OPTIONS.map((o) => (
          <button
            key={o.label}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={`flex-1 rounded-full px-3 py-2 text-[12px] font-semibold transition-colors ${
              value === o.value ? 'bg-bg-white shadow-card text-text-heading' : 'text-text-muted hover:text-text-heading'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
      <span className="block text-[12px] text-text-muted mt-1.5">{current.hint}</span>
    </div>
  )
}

/** Small row pill for a COGS / Overhead line */
export function CostTypePill({ costType }: { costType?: CostType | null }) {
  if (!costType) return null
  return (
    <span
      title={costType === 'cogs' ? "COGS: comes out before taxes" : 'Overhead: comes out before taxes in Lean mode'}
      className={`inline-block whitespace-nowrap text-[10px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 ${
        costType === 'cogs' ? 'bg-pill-peach/50 text-text-heading' : 'bg-pill-lavender/70 text-text-heading'
      }`}
    >
      {costType === 'cogs' ? 'COGS' : 'Overhead'}
    </span>
  )
}
