// Caashflow's tables, generated from the database (drizzle-kit pull, casing preserved so
// rows keep the snake_case names the app's types use) and then tidied: money columns come
// back as numbers, and the Better Auth tables use Date timestamps.
// The source of truth for changes is this file + `npm run db:generate`.
import { pgTable, foreignKey, unique, uuid, numeric, timestamp, text, jsonb, boolean, index, uniqueIndex, date, check, integer, smallint } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"



export const settings = pgTable("settings", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	tithe_percentage: numeric({ precision: 5, scale:  2, mode: 'number' }).default(10).notNull(),
	savings_percentage: numeric({ precision: 5, scale:  2, mode: 'number' }).default(2).notNull(),
	tax_percentage: numeric({ precision: 5, scale:  2, mode: 'number' }).default(25).notNull(),
	profit_percentage: numeric({ precision: 5, scale:  2, mode: 'number' }).default(10).notNull(),
	fun_money_percentage: numeric({ precision: 5, scale:  2, mode: 'number' }).default(2).notNull(),
	monthly_income_goal: numeric({ mode: 'number' }),
	monthly_expense_goal: numeric({ mode: 'number' }),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	tithe_account: text(),
	savings_account: text(),
	tax_account: text(),
	profit_account: text(),
	fun_money_account: text(),
	deduction_top: text().array().default(["tax"]),
	income_month_answers: jsonb().default({}).notNull(),
	house_rules_seeded: boolean().default(false).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "settings_team_id_fkey"
		}).onDelete("cascade"),
	unique("settings_team_id_key").on(table.team_id),
]);

export const savings_goal_adjustments = pgTable("savings_goal_adjustments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	savings_goal_id: uuid().notNull(),
	amount: numeric({ mode: 'number' }).default(0).notNull(),
	note: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("savings_goal_adjustments_goal_idx").using("btree", table.savings_goal_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.savings_goal_id],
			foreignColumns: [savings_goals.id],
			name: "savings_goal_adjustments_savings_goal_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "savings_goal_adjustments_team_id_fkey"
		}).onDelete("cascade"),
]);

export const user_profiles = pgTable("user_profiles", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	user_id: text().notNull(),
	display_name: text(),
	avatar_url: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [user.id],
			name: "user_profiles_user_id_fkey"
		}).onDelete("cascade"),
	unique("user_profiles_user_id_key").on(table.user_id),
]);

export const user = pgTable("user", {
	id: text().primaryKey().notNull(),
	name: text().notNull(),
	email: text().notNull(),
	email_verified: boolean().default(false).notNull(),
	image: text(),
	created_at: timestamp().defaultNow().notNull(),
	updated_at: timestamp().defaultNow().notNull(),
}, (table) => [
	unique("user_email_key").on(table.email),
]);

export const session = pgTable("session", {
	id: text().primaryKey().notNull(),
	expires_at: timestamp().notNull(),
	token: text().notNull(),
	created_at: timestamp().defaultNow().notNull(),
	updated_at: timestamp().defaultNow().notNull(),
	ip_address: text(),
	user_agent: text(),
	user_id: text().notNull(),
}, (table) => [
	index("session_user_id_idx").using("btree", table.user_id.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [user.id],
			name: "session_user_id_fkey"
		}).onDelete("cascade"),
	unique("session_token_key").on(table.token),
]);

export const account = pgTable("account", {
	id: text().primaryKey().notNull(),
	account_id: text().notNull(),
	provider_id: text().notNull(),
	user_id: text().notNull(),
	access_token: text(),
	refresh_token: text(),
	id_token: text(),
	access_token_expires_at: timestamp(),
	refresh_token_expires_at: timestamp(),
	scope: text(),
	password: text(),
	created_at: timestamp().defaultNow().notNull(),
	updated_at: timestamp().defaultNow().notNull(),
}, (table) => [
	index("account_user_id_idx").using("btree", table.user_id.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [user.id],
			name: "account_user_id_fkey"
		}).onDelete("cascade"),
]);

export const verification = pgTable("verification", {
	id: text().primaryKey().notNull(),
	identifier: text().notNull(),
	value: text().notNull(),
	expires_at: timestamp().notNull(),
	created_at: timestamp().defaultNow().notNull(),
	updated_at: timestamp().defaultNow().notNull(),
}, (table) => [
	index("verification_identifier_idx").using("btree", table.identifier.asc().nullsLast().op("text_ops")),
]);

export const teams = pgTable("teams", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	name: text().default('My Family').notNull(),
	slug: text(),
	avatar_url: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	unique("teams_slug_key").on(table.slug),
]);

export const bill_payments = pgTable("bill_payments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	expense_id: uuid(),
	base_item_id: uuid(),
	name: text().notNull(),
	amount: numeric({ mode: 'number' }).notNull(),
	account: text(),
	paid_on: date().notNull(),
	for_month: date(),
	note: text(),
	prior_amount_override: numeric({ mode: 'number' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("bill_payments_one_per_line").using("btree", table.expense_id.asc().nullsLast().op("uuid_ops")).where(sql`(expense_id IS NOT NULL)`),
	uniqueIndex("bill_payments_one_per_month").using("btree", table.base_item_id.asc().nullsLast().op("date_ops"), table.for_month.asc().nullsLast().op("date_ops")).where(sql`(expense_id IS NULL)`),
	index("idx_bill_payments_team").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.base_item_id],
			foreignColumns: [base_budget_items.id],
			name: "bill_payments_base_item_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.expense_id],
			foreignColumns: [period_expenses.id],
			name: "bill_payments_expense_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "bill_payments_team_id_fkey"
		}).onDelete("cascade"),
]);

export const team_invites = pgTable("team_invites", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	token: uuid().defaultRandom().notNull(),
	invited_by: text(),
	invited_email: text(),
	status: text().default('pending').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }).default(sql`(now() + '7 days'::interval)`).notNull(),
}, (table) => [
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "team_invites_team_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.invited_by],
			foreignColumns: [user.id],
			name: "team_invites_invited_by_fkey"
		}).onDelete("set null"),
	unique("team_invites_token_key").on(table.token),
	check("team_invites_status_check", sql`status = ANY (ARRAY['pending'::text, 'accepted'::text, 'expired'::text])`),
]);

export const base_budget_items = pgTable("base_budget_items", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	name: text().notNull(),
	default_amount: numeric({ precision: 10, scale:  2, mode: 'number' }).default(0).notNull(),
	due_day: integer(),
	account: text(),
	priority_category: text(),
	frequency: text().default('Monthly').notNull(),
	auto_pay: boolean().default(false).notNull(),
	pay_url: text(),
	notes: text(),
	tags: text().array().default([""]),
	sort_order: integer().default(0).notNull(),
	debt_id: uuid(),
	savings_goal_id: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	track_spending: boolean().default(false).notNull(),
	due_month: smallint(),
	remind_months: smallint(),
	split_months: smallint(),
	archived_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("idx_caashflow_base_budget_items_team").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.debt_id],
			foreignColumns: [debts.id],
			name: "base_budget_items_debt_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.savings_goal_id],
			foreignColumns: [savings_goals.id],
			name: "base_budget_items_savings_goal_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "base_budget_items_team_id_fkey"
		}).onDelete("cascade"),
	check("base_budget_items_due_day_check", sql`(due_day IS NULL) OR ((due_day >= 1) AND (due_day <= 31))`),
	check("base_budget_items_due_month_check", sql`(due_month >= 1) AND (due_month <= 12)`),
	check("base_budget_items_frequency_check", sql`frequency = ANY (ARRAY['Monthly'::text, 'Weekly'::text, 'Annually'::text, 'One-Time'::text])`),
	check("base_budget_items_remind_months_check", sql`(remind_months >= 0) AND (remind_months <= 11)`),
	check("base_budget_items_split_months_check", sql`(split_months >= 2) AND (split_months <= 12)`),
]);

export const team_members = pgTable("team_members", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	user_id: text(),
	role: text().default('member').notNull(),
	access: text().default('full').notNull(),
	email: text(),
	display_name: text(),
	avatar_url: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	legacy_user_id: text(),
}, (table) => [
	index("team_members_email_idx").using("btree", sql`lower(email)`),
	index("team_members_user_id_idx").using("btree", table.user_id.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "team_members_team_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [user.id],
			name: "team_members_user_id_fkey"
		}).onDelete("cascade"),
	unique("team_members_team_id_user_id_key").on(table.team_id, table.user_id),
	check("team_members_role_check", sql`role = ANY (ARRAY['owner'::text, 'member'::text])`),
	check("team_members_access_check", sql`access = ANY (ARRAY['full'::text, 'read'::text])`),
]);

export const accounts = pgTable("accounts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	name: text().notNull(),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "accounts_team_id_fkey"
		}).onDelete("cascade"),
]);

export const budget_periods = pgTable("budget_periods", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	period_name: text().notNull(),
	income_amount: numeric({ precision: 10, scale:  2, mode: 'number' }).default(0).notNull(),
	deduction_overrides: jsonb().default({}),
	period_month: date(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	status: text().default('active').notNull(),
	completed_at: timestamp({ withTimezone: true, mode: 'string' }),
	deduction_paid: jsonb().default({}).notNull(),
	deduction_cash: jsonb().default({}).notNull(),
	kind: text().default('monthly').notNull(),
	apply_deductions: boolean().default(false).notNull(),
}, (table) => [
	index("budget_periods_kind_idx").using("btree", table.team_id.asc().nullsLast().op("text_ops"), table.kind.asc().nullsLast().op("text_ops")),
	index("idx_caashflow_budget_periods_team").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "budget_periods_team_id_fkey"
		}).onDelete("cascade"),
	check("budget_periods_kind_check", sql`kind = ANY (ARRAY['monthly'::text, 'event'::text])`),
	check("budget_periods_status_check", sql`status = ANY (ARRAY['active'::text, 'complete'::text])`),
]);

export const house_rules = pgTable("house_rules", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	text: text().notNull(),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_house_rules_team").using("btree", table.team_id.asc().nullsLast().op("int4_ops"), table.sort_order.asc().nullsLast().op("int4_ops")),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "house_rules_team_id_fkey"
		}).onDelete("cascade"),
	check("house_rules_text_check", sql`length(TRIM(BOTH FROM text)) > 0`),
]);

export const budget_requests = pgTable("budget_requests", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	name: text().notNull(),
	amount: numeric({ precision: 10, scale:  2, mode: 'number' }).default(0).notNull(),
	priority_category: text().default('P7: UpNext'),
	status: text().default('requested').notNull(),
	tags: text().array().default([""]),
	notes: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	requested_for: text(),
	image_url: text(),
	url: text(),
	archived_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("idx_caashflow_budget_requests_team").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "budget_requests_team_id_fkey"
		}).onDelete("cascade"),
	check("budget_requests_status_check", sql`status = ANY (ARRAY['requested'::text, 'approved'::text, 'purchased'::text, 'obtained'::text])`),
]);

export const invoices = pgTable("invoices", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	client_name: text().notNull(),
	project_name: text(),
	amount: numeric({ precision: 10, scale:  2, mode: 'number' }).default(0).notNull(),
	status: text().default('projected').notNull(),
	projected_date: date(),
	actual_received_date: date(),
	month: text(),
	budgeted: boolean().default(false).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_caashflow_invoices_team").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "invoices_team_id_fkey"
		}).onDelete("cascade"),
	check("invoices_status_check", sql`status = ANY (ARRAY['projected'::text, 'sent'::text, 'received'::text])`),
]);

export const period_account_transfers = pgTable("period_account_transfers", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	period_id: uuid().notNull(),
	team_id: uuid().notNull(),
	account_name: text().notNull(),
	transferred: boolean().default(true).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	cash_done: boolean().default(false).notNull(),
	session_id: uuid(),
}, (table) => [
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_account_transfers_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [budget_sessions.id],
			name: "period_account_transfers_session_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_account_transfers_team_id_fkey"
		}).onDelete("cascade"),
	unique("period_account_transfers_session_account_key").on(table.account_name, table.session_id),
]);

export const period_adjustments = pgTable("period_adjustments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	period_id: uuid().notNull(),
	amount: numeric({ mode: 'number' }).default(0).notNull(),
	note: text(),
	off_top: boolean().default(false).notNull(),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	session_id: uuid(),
}, (table) => [
	index("idx_period_adjustments_session").using("btree", table.session_id.asc().nullsLast().op("uuid_ops")),
	index("period_adjustments_period_idx").using("btree", table.period_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_adjustments_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [budget_sessions.id],
			name: "period_adjustments_session_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_adjustments_team_id_fkey"
		}).onDelete("cascade"),
]);

export const period_deduction_contributions = pgTable("period_deduction_contributions", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	period_id: uuid().notNull(),
	source_kind: text().notNull(),
	source_id: uuid().notNull(),
	source_label: text(),
	income_amount: numeric({ mode: 'number' }).default(0).notNull(),
	tithe: numeric({ mode: 'number' }).default(0).notNull(),
	savings: numeric({ mode: 'number' }).default(0).notNull(),
	tax: numeric({ mode: 'number' }).default(0).notNull(),
	profit: numeric({ mode: 'number' }).default(0).notNull(),
	fun_money: numeric({ mode: 'number' }).default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	session_id: uuid(),
}, (table) => [
	index("period_deduction_contributions_period_idx").using("btree", table.period_id.asc().nullsLast().op("uuid_ops")),
	uniqueIndex("period_deduction_contributions_source_uidx").using("btree", table.period_id.asc().nullsLast().op("text_ops"), table.source_kind.asc().nullsLast().op("text_ops"), table.source_id.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_deduction_contributions_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [budget_sessions.id],
			name: "period_deduction_contributions_session_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_deduction_contributions_team_id_fkey"
		}).onDelete("cascade"),
	check("period_deduction_contributions_source_kind_check", sql`source_kind = ANY (ARRAY['manual'::text, 'invoice'::text])`),
]);

export const period_expense_adjustments = pgTable("period_expense_adjustments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	period_expense_id: uuid().notNull(),
	amount: numeric({ mode: 'number' }).default(0).notNull(),
	note: text(),
	image_url: text(),
	spent_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	period_expense_payment_id: uuid(),
	// Planned (not spent yet): left out of paid_amount until checked off. See drizzle/0004.
	planned: boolean().default(false).notNull(),
	source: text(),
	source_ref: text(),
}, (table) => [
	uniqueIndex("period_expense_adjustments_source_ref_key").using("btree", table.period_expense_id.asc().nullsLast().op("uuid_ops"), table.source.asc().nullsLast().op("text_ops"), table.source_ref.asc().nullsLast().op("text_ops")).where(sql`(source_ref IS NOT NULL)`),
	index("period_expense_adjustments_expense_idx").using("btree", table.period_expense_id.asc().nullsLast().op("uuid_ops")),
	index("period_expense_adjustments_payment_idx").using("btree", table.period_expense_payment_id.asc().nullsLast().op("uuid_ops")),
	index("period_expense_adjustments_team_idx").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.period_expense_id],
			foreignColumns: [period_expenses.id],
			name: "period_expense_adjustments_period_expense_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.period_expense_payment_id],
			foreignColumns: [period_expense_payments.id],
			name: "period_expense_adjustments_period_expense_payment_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_expense_adjustments_team_id_fkey"
		}).onDelete("cascade"),
]);

export const debts = pgTable("debts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	name: text().notNull(),
	original_balance: numeric({ precision: 12, scale:  2, mode: 'number' }).notNull(),
	current_balance: numeric({ precision: 12, scale:  2, mode: 'number' }).notNull(),
	interest_rate: numeric({ precision: 5, scale:  2, mode: 'number' }),
	minimum_payment: numeric({ precision: 12, scale:  2, mode: 'number' }),
	due_day: integer(),
	notes: text(),
	is_paid_off: boolean().default(false).notNull(),
	paid_off_at: timestamp({ withTimezone: true, mode: 'string' }),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "debts_team_id_fkey"
		}).onDelete("cascade"),
]);

export const period_expense_payments = pgTable("period_expense_payments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	period_expense_id: uuid().notNull(),
	label: text(),
	amount: numeric({ mode: 'number' }).default(0).notNull(),
	due_day: integer(),
	transferred: boolean().default(false).notNull(),
	paid: boolean().default(false).notNull(),
	cleared: boolean().default(false).notNull(),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	pay_now: boolean().default(false).notNull(),
	paid_amount: numeric({ mode: 'number' }).default(0).notNull(),
	session_id: uuid(),
}, (table) => [
	index("idx_period_expense_payments_session").using("btree", table.session_id.asc().nullsLast().op("uuid_ops")),
	index("period_expense_payments_expense_idx").using("btree", table.period_expense_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.period_expense_id],
			foreignColumns: [period_expenses.id],
			name: "period_expense_payments_period_expense_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [budget_sessions.id],
			name: "period_expense_payments_session_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_expense_payments_team_id_fkey"
		}).onDelete("cascade"),
]);

export const budget_sessions = pgTable("budget_sessions", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	period_id: uuid().notNull(),
	seq: integer().notNull(),
	name: text(),
	session_date: date().default(sql`CURRENT_DATE`).notNull(),
	deduction_overrides: jsonb().default({}).notNull(),
	deduction_paid: jsonb().default({}).notNull(),
	deduction_cash: jsonb().default({}).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("idx_budget_sessions_period").using("btree", table.period_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "budget_sessions_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "budget_sessions_team_id_fkey"
		}).onDelete("cascade"),
	unique("budget_sessions_period_id_seq_key").on(table.period_id, table.seq),
]);

export const period_expense_transfers = pgTable("period_expense_transfers", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	period_id: uuid().notNull(),
	from_expense_id: uuid().notNull(),
	to_expense_id: uuid().notNull(),
	amount: numeric({ mode: 'number' }).default(0).notNull(),
	note: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("period_expense_transfers_from_idx").using("btree", table.from_expense_id.asc().nullsLast().op("uuid_ops")),
	index("period_expense_transfers_period_idx").using("btree", table.period_id.asc().nullsLast().op("uuid_ops")),
	index("period_expense_transfers_to_idx").using("btree", table.to_expense_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.from_expense_id],
			foreignColumns: [period_expenses.id],
			name: "period_expense_transfers_from_expense_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_expense_transfers_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_expense_transfers_team_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.to_expense_id],
			foreignColumns: [period_expenses.id],
			name: "period_expense_transfers_to_expense_id_fkey"
		}).onDelete("cascade"),
]);

export const period_manual_income = pgTable("period_manual_income", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	period_id: uuid().notNull(),
	team_id: uuid().notNull(),
	description: text().notNull(),
	amount: numeric({ precision: 10, scale:  2, mode: 'number' }).default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	is_done: boolean().default(false).notNull(),
	exclude_from_reports: boolean().default(false).notNull(),
	session_id: uuid(),
	income_type: text().default('paycheck').notNull(),
	skip_deductions: text().array().default([""]).notNull(),
}, (table) => [
	index("idx_caashflow_period_manual_income_period").using("btree", table.period_id.asc().nullsLast().op("uuid_ops")),
	index("idx_period_manual_income_session").using("btree", table.session_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_manual_income_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [budget_sessions.id],
			name: "period_manual_income_session_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_manual_income_team_id_fkey"
		}).onDelete("cascade"),
	check("period_manual_income_income_type_check", sql`income_type = ANY (ARRAY['paycheck'::text, 'gift'::text, 'refund'::text])`),
]);

export const period_savings_allocations = pgTable("period_savings_allocations", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	period_id: uuid().notNull(),
	team_id: uuid().notNull(),
	savings_goal_id: uuid().notNull(),
	amount: numeric({ mode: 'number' }).default(0).notNull(),
	contributed: numeric({ mode: 'number' }).default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_savings_allocations_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.savings_goal_id],
			foreignColumns: [savings_goals.id],
			name: "period_savings_allocations_savings_goal_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_savings_allocations_team_id_fkey"
		}).onDelete("cascade"),
	unique("period_savings_allocations_period_goal_key").on(table.period_id, table.savings_goal_id),
]);

export const priority_categories = pgTable("priority_categories", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	name: text().notNull(),
	color_key: text().default('blue').notNull(),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "priority_categories_team_id_fkey"
		}).onDelete("cascade"),
]);

export const period_linked_invoices = pgTable("period_linked_invoices", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	period_id: uuid().notNull(),
	invoice_id: uuid().notNull(),
	is_done: boolean().default(false).notNull(),
	session_id: uuid(),
	income_type: text().default('paycheck').notNull(),
	skip_deductions: text().array().default([""]).notNull(),
}, (table) => [
	index("idx_caashflow_period_linked_invoices_period").using("btree", table.period_id.asc().nullsLast().op("uuid_ops")),
	index("idx_period_linked_invoices_session").using("btree", table.session_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.invoice_id],
			foreignColumns: [invoices.id],
			name: "period_linked_invoices_invoice_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_linked_invoices_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [budget_sessions.id],
			name: "period_linked_invoices_session_id_fkey"
		}).onDelete("set null"),
	unique("period_linked_invoices_period_id_invoice_id_key").on(table.period_id, table.invoice_id),
	check("period_linked_invoices_income_type_check", sql`income_type = ANY (ARRAY['paycheck'::text, 'gift'::text, 'refund'::text])`),
]);

export const period_expenses = pgTable("period_expenses", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	period_id: uuid().notNull(),
	team_id: uuid().notNull(),
	base_item_id: uuid(),
	name: text().notNull(),
	default_amount: numeric({ precision: 10, scale:  2, mode: 'number' }).default(0).notNull(),
	due_day: integer(),
	account: text(),
	priority_category: text(),
	frequency: text().default('Monthly').notNull(),
	auto_pay: boolean().default(false).notNull(),
	pay_url: text(),
	notes: text(),
	tags: text().array().default([""]),
	pay_now: boolean().default(false).notNull(),
	transferred: boolean().default(false).notNull(),
	paid: boolean().default(false).notNull(),
	cleared: boolean().default(false).notNull(),
	amount_override: numeric({ precision: 10, scale:  2, mode: 'number' }),
	override_notes: text(),
	paid_amount: numeric({ precision: 12, scale:  2, mode: 'number' }).default(0).notNull(),
	debt_id: uuid(),
	savings_goal_id: uuid(),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	is_split: boolean().default(false).notNull(),
	is_complete: boolean().default(false).notNull(),
	is_overdue: boolean().default(false).notNull(),
	is_cash: boolean().default(false).notNull(),
	track_spending: boolean().default(false).notNull(),
	session_id: uuid(),
	paid_outside: boolean().default(false).notNull(),
	annual_part: smallint(),
	annual_parts: smallint(),
	urgent: boolean().default(false).notNull(),
	late_copy_of: uuid(),
}, (table) => [
	index("idx_caashflow_period_expenses_period").using("btree", table.period_id.asc().nullsLast().op("uuid_ops")),
	index("idx_caashflow_period_expenses_team").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	index("idx_period_expenses_session").using("btree", table.session_id.asc().nullsLast().op("uuid_ops")),
	index("period_expenses_late_copy_of_idx").using("btree", table.late_copy_of.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.base_item_id],
			foreignColumns: [base_budget_items.id],
			name: "period_expenses_base_item_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.debt_id],
			foreignColumns: [debts.id],
			name: "period_expenses_debt_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.late_copy_of],
			foreignColumns: [table.id],
			name: "period_expenses_late_copy_of_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.period_id],
			foreignColumns: [budget_periods.id],
			name: "period_expenses_period_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.savings_goal_id],
			foreignColumns: [savings_goals.id],
			name: "period_expenses_savings_goal_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.session_id],
			foreignColumns: [budget_sessions.id],
			name: "period_expenses_session_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "period_expenses_team_id_fkey"
		}).onDelete("cascade"),
]);

export const savings_goals = pgTable("savings_goals", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	name: text().notNull(),
	goal_type: text().notNull(),
	target_amount: numeric({ precision: 12, scale:  2, mode: 'number' }).notNull(),
	current_amount: numeric({ precision: 12, scale:  2, mode: 'number' }).default(0).notNull(),
	monthly_contribution: numeric({ precision: 12, scale:  2, mode: 'number' }),
	target_date: date(),
	notes: text(),
	is_achieved: boolean().default(false).notNull(),
	achieved_at: timestamp({ withTimezone: true, mode: 'string' }),
	sort_order: integer().default(0).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow(),
}, (table) => [
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "savings_goals_team_id_fkey"
		}).onDelete("cascade"),
	check("savings_goals_goal_type_check", sql`goal_type = ANY (ARRAY['purchase'::text, 'fund'::text])`),
]);

// Apps paired with this family (drizzle/0004). A row starts as a pending pairing code and
// gets token_hash once the other app redeems it. Only hashes are stored.
export const connected_apps = pgTable("connected_apps", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	team_id: uuid().notNull(),
	app: text().notNull(),
	pair_code_hash: text(),
	pair_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	token_hash: text(),
	created_by: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	paired_at: timestamp({ withTimezone: true, mode: 'string' }),
	last_used_at: timestamp({ withTimezone: true, mode: 'string' }),
	revoked_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("connected_apps_team_idx").using("btree", table.team_id.asc().nullsLast().op("uuid_ops")),
	unique("connected_apps_pair_code_hash_key").on(table.pair_code_hash),
	unique("connected_apps_token_hash_key").on(table.token_hash),
	foreignKey({
			columns: [table.team_id],
			foreignColumns: [teams.id],
			name: "connected_apps_team_id_fkey"
		}).onDelete("cascade"),
]);
