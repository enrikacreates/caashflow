# Caashflow — Claude Project Memory

## What This App Is
Budget management system for modern creative/entrepreneurial families. Used by Enrika's family (Enrika owner, Joshua member).

**Domain:** caashflow.app
**Design inspiration:** Not Boring Apps (standalone apps, cohesive brand)

---

## Tech Stack (since 2026-12-08: off Supabase)
- **Framework:** Next.js 16 (App Router, Turbopack), Tailwind CSS v4, TypeScript
- **Database:** own Neon Postgres, project `caashflow` (`hidden-sunset-16195418`, Enrika org, us-east-1). Drizzle ORM + `pg` (`lib/db/index.ts` exports `db` and `schema`).
  - `lib/db/schema.ts` keeps **snake_case** property names, so rows match `lib/types.ts`. Money columns are `mode: 'number'`; timestamps and dates are strings.
  - Migrations are plain SQL in `drizzle/` (`0000_baseline.sql`, `0001_...`). Apply each to local AND Neon (`npx neonctl connection-string --project-id hidden-sunset-16195418` gives the URL; never print it). Apply to Neon **before** pushing code that uses a new column.
- **Auth:** Better Auth email/password (`lib/auth.ts`, `/api/auth/[...all]`), password reset via its own Postmark server from hello@caashflow.app. Sign-ups limited by `ALLOW_SIGNUP_EMAILS` (Vercel env).
- **Media:** Cloudflare R2 (receipts, UpNext images, avatars).
- **Local dev:** Docker Postgres `caashflow-db` on 127.0.0.1:54930 (`npm run db:local`), a copy of the family data. Never develop against Neon. Dev server port 3220 (`preview_start "caashflow"` from ~/dev launch config).
- **Deploy:** Vercel, functions pinned to `iad1` (next to Neon). `vercel.json` builds `main` only.

## Key Conventions
- Server actions live in `app/actions/`, always `'use server'`.
- **No RLS on our own DB: the team filter is the guard.** Every query filters by `team_id` from `getUserTeamId()` (reads) or `getWritableTeamId()` (writes; blocks view-only members), both in `lib/session.ts`.
- `proxy.ts` gates pages on the Better Auth session cookie. Public: /login, /auth/, /api/auth/, /join/, /request/.
- Client components in `components/`, named by feature area.

## Database Tables
| Table | Purpose |
|-------|---------|
| `user`, `session`, `account`, `verification` | Better Auth |
| `teams` | The family (`slug` drives the public UpNext link at /request/[slug]) |
| `team_members` | User ↔ team (role owner\|member, access full\|read). `user_id` null = waiting to sign up; linked by email on first sign-up |
| `team_invites` | Invite links (/join/[token]); `acceptInvite` in `app/actions/team.ts` |
| `settings` | Deduction percentages (1:1 with team) |
| `base_budget_items` | Baseline (master expense template). Annual bills: `due_month`, `remind_months`, `split_months` (see `lib/annual.ts`). `archived_at` hides a bill going forward |
| `budget_periods` | Pay periods |
| `period_expenses` | Expenses copied into a period |
| `period_linked_invoices` | Many-to-many: periods ↔ invoices (no team_id: scope through the period) |
| `period_manual_income` | One-off income per period |
| `invoices` | Income tracking |
| `budget_requests` | **UpNext** items (planned spending; never framed as asks). Statuses requested/approved/purchased/obtained read Up next/Planned/Bought/Got it. Got it or `archived_at` = tucked in Archived |
| `budget_sessions` | Budgeting sittings within a month |
| `period_expense_adjustments` | Spend ledger on tracker lines. `planned = true` = not spent yet (e.g. sent from Go-Go): never counts toward `paid_amount`; checking off (`setSpendPlanned`) books it. `source`/`source_ref` dedupe re-sends |
| `bill_payments` | Bills paid outside a budget |
| `debts`, `savings_goals` | Debt and savings tracking |
| `accounts`, `priority_categories` | User-defined lists |
| `connected_apps` | Apps paired with the family (first: Go-Go Magic List). Pairing code → long-lived key; only SHA-256 hashes stored. API: `/api/connect/{pair,budgets,plan,revoke}` (public in `proxy.ts`, key checked in each route via `lib/connect.ts`). Revoke in Settings → Connected apps |
| `user_profiles` | Per-user profile (user_id = Better Auth id) |

**Old Supabase data:** the `caashflow` schema on theDailyStory Supabase is a read-only backup until about 2027-01-08, then drop it (ask Enrika first). Move playbook: `~/dev/NEON-MOVE.md`.

## Incoming Caashflow (Invoices) Feature
- **Route:** `/invoices` (also accessible at `/cashflow` — both render the same `InvoicesClient`)
- **Page title:** "Incoming Caashflow" — generic income tracker, not just invoices
- **Form fields:** "Source *" (client_name in DB), "Description" (project_name in DB) — generic labels, works for invoices, gifts, sales, etc.
- **Status flow:** projected → sent → received (skip "sent" for non-invoice income)
- **Budget assignment:** available in the edit modal for `received` invoices only
  - `invoices.budgeted` (boolean) auto-sets `true` when linked to any period, clears when all links removed
  - Edit modal shows a clickable link to the period (e.g. "Mar 2026 →") when budgeted, or a dropdown picker when not
  - Link navigates to `/periods/[periodId]`
- **Period join:** `getInvoices()` joins `period_linked_invoices → budget_periods` to get the linked period name/id
- **`Invoice` type** has optional `period_linked_invoices` array with nested `budget_periods` shape

## Budget Periods Feature
- **`budget_periods.period_month`** — `DATE` column storing first-of-month for the budgeted calendar month (e.g. `2026-04-01`)
- **`CreatePeriodModal`** — has a month picker that defaults to next month; auto-updates the period name as the month changes
- **`createBudgetPeriod` action** — converts `"YYYY-MM"` from `<input type="month">` to `"YYYY-MM-01"` before storing

## Budgeting Model & Dashboard Calculations

**Model:** Priority-based budgeting for irregular income. Income arrives in multiple checks throughout a month. Expenses are paid in priority order as income comes in. Process continues until income is used up or all expenses are paid — surplus goes to savings/debt.

**Key flags on `period_expenses`:**
- `pay_now` — decision point: "I'm paying this from this period's income"
- `paid` — tracks whether the expense has actually been paid

### Dashboard Stat Cards (`app/(dashboard)/page.tsx`)

| Card | Value | Calculation | Gauge |
|------|-------|-------------|-------|
| **Income** | `income_amount` | Period income | Compares to `monthly_income_goal` (settings) or `monthlyExpenses` fallback |
| **Remaining** | `amountLeft` | `incomeAfterDeductions − calculatePaidTotal(expenses)` | Proportional to income; green if positive, red if over |
| **Pay Now** | `payNowTotal` | `calculatePayNowTotal(expenses)` — `pay_now && !paid` | Lower ratio to income = healthier |
| **Expenses** | `monthlyExpenses` | `calculateMonthlyEquivalent(baseItems)` — all base budget items normalized to monthly | Compares to `monthly_expense_goal` (settings) or income fallback |

### Calculation functions (`lib/calculations.ts`)

| Function | Filter | Purpose |
|----------|--------|---------|
| `calculatePayNowTotal` | `pay_now && !paid` | Unpaid items flagged for payment — what's left to pay |
| `calculatePaidTotal` | `pay_now && paid` | Paid items — money already deployed from income |
| `calculateMonthlyEquivalent` | All base items | Normalizes Weekly (×52/12), Annual (÷12), excludes One-Time |
| `calculateDeductions` | N/A | Tithe + savings + tax + profit + fun money off gross income |

**Flow:** Checking an expense as `paid` moves it from Pay Now → reduces Remaining. Goal is Remaining = $0 (every dollar deployed).

## Known Issues / Tech Debt
- `app/actions/periods.ts` and `app/actions/period-expenses.ts` have duplicate exports — consolidate into `period-expenses.ts` (it has proper `household_id` validation)
- ~~Accounts and priority categories are hardcoded in `lib/constants.ts`~~ → ✅ Now DB-driven (accounts + priority_categories tables)
- `supabase/` holds historical SQL from the Supabase era; new migrations go in `drizzle/`.

## Deployment
- **Production URL:** caashflow.app (hosted on Vercel)
- **Vercel project:** `caashflow` / team `enrika-greathouses-projects`
- **`.vercel/project.json`** links to `prj_lv9DD8tX3roHPJ0BnTlEwOyZMtv7` / `team_34AYhElACT1dHoEJEsadEdqy`
- **Deploy command (no git remote):** `npx vercel deploy --prod` from project root
- **Deploy command (with GitHub connected):** `git push origin main` — auto-deploys on push to main
- **GitHub status:** Connected — repo `enrikacreates/caashflow`, auto-deploys on push to main
- **DNS status:** Vercel recommends switching Namecheap A record → CNAME `cname.vercel-dns.com`

## Roadmap (see full plan at `.claude/plans/roadmap.md`)
### NOW
1. ⭐ Household Member Invite + Budget Scope (personal vs household)
2. Fix duplicate server actions + rename middleware
3. ✅ Dynamic Accounts & Priority Categories (CRUD)
4. ✅ Debt Demo (progress tracking, payoff date, confetti)
5. ✅ Savings Goals (purchase + fund types, linked budget items, confetti)
6. ✅ Incoming Caashflow — generic income tracker (invoices, gifts, sales) with budget period linking
7. Budget Period Status (incomplete/complete/closed/archived)
8. Budget Request → Period Linking

### NEXT
8. CSV Import/Export
9. Bulk Edit / Multi-Select
10. Analytics & Charts (Recharts)
11. Due Date Alerts

### LATER
12. Visual Redesign (designer-led, Figma → implementation)
13. Micro-interactions & Confetti polish
14. App Switcher + Studio brand footer links
15. Email Notifications
16. Mobile / PWA

## Important Notes for Agents
- Always run the dev server via `preview_start "caashflow"` before testing UI changes
- Use `preview_logs` to check for server errors after edits
- Use `preview_screenshot` or `preview_snapshot` to verify visual changes
- The user is a designer — don't make unsanctioned visual changes without checking first
- The LATER visual redesign is a **collaboration** — the user will design in Figma and work through it together
- `caashflow.app` domain is the target — `.com` is taken

## Build locally before pushing

Before any `git push` or `vercel deploy`, run the project's build (`npm run build`, or the equivalent for its package manager) and make sure it passes. Every push to `main` triggers a paid Vercel build, and failed builds still burn build minutes, so catch errors locally first.

- If the build fails, fix it before pushing. Don't push "to see if Vercel builds it."
- Batch related commits and push once, rather than pushing after every small change.
