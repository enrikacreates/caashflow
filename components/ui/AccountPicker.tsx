'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check } from 'lucide-react'

/**
 * Change a bill's account right from its table cell: tap the name, pick from a small list.
 * The list floats over the page (outside the table's own scroll box, so it never gets cut
 * off) and closes on a pick, a tap elsewhere, scrolling, or Escape.
 */
export default function AccountPicker({
  value,
  accounts,
  onChange,
  disabled,
}: {
  value: string | null
  accounts: string[]
  onChange: (account: string | null) => void
  disabled?: boolean
}) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!pos) return
    const close = (e: Event) => {
      if (e.type === 'scroll' && listRef.current?.contains(e.target as Node)) return
      if (e.type === 'pointerdown' && (listRef.current?.contains(e.target as Node) || buttonRef.current?.contains(e.target as Node))) return
      setPos(null)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPos(null) }
    window.addEventListener('pointerdown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [pos])

  const open = () => {
    const r = buttonRef.current?.getBoundingClientRect()
    if (!r) return
    const width = 220
    const height = Math.min(320, 48 + (accounts.length + 1) * 40)
    const below = r.bottom + 6 + height < window.innerHeight
    setPos({
      top: below ? r.bottom + 6 : Math.max(8, r.top - 6 - height),
      left: Math.min(Math.max(8, r.left - 8), window.innerWidth - width - 8),
    })
  }

  const pick = (account: string | null) => {
    setPos(null)
    if (account !== value) onChange(account)
  }

  const options = value && !accounts.includes(value) ? [value, ...accounts] : accounts

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={(e) => { e.stopPropagation(); if (pos) setPos(null); else open() }}
        aria-haspopup="listbox"
        aria-expanded={!!pos}
        aria-label={`Account: ${value || 'none'}. Tap to change`}
        className="text-left text-caption text-text-muted underline decoration-dotted decoration-text-muted/50 underline-offset-4 hover:text-text-heading hover:decoration-text-heading disabled:no-underline transition-colors"
      >
        {value || '—'}
      </button>
      {pos && createPortal(
        <div
          ref={listRef}
          role="listbox"
          aria-label="Choose an account"
          onClick={(e) => e.stopPropagation()}
          className="fixed z-[60] w-[220px] max-h-80 overflow-y-auto bg-bg-white rounded-lg shadow-lg p-1.5"
          style={{ top: pos.top, left: pos.left }}
        >
          {options.map((name) => (
            <button
              key={name}
              type="button"
              role="option"
              aria-selected={name === value}
              onClick={() => pick(name)}
              className={`w-full flex items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-caption transition-colors ${
                name === value ? 'bg-surface-mint text-text-heading font-semibold' : 'text-text-heading hover:bg-surface-beige/60'
              }`}
            >
              {name}
              {name === value && <Check size={14} className="text-primary-teal shrink-0" aria-hidden="true" />}
            </button>
          ))}
          <button
            type="button"
            role="option"
            aria-selected={!value}
            onClick={() => pick(null)}
            className="w-full mt-1 border-t border-text-muted/15 rounded-md px-3 py-2 text-left text-caption text-text-muted hover:bg-surface-beige/60 transition-colors"
          >
            No account
          </button>
        </div>,
        document.body
      )}
    </>
  )
}
