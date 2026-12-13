import { calculateDeductions, businessCostsForSession, getDeductionBases, getBusinessBases } from './calculations'
import type {
  BudgetSession,
  DeductionKey,
  IncomeType,
  Invoice,
  PeriodAdjustment,
  PeriodExpense,
  PeriodManualIncome,
  Settings,
} from './types'

export interface LinkedInvoiceRow {
  id: string
  period_id: string
  invoice_id: string
  is_done: boolean
  session_id: string | null
  income_type: IncomeType
  skip_deductions: DeductionKey[]
  invoices: Invoice
}

/** Tab label: "Aug 15: S2", or "Aug 15: Payday" once renamed. */
export function sessionLabel(session: Pick<BudgetSession, 'seq' | 'name' | 'session_date'>): string {
  const [y, m, d] = session.session_date.split('-').map(Number)
  const date = new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${date}: ${session.name?.trim() || `S${session.seq}`}`
}

/** Today as YYYY-MM-DD in the viewer's timezone (session dates are calendar days). */
export function localToday(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** A session's income items: its manual income plus received linked invoices. */
export function sessionIncomeItems(
  sessionId: string,
  manualIncome: PeriodManualIncome[],
  linkedInvoices: LinkedInvoiceRow[]
) {
  const manual = manualIncome
    .filter((mi) => mi.session_id === sessionId)
    .map((mi) => ({ amount: mi.amount, skip_deductions: mi.skip_deductions }))
  const linked = linkedInvoices
    .filter((li) => li.session_id === sessionId && li.invoices.status === 'received')
    .map((li) => ({ amount: li.invoices.amount, skip_deductions: li.skip_deductions }))
  return [...manual, ...linked]
}

/** Income, per-income deductions, and adjustments for one session. */
export function summarizeSession(
  session: BudgetSession,
  data: {
    manualIncome: PeriodManualIncome[]
    linkedInvoices: LinkedInvoiceRow[]
    adjustments: PeriodAdjustment[]
    /** For COGS: bills funded from this session that are flagged COGS */
    expenses?: PeriodExpense[]
  },
  settings: Settings
) {
  const items = sessionIncomeItems(session.id, data.manualIncome, data.linkedInvoices)
  const income = items.reduce((s, i) => s + i.amount, 0)
  const own = data.adjustments.filter((a) => a.session_id === session.id)
  const offTop = own.filter((a) => a.off_top).reduce((s, a) => s + (a.amount || 0), 0)
  const costs = data.expenses ? businessCostsForSession(data.expenses, session.id, settings) : { cogs: 0, overhead: 0 }
  const deductions = calculateDeductions(income, settings, session.deduction_overrides, getDeductionBases(items), offTop, costs.cogs, costs.overhead, getBusinessBases(items))
  const adjustment = own.reduce((s, a) => s + (a.amount || 0), 0)
  // incomeAfterDeductions already carries the off-the-top adjustments
  return { income, deductions, adjustment, toBudget: deductions.incomeAfterDeductions + (adjustment - offTop) }
}

/**
 * Bills a session tab shows: the ones its income funded, plus (newest session
 * only) the month's still-unfunded bills so they can be pulled in. Split bills
 * keep only the installments that belong to this view.
 */
export function expensesForSession(expenses: PeriodExpense[], sessionId: string, isNewest: boolean): PeriodExpense[] {
  const inView = (id: string | null) => id === sessionId || (isNewest && id === null)
  const result: PeriodExpense[] = []
  for (const e of expenses) {
    // Paid outside the budget: no session's money is involved. The Month tab lists these.
    if (e.paid_outside) continue
    if (e.is_split) {
      const payments = (e.payments ?? []).filter((p) => inView(p.session_id))
      if (payments.length > 0 || (isNewest && (e.payments ?? []).length === 0)) result.push({ ...e, payments })
    } else if (inView(e.session_id)) {
      result.push(e)
    }
  }
  return result
}

export interface EarlierBill {
  id: string
  name: string
  amount: number
  /** Where it was settled: a session label, or "Paid outside" */
  where: string
  status: 'Cleared' | 'Funded' | 'Checked to pay' | 'Paid outside' | 'Open'
}

/**
 * This month's bills that the session in view doesn't show: settled or funded in another
 * session, or paid outside the budget. "Show earlier" lists them so a late bill that still
 * needs paying isn't out of sight, out of mind.
 */
export function earlierBills(
  expenses: PeriodExpense[],
  inView: PeriodExpense[],
  sessions: Pick<BudgetSession, 'id' | 'seq' | 'name' | 'session_date'>[]
): EarlierBill[] {
  const shown = new Set(inView.map((e) => e.id))
  const label = new Map(sessions.map((s) => [s.id, sessionLabel(s)]))
  return expenses
    .filter((e) => !shown.has(e.id))
    .map((e) => {
      const lastPayment = [...(e.payments ?? [])].reverse().find((p) => p.session_id)
      const sessionId = e.is_split ? lastPayment?.session_id ?? null : e.session_id
      const amount = e.is_split
        ? (e.payments ?? []).reduce((sum, p) => sum + Number(p.amount ?? 0), 0)
        : Number(e.amount_override ?? e.default_amount)
      const status: EarlierBill['status'] = e.paid_outside
        ? 'Paid outside'
        : e.cleared || e.is_complete ? 'Cleared'
        : e.paid ? 'Funded'
        : e.pay_now ? 'Checked to pay'
        : 'Open'
      return {
        id: e.id,
        name: e.name,
        amount,
        where: e.paid_outside ? 'Outside the budget' : (sessionId && label.get(sessionId)) || 'Earlier',
        status,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}
