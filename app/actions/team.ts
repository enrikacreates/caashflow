'use server'

import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { db, schema } from '@/lib/db'
import { getUserTeamId, getWritableTeamId, getAuthUser } from '@/lib/session'
import { DEFAULT_BASE_BUDGET, DEFAULT_REQUESTS } from '@/lib/constants'
import { revalidatePath } from 'next/cache'

const { team_members, team_invites, teams } = schema

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The signed-in user's membership row in a team (role + access), or null. */
async function getMembership(teamId: string, userId: string) {
  const [row] = await db
    .select({ id: team_members.id, role: team_members.role, access: team_members.access })
    .from(team_members)
    .where(and(eq(team_members.team_id, teamId), eq(team_members.user_id, userId)))
    .limit(1)
  return row ?? null
}

// ── Member Management ──────────────────────────────────────────────────────

export async function getTeamMembers() {
  const teamId = await getUserTeamId()

  const rows = await db
    .select()
    .from(team_members)
    .where(eq(team_members.team_id, teamId))
    .orderBy(asc(team_members.created_at))

  // user_id is null for someone invited or migrated who hasn't signed up yet; the
  // members list types it as a string, so they come through as '' (never "you").
  return rows.map((m) => ({ ...m, user_id: m.user_id ?? '', role: m.role as 'owner' | 'member' }))
}

// Per-member access used to live in the cross-app team_app_access table; it is now
// team_members.access. The old row shape is kept for callers (app_schema is always caashflow).
export async function getTeamMemberAppAccess(memberId: string) {
  const teamId = await getUserTeamId()

  const rows = await db
    .select({ team_id: team_members.team_id, member_id: team_members.id, access: team_members.access })
    .from(team_members)
    .where(and(eq(team_members.team_id, teamId), eq(team_members.id, memberId)))

  return rows.map((r) => ({ ...r, app_schema: 'caashflow', access: r.access as 'full' | 'read' }))
}

export async function setMemberAppAccess(memberId: string, appSchema: string, access: 'full' | 'read' | null) {
  const teamId = await getWritableTeamId()
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  // Verify caller is the owner
  const self = await getMembership(teamId, user.id)
  if (!self || self.role !== 'owner') throw new Error('Only the team owner can manage app access')

  // There is no "no access" any more: a member is in the family with full or read access.
  // To take someone out entirely, remove them from the team.
  if (access === null) throw new Error('To revoke access, remove the member from the team')

  await db
    .update(team_members)
    .set({ access })
    .where(and(eq(team_members.id, memberId), eq(team_members.team_id, teamId)))

  revalidatePath('/settings')
}

export async function generateInviteLink(): Promise<string> {
  const teamId = await getWritableTeamId()
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const self = await getMembership(teamId, user.id)
  if (!self || self.role !== 'owner') throw new Error('Only the team owner can invite members')

  // Expire any existing pending invites for this team
  await db
    .update(team_invites)
    .set({ status: 'expired' })
    .where(and(eq(team_invites.team_id, teamId), eq(team_invites.status, 'pending')))

  const [invite] = await db
    .insert(team_invites)
    .values({ team_id: teamId, invited_by: user.id })
    .returning({ token: team_invites.token })

  if (!invite) throw new Error('Failed to create invite')
  return invite.token
}

export async function removeTeamMember(memberId: string) {
  const teamId = await getWritableTeamId()
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const self = await getMembership(teamId, user.id)
  if (self?.id === memberId) throw new Error('You cannot remove yourself')
  if (!self || self.role !== 'owner') throw new Error('Only the team owner can remove members')

  await db
    .delete(team_members)
    .where(and(eq(team_members.id, memberId), eq(team_members.team_id, teamId)))

  revalidatePath('/settings')
}

// ── Team Name + Leave ──────────────────────────────────────────────────

export async function renameTeam(teamId: string, name: string) {
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const membership = await getMembership(teamId, user.id)
  if (!membership || membership.role !== 'owner') {
    throw new Error('Only the team owner can rename it')
  }

  const trimmed = name.trim()
  if (!trimmed) throw new Error('Name cannot be empty')

  await db
    .update(teams)
    .set({ name: trimmed, updated_at: new Date().toISOString() })
    .where(eq(teams.id, teamId))

  revalidatePath('/settings')
}

export async function leaveTeam(teamId: string) {
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const membership = await getMembership(teamId, user.id)
  if (!membership) throw new Error('You are not a member of this team')
  if (membership.role === 'owner') {
    throw new Error('Owners cannot leave their team. Transfer ownership first.')
  }

  await db
    .delete(team_members)
    .where(and(eq(team_members.id, membership.id), eq(team_members.team_id, teamId)))

  revalidatePath('/settings')
}

export async function getUserTeamsWithNames() {
  const user = await getAuthUser()
  if (!user) throw new Error('Not authenticated')

  const rows = await db
    .select({ team_id: team_members.team_id, role: team_members.role, name: teams.name })
    .from(team_members)
    .leftJoin(teams, eq(teams.id, team_members.team_id))
    .where(eq(team_members.user_id, user.id))

  return rows.map((m) => ({
    team_id: m.team_id,
    role: m.role as 'owner' | 'member',
    name: m.name ?? 'Unnamed',
  }))
}

// ── Invite Validation (used by join page) ─────────────────────────

/** A pending, unexpired invite by token (works signed out), or null. */
async function findValidInvite(token: string) {
  if (!UUID_RE.test(token)) return null
  const [invite] = await db
    .select({
      id: team_invites.id,
      status: team_invites.status,
      expires_at: team_invites.expires_at,
      team_id: team_invites.team_id,
      team_name: teams.name,
    })
    .from(team_invites)
    .leftJoin(teams, eq(teams.id, team_invites.team_id))
    .where(eq(team_invites.token, token))
    .limit(1)

  if (!invite) return null
  if (invite.status !== 'pending') return null
  if (new Date(invite.expires_at) < new Date()) return null
  return invite
}

export async function getInviteDetails(token: string) {
  const invite = await findValidInvite(token)
  if (!invite) return null

  return {
    teamName: invite.team_name ?? 'Your household',
    token,
  }
}

/**
 * Join the family behind an invite link. Called from the login page right after
 * sign-in or sign-up.
 */
export async function acceptInvite(token: string): Promise<{ ok: true; teamId: string } | { error: string }> {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const invite = await findValidInvite(token)
  if (!invite) return { error: 'This invite link is invalid, already used, or has expired.' }
  const teamId = invite.team_id

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: team_members.id })
      .from(team_members)
      .where(and(eq(team_members.team_id, teamId), eq(team_members.user_id, user.id)))
      .limit(1)

    if (!existing) {
      // Someone added to the family before signing up has a row with no user yet: claim it
      const [pending] = await tx
        .select({ id: team_members.id })
        .from(team_members)
        .where(and(
          eq(team_members.team_id, teamId),
          isNull(team_members.user_id),
          sql`lower(${team_members.email}) = lower(${user.email})`,
        ))
        .limit(1)

      if (pending) {
        await tx
          .update(team_members)
          .set({ user_id: user.id, display_name: sql`coalesce(${team_members.display_name}, ${user.name})` })
          .where(eq(team_members.id, pending.id))
      } else {
        await tx.insert(team_members).values({
          team_id: teamId,
          user_id: user.id,
          role: 'member',
          access: 'full',
          email: user.email,
          display_name: user.name,
        })
      }

      // getUserTeamId hands a new sign-up an empty family of their own, and it picks the
      // earliest membership. Drop that empty solo membership so the invited family sticks.
      const others = await tx
        .select({ id: team_members.id, team_id: team_members.team_id })
        .from(team_members)
        .where(and(
          eq(team_members.user_id, user.id),
          eq(team_members.role, 'owner'),
          ne(team_members.team_id, teamId),
        ))
      for (const m of others) {
        const [members] = await tx.select({ n: count() }).from(team_members).where(eq(team_members.team_id, m.team_id))
        const [items] = await tx.select({ n: count() }).from(schema.base_budget_items).where(eq(schema.base_budget_items.team_id, m.team_id))
        const [periods] = await tx.select({ n: count() }).from(schema.budget_periods).where(eq(schema.budget_periods.team_id, m.team_id))
        if (members.n === 1 && items.n === 0 && periods.n === 0) {
          await tx.delete(team_members).where(eq(team_members.id, m.id))
        }
      }
    }

    await tx
      .update(team_invites)
      .set({ status: 'accepted' })
      .where(eq(team_invites.id, invite.id))
  })

  revalidatePath('/', 'layout')
  return { ok: true, teamId }
}

export async function seedBaseBudgetDefaults() {
  const teamId = await getWritableTeamId()

  const items = DEFAULT_BASE_BUDGET.map((item, index) => ({
    team_id: teamId,
    name: item.name,
    default_amount: item.default_amount,
    due_day: item.due_day ?? null,
    account: item.account || null,
    priority_category: item.priority_category || null,
    frequency: item.frequency,
    auto_pay: item.auto_pay,
    pay_url: null,
    notes: item.notes ?? null,
    tags: item.tags || [],
    sort_order: index,
  }))

  if (items.length > 0) await db.insert(schema.base_budget_items).values(items)
}

export async function seedBudgetRequestDefaults() {
  const teamId = await getWritableTeamId()

  const requests = DEFAULT_REQUESTS.map((item) => ({
    team_id: teamId,
    name: item.name,
    amount: item.amount,
    priority_category: item.priority_category,
    status: item.status,
    tags: item.tags || [],
    notes: item.notes || null,
  }))

  if (requests.length > 0) await db.insert(schema.budget_requests).values(requests)
}

export async function exportAllData() {
  const teamId = await getUserTeamId()
  const s = schema

  const [
    settings,
    baseBudgetItems,
    budgetPeriods,
    periodExpenses,
    invoices,
    budgetRequests,
    periodLinkedInvoices,
    periodManualIncome,
    accounts,
    priorityCategories,
  ] = await Promise.all([
    db.select().from(s.settings).where(eq(s.settings.team_id, teamId)),
    db.select().from(s.base_budget_items).where(eq(s.base_budget_items.team_id, teamId)).orderBy(asc(s.base_budget_items.sort_order)),
    db.select().from(s.budget_periods).where(eq(s.budget_periods.team_id, teamId)).orderBy(desc(s.budget_periods.created_at)),
    db.select().from(s.period_expenses).where(eq(s.period_expenses.team_id, teamId)),
    db.select().from(s.invoices).where(eq(s.invoices.team_id, teamId)),
    db.select().from(s.budget_requests).where(eq(s.budget_requests.team_id, teamId)),
    // period_linked_invoices has no team_id: scope it through the team's periods
    db.select().from(s.period_linked_invoices).where(inArray(
      s.period_linked_invoices.period_id,
      db.select({ id: s.budget_periods.id }).from(s.budget_periods).where(eq(s.budget_periods.team_id, teamId)),
    )),
    db.select().from(s.period_manual_income).where(eq(s.period_manual_income.team_id, teamId)),
    db.select().from(s.accounts).where(eq(s.accounts.team_id, teamId)).orderBy(asc(s.accounts.sort_order)),
    db.select().from(s.priority_categories).where(eq(s.priority_categories.team_id, teamId)).orderBy(asc(s.priority_categories.sort_order)),
  ])

  return {
    settings,
    baseBudgetItems,
    budgetPeriods,
    periodExpenses,
    invoices,
    budgetRequests,
    periodLinkedInvoices,
    periodManualIncome,
    accounts,
    priorityCategories,
    exportedAt: new Date().toISOString(),
  }
}

function camelToSnake(str: string): string {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
}

function convertKeysToSnakeCase(obj: Record<string, unknown>): Record<string, unknown> {
  const converted: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    converted[camelToSnake(key)] = value
  }
  return converted
}

function asTags(v: unknown): string[] {
  return Array.isArray(v) ? (v as string[]) : []
}

export async function importData(jsonString: string) {
  const teamId = await getWritableTeamId()
  const s = schema

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(jsonString)
  } catch {
    throw new Error('Invalid JSON format')
  }

  if (parsed.settings) {
    const settingsRaw = Array.isArray(parsed.settings)
      ? parsed.settings[0]
      : parsed.settings

    if (settingsRaw) {
      const settings = convertKeysToSnakeCase(settingsRaw as Record<string, unknown>)
      const values = {
        tithe_percentage: (settings.tithe_percentage as number) ?? 10,
        savings_percentage: (settings.savings_percentage as number) ?? 2,
        tax_percentage: (settings.tax_percentage as number) ?? 25,
        profit_percentage: (settings.profit_percentage as number) ?? 10,
        fun_money_percentage: (settings.fun_money_percentage as number) ?? 2,
        updated_at: new Date().toISOString(),
      }
      await db
        .insert(s.settings)
        .values({ team_id: teamId, ...values })
        .onConflictDoUpdate({ target: s.settings.team_id, set: values })
    }
  }

  if (parsed.baseBudgetItems || parsed.base_budget_items || parsed.baseBudget) {
    const rawItems = (parsed.baseBudgetItems || parsed.base_budget_items || parsed.baseBudget) as Record<string, unknown>[]

    if (Array.isArray(rawItems) && rawItems.length > 0) {
      await db.delete(s.base_budget_items).where(eq(s.base_budget_items.team_id, teamId))

      const items = rawItems.map((raw, index) => {
        const item = convertKeysToSnakeCase(raw)
        return {
          team_id: teamId,
          name: item.name as string,
          default_amount: (item.default_amount as number) || 0,
          due_day: (item.due_day as number) ?? null,
          account: (item.account as string) || null,
          priority_category: (item.priority_category as string) || null,
          frequency: (item.frequency as string) || 'Monthly',
          auto_pay: Boolean(item.auto_pay),
          pay_url: (item.pay_url as string) || null,
          notes: (item.notes as string) || null,
          tags: asTags(item.tags),
          sort_order: (item.sort_order as number) ?? index,
        }
      })

      await db.insert(s.base_budget_items).values(items)
    }
  }

  if (parsed.invoices) {
    const rawInvoices = parsed.invoices as Record<string, unknown>[]

    if (Array.isArray(rawInvoices) && rawInvoices.length > 0) {
      await db.delete(s.invoices).where(eq(s.invoices.team_id, teamId))

      const invoices = rawInvoices.map((raw) => {
        const inv = convertKeysToSnakeCase(raw)
        return {
          team_id: teamId,
          client_name: (inv.client_name as string) || '',
          project_name: (inv.project_name as string) || null,
          amount: (inv.amount as number) || 0,
          status: (inv.status as string) || 'projected',
          projected_date: (inv.projected_date as string) || null,
          actual_received_date: (inv.actual_received_date as string) || null,
          month: (inv.month as string) || null,
        }
      })

      await db.insert(s.invoices).values(invoices)
    }
  }

  if (parsed.budgetRequests || parsed.budget_requests) {
    const rawRequests = (parsed.budgetRequests || parsed.budget_requests) as Record<string, unknown>[]

    if (Array.isArray(rawRequests) && rawRequests.length > 0) {
      await db.delete(s.budget_requests).where(eq(s.budget_requests.team_id, teamId))

      const requests = rawRequests.map((raw) => {
        const req = convertKeysToSnakeCase(raw)
        return {
          team_id: teamId,
          name: (req.name as string) || '',
          amount: (req.amount as number) || 0,
          priority_category: (req.priority_category as string) || 'P7: UpNext',
          status: (req.status as string) || 'requested',
          tags: asTags(req.tags),
          notes: (req.notes as string) || null,
        }
      })

      await db.insert(s.budget_requests).values(requests)
    }
  }

  if (parsed.budgetPeriods || parsed.budget_periods) {
    const rawPeriods = (parsed.budgetPeriods || parsed.budget_periods) as Record<string, unknown>[]

    if (Array.isArray(rawPeriods) && rawPeriods.length > 0) {
      await db.delete(s.budget_periods).where(eq(s.budget_periods.team_id, teamId))

      for (const raw of rawPeriods) {
        const period = convertKeysToSnakeCase(raw)
        const oldId = period.id as string | undefined

        const [newPeriod] = await db
          .insert(s.budget_periods)
          .values({
            team_id: teamId,
            period_name: (period.period_name as string) || '',
            income_amount: (period.income_amount as number) || 0,
            deduction_overrides: (period.deduction_overrides as Record<string, unknown>) || {},
          })
          .returning()

        if (!newPeriod) throw new Error('Failed to import budget period')

        if (oldId && (parsed.periodExpenses || parsed.period_expenses)) {
          const rawExpenses = (parsed.periodExpenses || parsed.period_expenses) as Record<string, unknown>[]
          const periodExpenses = rawExpenses.filter((e) => {
            const exp = convertKeysToSnakeCase(e)
            return exp.period_id === oldId
          })

          if (periodExpenses.length > 0) {
            const expenses = periodExpenses.map((raw, index) => {
              const exp = convertKeysToSnakeCase(raw)
              return {
                period_id: newPeriod.id,
                team_id: teamId,
                base_item_id: null,
                name: (exp.name as string) || '',
                default_amount: (exp.default_amount as number) || 0,
                due_day: (exp.due_day as number) ?? null,
                account: (exp.account as string) || null,
                priority_category: (exp.priority_category as string) || null,
                frequency: (exp.frequency as string) || 'Monthly',
                auto_pay: Boolean(exp.auto_pay),
                pay_url: (exp.pay_url as string) || null,
                notes: (exp.notes as string) || null,
                tags: asTags(exp.tags),
                pay_now: Boolean(exp.pay_now),
                transferred: Boolean(exp.transferred),
                paid: Boolean(exp.paid),
                cleared: Boolean(exp.cleared),
                amount_override: (exp.amount_override as number) ?? null,
                override_notes: (exp.override_notes as string) || null,
                paid_amount: (exp.paid_amount as number) ?? 0,
                sort_order: (exp.sort_order as number) ?? index,
              }
            })

            await db.insert(s.period_expenses).values(expenses)
          }
        }

        if (oldId && (parsed.periodManualIncome || parsed.period_manual_income)) {
          const rawIncome = (parsed.periodManualIncome || parsed.period_manual_income) as Record<string, unknown>[]
          const periodIncome = rawIncome.filter((i) => {
            const inc = convertKeysToSnakeCase(i)
            return inc.period_id === oldId
          })

          if (periodIncome.length > 0) {
            const incomeRows = periodIncome.map((raw) => {
              const inc = convertKeysToSnakeCase(raw)
              return {
                period_id: newPeriod.id,
                team_id: teamId,
                description: (inc.description as string) || '',
                amount: (inc.amount as number) || 0,
              }
            })

            await db.insert(s.period_manual_income).values(incomeRows)
          }
        }
      }
    }
  }

  if (parsed.accounts) {
    const rawAccounts = parsed.accounts as Record<string, unknown>[]

    if (Array.isArray(rawAccounts) && rawAccounts.length > 0) {
      await db.delete(s.accounts).where(eq(s.accounts.team_id, teamId))

      const accounts = rawAccounts.map((raw, index) => {
        const acct = convertKeysToSnakeCase(raw)
        return {
          team_id: teamId,
          name: (acct.name as string) || '',
          sort_order: (acct.sort_order as number) ?? index,
        }
      })

      await db.insert(s.accounts).values(accounts)
    }
  }

  if (parsed.priorityCategories || parsed.priority_categories) {
    const rawCategories = (parsed.priorityCategories || parsed.priority_categories) as Record<string, unknown>[]

    if (Array.isArray(rawCategories) && rawCategories.length > 0) {
      await db.delete(s.priority_categories).where(eq(s.priority_categories.team_id, teamId))

      const categories = rawCategories.map((raw, index) => {
        const cat = convertKeysToSnakeCase(raw)
        return {
          team_id: teamId,
          name: (cat.name as string) || '',
          color_key: (cat.color_key as string) || 'blue',
          sort_order: (cat.sort_order as number) ?? index,
        }
      })

      await db.insert(s.priority_categories).values(categories)
    }
  }
}
