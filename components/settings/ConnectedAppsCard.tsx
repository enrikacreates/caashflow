'use client'

import { useState, useTransition } from 'react'
import { createPairCode, revokeConnectedApp, type ConnectedAppRow } from '@/app/actions/connected-apps'
import { formatDate } from '@/lib/utils'

/**
 * Settings → Connected apps. Pair Go-Go Magic List once with a 10-minute code; after that it can
 * send list items into a budget's spending tracker as planned spends. Disconnect any time.
 */
export default function ConnectedAppsCard({ apps }: { apps: ConnectedAppRow[] }) {
  const [isPending, startTransition] = useTransition()
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const makeCode = () =>
    startTransition(async () => {
      setError('')
      try { setCode(await createPairCode('gogo')) }
      catch { setError('Could not make a code. Only owners and full-access members can connect apps.') }
    })

  const copy = () => {
    if (!code) return
    navigator.clipboard.writeText(code.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const disconnect = (a: ConnectedAppRow) => {
    if (!confirm(`Disconnect ${a.app_name}? It won't be able to send to your budgets until you connect it again. Items it already sent stay.`)) return
    startTransition(() => revokeConnectedApp(a.id))
  }

  const expiresTime = code ? new Date(code.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''

  return (
    <div className="bg-bg-white rounded-lg shadow-card p-6">
      <h2 className="text-h3 font-bold text-text-heading mb-1">Connected apps</h2>
      <p className="text-caption text-text-muted mb-4">
        Let Go-Go Magic List send list items into a budget as planned spending. They land on a spending-tracker line
        (like Groceries) unchecked; check each one off when you buy it and fix the amount if it changed.
      </p>

      {apps.length > 0 && (
        <ul className="space-y-2 mb-4">
          {apps.map((a) => (
            <li key={a.id} className="flex items-center gap-3 bg-surface-beige rounded-sm px-3 py-2">
              <span className="flex-1 text-caption">
                <span className="font-semibold text-text-heading">{a.app_name}</span>
                <span className="text-text-muted">
                  {' '}· connected {a.paired_at ? formatDate(a.paired_at) : ''}
                  {a.last_used_at ? ` · last sent ${formatDate(a.last_used_at)}` : ''}
                </span>
              </span>
              <button onClick={() => disconnect(a)} disabled={isPending} className="text-caption text-warning font-semibold hover:underline disabled:opacity-50">
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}

      {code ? (
        <div className="bg-surface-beige rounded-sm px-4 py-3">
          <p className="text-caption text-text-muted mb-1">In Go-Go Magic List, tap <span className="font-semibold">→ Budget</span> and enter this code:</p>
          <div className="flex items-center gap-3">
            <span className="text-h2 font-bold tracking-widest text-text-heading font-mono">{code.code}</span>
            <button onClick={copy} className="text-caption text-primary font-semibold hover:underline">{copied ? 'Copied!' : 'Copy'}</button>
          </div>
          <p className="text-[11px] text-text-muted mt-1">Works once, until {expiresTime}.</p>
        </div>
      ) : (
        <button
          onClick={makeCode}
          disabled={isPending}
          className="bg-primary-teal text-text-inverse rounded-full px-5 py-2.5 text-caption font-bold hover:opacity-90 disabled:opacity-50 transition-opacity"
        >
          {isPending ? 'Making a code…' : apps.length ? 'Connect another device' : 'Connect Go-Go Magic List'}
        </button>
      )}
      {error && <p className="text-caption text-warning mt-2">{error}</p>}
    </div>
  )
}
