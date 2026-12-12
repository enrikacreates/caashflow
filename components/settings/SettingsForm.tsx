'use client'

import { useState, useTransition } from 'react'
import { updateSettings } from '@/app/actions/settings'
import type { Settings, Account, DeductionKey, BusinessMode, SweepTo } from '@/lib/types'
import { isGrossBasis } from '@/lib/calculations'

export default function SettingsForm({ settings, accounts }: { settings: Settings; accounts: Account[] }) {
  const [isPending, startTransition] = useTransition()
  const [saved, setSaved] = useState(false)
  // Which deductions come off the top (after fees, before the rest)
  const [top, setTop] = useState<Set<DeductionKey>>(
    new Set((['tithe', 'savings', 'tax', 'profit', 'fun_money'] as const).filter((k) => isGrossBasis(k, null, settings)))
  )
  const [mode, setMode] = useState<BusinessMode>(settings.business_mode ?? 'lean')
  const [sweepTo, setSweepTo] = useState<SweepTo>(settings.sweep_to ?? 'savings')
  const setBasis = (k: DeductionKey, isTop: boolean) =>
    setTop((prev) => {
      const next = new Set(prev)
      if (isTop) next.add(k)
      else next.delete(k)
      return next
    })

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    startTransition(async () => {
      await updateSettings(formData)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    })
  }

  const inputClass = 'w-full bg-bg-white border border-border rounded-sm px-4 py-2.5 text-caption focus:outline-none focus:border-primary transition-colors'

  return (
    <div className="space-y-6">

      {/* Deduction Percentages */}
      <div className="bg-bg-white rounded-lg shadow-card p-6">
        <h2 className="text-h3 font-bold text-text-heading mb-1">Deductions</h2>
        <p className="text-caption text-text-muted mb-4">
          Set each deduction&apos;s rate and the account it&apos;s set aside into. The account feeds the Account Transfers breakdown.
        </p>
        {/* Profit First order */}
        <div className="rounded-lg bg-surface-mint/60 px-4 py-3 mb-4 text-caption text-text-heading">
          <div className="font-bold mb-1">The order money comes out</div>
          <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-text-muted">
            <li><span className="font-bold text-text-heading">1. Fees</span> (adjustments checked Gross, like Stripe)</li>
            <li aria-hidden>→</li>
            <li><span className="font-bold text-text-heading">2. Top</span> (from what&apos;s left after fees)</li>
            <li aria-hidden>→</li>
            <li><span className="font-bold text-text-heading">3. Business costs</span> ({mode === 'lean' ? 'COGS and Overhead' : 'COGS'})</li>
            <li aria-hidden>→</li>
            <li><span className="font-bold text-text-heading">4. Net</span> (like taxes, from what&apos;s left)</li>
          </ol>
          <p className="text-text-muted mt-1">Pick Top or Net for each deduction below. Any budget can still flip one.</p>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Business style: what comes out before the Net deductions */}
          <div>
            <span className="block text-caption font-semibold text-text-heading mb-1.5">Business style</span>
            <input type="hidden" name="business_mode" value={mode} />
            <div role="radiogroup" aria-label="Business style" className="flex gap-1 bg-surface-beige/60 rounded-full p-1 max-w-md">
              {([
                { value: 'lean', label: 'Lean mode' },
                { value: 'profit_first', label: 'Profit First' },
              ] as const).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={mode === o.value}
                  onClick={() => setMode(o.value)}
                  className={`flex-1 rounded-full px-4 py-2 text-caption font-semibold transition-colors ${
                    mode === o.value ? 'bg-bg-white shadow-card text-text-heading' : 'text-text-muted hover:text-text-heading'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <p className="text-[12px] text-text-muted mt-1.5 max-w-md">
              {mode === 'lean'
                ? 'COGS and Overhead come out before taxes, so you set aside what you actually owe and the rest stays with the work.'
                : 'Only COGS comes out before taxes. Overhead is paid from what\'s left, so you over-save for taxes and profit.'}
              {' '}Changes open budgets; completed ones keep their math.
            </p>
          </div>
          {/* Broom default */}
          <div>
            <span className="block text-caption font-semibold text-text-heading mb-1.5">Broom sweeps what&apos;s left to</span>
            <input type="hidden" name="sweep_to" value={sweepTo} />
            <div role="radiogroup" aria-label="Broom sweeps what's left to" className="flex flex-wrap gap-1.5">
              {([
                { value: 'savings', label: 'Savings' },
                { value: 'fun_money', label: 'Giving' },
                { value: 'profit', label: 'Profit' },
                { value: 'tithe', label: 'Tithe' },
                { value: 'tax', label: 'Tax' },
                { value: 'ask', label: 'Ask each time' },
              ] as const).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={sweepTo === o.value}
                  onClick={() => setSweepTo(o.value)}
                  className={`rounded-full px-3.5 py-1.5 text-caption font-semibold transition-colors ${
                    sweepTo === o.value ? 'bg-primary-teal/15 text-primary-teal' : 'bg-bg-white shadow-card text-text-muted hover:text-text-heading'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <p className="text-[12px] text-text-muted mt-1.5 max-w-md">
              On a budget, the broom by &quot;left&quot; adds the leftover to this deduction in one tap. Its arrow picks a different one.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {([
              { key: 'tithe', pctName: 'tithe_percentage', acctName: 'tithe_account', label: 'Tithe', pct: settings.tithe_percentage, acct: settings.tithe_account },
              { key: 'savings', pctName: 'savings_percentage', acctName: 'savings_account', label: 'Savings', pct: settings.savings_percentage, acct: settings.savings_account },
              { key: 'tax', pctName: 'tax_percentage', acctName: 'tax_account', label: 'Tax', pct: settings.tax_percentage, acct: settings.tax_account },
              { key: 'profit', pctName: 'profit_percentage', acctName: 'profit_account', label: 'Profit', pct: settings.profit_percentage, acct: settings.profit_account },
              { key: 'fun_money', pctName: 'fun_money_percentage', acctName: 'fun_money_account', label: 'Giving', pct: settings.fun_money_percentage, acct: settings.fun_money_account },
            ] as const).map(({ key, pctName, acctName, label, pct, acct }) => (
              <div key={pctName}>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-caption font-semibold text-text-heading">{label} %</label>
                  <input type="hidden" name={`${key}_top`} value={top.has(key) ? '1' : '0'} />
                  <div className="flex rounded-full overflow-hidden bg-surface-beige">
                    {(['top', 'net'] as const).map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => setBasis(key, b === 'top')}
                        title={b === 'top' ? 'Top: comes out after fees, before the Net deductions' : 'Net: comes out of what is left after fees and Top'}
                        className={`px-2 py-0.5 text-[10px] font-bold transition-colors ${
                          top.has(key) === (b === 'top') ? 'bg-primary-teal text-white' : 'text-text-muted hover:text-text-heading'
                        }`}
                      >
                        {b === 'top' ? 'Top' : 'Net'}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="number"
                  name={pctName}
                  defaultValue={pct}
                  step="0.1"
                  min="0"
                  max="100"
                  className={inputClass}
                />
                <select
                  name={acctName}
                  defaultValue={acct ?? ''}
                  className={`${inputClass} mt-2 cursor-pointer`}
                >
                  <option value="">No account</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.name}>{a.name}</option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {/* Monthly Goals */}
          <div className="pt-4 border-t border-border">
            <h3 className="text-caption font-bold text-text-heading uppercase tracking-wide mb-3">Monthly Goals</h3>
            <p className="text-caption text-text-muted mb-4">
              Set intentional targets for your monthly income and recurring expenses. These drive the gauge indicators on your dashboard.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-caption font-semibold text-text-heading mb-1">
                  Income Goal <span className="text-text-muted font-normal">(monthly target)</span>
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-caption text-text-muted">$</span>
                  <input
                    type="number"
                    name="monthly_income_goal"
                    defaultValue={settings.monthly_income_goal ?? ''}
                    step="100"
                    min="0"
                    placeholder="e.g. 10000"
                    className={`${inputClass} pl-7`}
                  />
                </div>
              </div>
              <div>
                <label className="block text-caption font-semibold text-text-heading mb-1">
                  Expense Goal <span className="text-text-muted font-normal">(monthly target)</span>
                </label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-caption text-text-muted">$</span>
                  <input
                    type="number"
                    name="monthly_expense_goal"
                    defaultValue={settings.monthly_expense_goal ?? ''}
                    step="100"
                    min="0"
                    placeholder="e.g. 8000"
                    className={`${inputClass} pl-7`}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={isPending}
              className="bg-primary-teal text-text-inverse rounded-full px-6 py-2.5 text-caption font-semibold hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {isPending ? 'Saving…' : 'Save Settings'}
            </button>
            {saved && (
              <span className="text-caption font-bold text-green">Saved successfully</span>
            )}
          </div>
        </form>
      </div>

    </div>
  )
}
