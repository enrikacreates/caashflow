import { relations } from "drizzle-orm/relations";
import { teams, settings, savings_goals, savings_goal_adjustments, user, user_profiles, session, account, base_budget_items, bill_payments, period_expenses, team_invites, debts, team_members, accounts, budget_periods, house_rules, budget_requests, invoices, period_account_transfers, budget_sessions, period_adjustments, period_deduction_contributions, period_expense_adjustments, period_expense_payments, period_expense_transfers, period_manual_income, period_savings_allocations, priority_categories, period_linked_invoices } from './schema';

export const settingsRelations = relations(settings, ({one}) => ({
	team: one(teams, {
		fields: [settings.team_id],
		references: [teams.id]
	}),
}));

export const teamsRelations = relations(teams, ({many}) => ({
	settings: many(settings),
	savings_goal_adjustments: many(savings_goal_adjustments),
	bill_payments: many(bill_payments),
	team_invites: many(team_invites),
	base_budget_items: many(base_budget_items),
	team_members: many(team_members),
	accounts: many(accounts),
	budget_periods: many(budget_periods),
	house_rules: many(house_rules),
	budget_requests: many(budget_requests),
	invoices: many(invoices),
	period_account_transfers: many(period_account_transfers),
	period_adjustments: many(period_adjustments),
	period_deduction_contributions: many(period_deduction_contributions),
	period_expense_adjustments: many(period_expense_adjustments),
	debts: many(debts),
	period_expense_payments: many(period_expense_payments),
	budget_sessions: many(budget_sessions),
	period_expense_transfers: many(period_expense_transfers),
	period_manual_incomes: many(period_manual_income),
	period_savings_allocations: many(period_savings_allocations),
	priority_categories: many(priority_categories),
	period_expenses: many(period_expenses),
	savings_goals: many(savings_goals),
}));

export const savings_goal_adjustmentsRelations = relations(savings_goal_adjustments, ({one}) => ({
	savings_goal: one(savings_goals, {
		fields: [savings_goal_adjustments.savings_goal_id],
		references: [savings_goals.id]
	}),
	team: one(teams, {
		fields: [savings_goal_adjustments.team_id],
		references: [teams.id]
	}),
}));

export const savings_goalsRelations = relations(savings_goals, ({one, many}) => ({
	savings_goal_adjustments: many(savings_goal_adjustments),
	base_budget_items: many(base_budget_items),
	period_savings_allocations: many(period_savings_allocations),
	period_expenses: many(period_expenses),
	team: one(teams, {
		fields: [savings_goals.team_id],
		references: [teams.id]
	}),
}));

export const user_profilesRelations = relations(user_profiles, ({one}) => ({
	user: one(user, {
		fields: [user_profiles.user_id],
		references: [user.id]
	}),
}));

export const userRelations = relations(user, ({many}) => ({
	user_profiles: many(user_profiles),
	sessions: many(session),
	accounts: many(account),
	team_invites: many(team_invites),
	team_members: many(team_members),
}));

export const sessionRelations = relations(session, ({one}) => ({
	user: one(user, {
		fields: [session.user_id],
		references: [user.id]
	}),
}));

export const accountRelations = relations(account, ({one}) => ({
	user: one(user, {
		fields: [account.user_id],
		references: [user.id]
	}),
}));

export const bill_paymentsRelations = relations(bill_payments, ({one}) => ({
	base_budget_item: one(base_budget_items, {
		fields: [bill_payments.base_item_id],
		references: [base_budget_items.id]
	}),
	period_expense: one(period_expenses, {
		fields: [bill_payments.expense_id],
		references: [period_expenses.id]
	}),
	team: one(teams, {
		fields: [bill_payments.team_id],
		references: [teams.id]
	}),
}));

export const base_budget_itemsRelations = relations(base_budget_items, ({one, many}) => ({
	bill_payments: many(bill_payments),
	debt: one(debts, {
		fields: [base_budget_items.debt_id],
		references: [debts.id]
	}),
	savings_goal: one(savings_goals, {
		fields: [base_budget_items.savings_goal_id],
		references: [savings_goals.id]
	}),
	team: one(teams, {
		fields: [base_budget_items.team_id],
		references: [teams.id]
	}),
	period_expenses: many(period_expenses),
}));

export const period_expensesRelations = relations(period_expenses, ({one, many}) => ({
	bill_payments: many(bill_payments),
	period_expense_adjustments: many(period_expense_adjustments),
	period_expense_payments: many(period_expense_payments),
	period_expense_transfers_from_expense_id: many(period_expense_transfers, {
		relationName: "period_expense_transfers_from_expense_id_period_expenses_id"
	}),
	period_expense_transfers_to_expense_id: many(period_expense_transfers, {
		relationName: "period_expense_transfers_to_expense_id_period_expenses_id"
	}),
	base_budget_item: one(base_budget_items, {
		fields: [period_expenses.base_item_id],
		references: [base_budget_items.id]
	}),
	debt: one(debts, {
		fields: [period_expenses.debt_id],
		references: [debts.id]
	}),
	period_expense: one(period_expenses, {
		fields: [period_expenses.late_copy_of],
		references: [period_expenses.id],
		relationName: "period_expenses_late_copy_of_period_expenses_id"
	}),
	period_expenses: many(period_expenses, {
		relationName: "period_expenses_late_copy_of_period_expenses_id"
	}),
	budget_period: one(budget_periods, {
		fields: [period_expenses.period_id],
		references: [budget_periods.id]
	}),
	savings_goal: one(savings_goals, {
		fields: [period_expenses.savings_goal_id],
		references: [savings_goals.id]
	}),
	budget_session: one(budget_sessions, {
		fields: [period_expenses.session_id],
		references: [budget_sessions.id]
	}),
	team: one(teams, {
		fields: [period_expenses.team_id],
		references: [teams.id]
	}),
}));

export const team_invitesRelations = relations(team_invites, ({one}) => ({
	team: one(teams, {
		fields: [team_invites.team_id],
		references: [teams.id]
	}),
	user: one(user, {
		fields: [team_invites.invited_by],
		references: [user.id]
	}),
}));

export const debtsRelations = relations(debts, ({one, many}) => ({
	base_budget_items: many(base_budget_items),
	team: one(teams, {
		fields: [debts.team_id],
		references: [teams.id]
	}),
	period_expenses: many(period_expenses),
}));

export const team_membersRelations = relations(team_members, ({one}) => ({
	team: one(teams, {
		fields: [team_members.team_id],
		references: [teams.id]
	}),
	user: one(user, {
		fields: [team_members.user_id],
		references: [user.id]
	}),
}));

export const accountsRelations = relations(accounts, ({one}) => ({
	team: one(teams, {
		fields: [accounts.team_id],
		references: [teams.id]
	}),
}));

export const budget_periodsRelations = relations(budget_periods, ({one, many}) => ({
	team: one(teams, {
		fields: [budget_periods.team_id],
		references: [teams.id]
	}),
	period_account_transfers: many(period_account_transfers),
	period_adjustments: many(period_adjustments),
	period_deduction_contributions: many(period_deduction_contributions),
	budget_sessions: many(budget_sessions),
	period_expense_transfers: many(period_expense_transfers),
	period_manual_incomes: many(period_manual_income),
	period_savings_allocations: many(period_savings_allocations),
	period_linked_invoices: many(period_linked_invoices),
	period_expenses: many(period_expenses),
}));

export const house_rulesRelations = relations(house_rules, ({one}) => ({
	team: one(teams, {
		fields: [house_rules.team_id],
		references: [teams.id]
	}),
}));

export const budget_requestsRelations = relations(budget_requests, ({one}) => ({
	team: one(teams, {
		fields: [budget_requests.team_id],
		references: [teams.id]
	}),
}));

export const invoicesRelations = relations(invoices, ({one, many}) => ({
	team: one(teams, {
		fields: [invoices.team_id],
		references: [teams.id]
	}),
	period_linked_invoices: many(period_linked_invoices),
}));

export const period_account_transfersRelations = relations(period_account_transfers, ({one}) => ({
	budget_period: one(budget_periods, {
		fields: [period_account_transfers.period_id],
		references: [budget_periods.id]
	}),
	budget_session: one(budget_sessions, {
		fields: [period_account_transfers.session_id],
		references: [budget_sessions.id]
	}),
	team: one(teams, {
		fields: [period_account_transfers.team_id],
		references: [teams.id]
	}),
}));

export const budget_sessionsRelations = relations(budget_sessions, ({one, many}) => ({
	period_account_transfers: many(period_account_transfers),
	period_adjustments: many(period_adjustments),
	period_deduction_contributions: many(period_deduction_contributions),
	period_expense_payments: many(period_expense_payments),
	budget_period: one(budget_periods, {
		fields: [budget_sessions.period_id],
		references: [budget_periods.id]
	}),
	team: one(teams, {
		fields: [budget_sessions.team_id],
		references: [teams.id]
	}),
	period_manual_incomes: many(period_manual_income),
	period_linked_invoices: many(period_linked_invoices),
	period_expenses: many(period_expenses),
}));

export const period_adjustmentsRelations = relations(period_adjustments, ({one}) => ({
	budget_period: one(budget_periods, {
		fields: [period_adjustments.period_id],
		references: [budget_periods.id]
	}),
	budget_session: one(budget_sessions, {
		fields: [period_adjustments.session_id],
		references: [budget_sessions.id]
	}),
	team: one(teams, {
		fields: [period_adjustments.team_id],
		references: [teams.id]
	}),
}));

export const period_deduction_contributionsRelations = relations(period_deduction_contributions, ({one}) => ({
	budget_period: one(budget_periods, {
		fields: [period_deduction_contributions.period_id],
		references: [budget_periods.id]
	}),
	budget_session: one(budget_sessions, {
		fields: [period_deduction_contributions.session_id],
		references: [budget_sessions.id]
	}),
	team: one(teams, {
		fields: [period_deduction_contributions.team_id],
		references: [teams.id]
	}),
}));

export const period_expense_adjustmentsRelations = relations(period_expense_adjustments, ({one}) => ({
	period_expense: one(period_expenses, {
		fields: [period_expense_adjustments.period_expense_id],
		references: [period_expenses.id]
	}),
	period_expense_payment: one(period_expense_payments, {
		fields: [period_expense_adjustments.period_expense_payment_id],
		references: [period_expense_payments.id]
	}),
	team: one(teams, {
		fields: [period_expense_adjustments.team_id],
		references: [teams.id]
	}),
}));

export const period_expense_paymentsRelations = relations(period_expense_payments, ({one, many}) => ({
	period_expense_adjustments: many(period_expense_adjustments),
	period_expense: one(period_expenses, {
		fields: [period_expense_payments.period_expense_id],
		references: [period_expenses.id]
	}),
	budget_session: one(budget_sessions, {
		fields: [period_expense_payments.session_id],
		references: [budget_sessions.id]
	}),
	team: one(teams, {
		fields: [period_expense_payments.team_id],
		references: [teams.id]
	}),
}));

export const period_expense_transfersRelations = relations(period_expense_transfers, ({one}) => ({
	period_expense_from_expense_id: one(period_expenses, {
		fields: [period_expense_transfers.from_expense_id],
		references: [period_expenses.id],
		relationName: "period_expense_transfers_from_expense_id_period_expenses_id"
	}),
	budget_period: one(budget_periods, {
		fields: [period_expense_transfers.period_id],
		references: [budget_periods.id]
	}),
	team: one(teams, {
		fields: [period_expense_transfers.team_id],
		references: [teams.id]
	}),
	period_expense_to_expense_id: one(period_expenses, {
		fields: [period_expense_transfers.to_expense_id],
		references: [period_expenses.id],
		relationName: "period_expense_transfers_to_expense_id_period_expenses_id"
	}),
}));

export const period_manual_incomeRelations = relations(period_manual_income, ({one}) => ({
	budget_period: one(budget_periods, {
		fields: [period_manual_income.period_id],
		references: [budget_periods.id]
	}),
	budget_session: one(budget_sessions, {
		fields: [period_manual_income.session_id],
		references: [budget_sessions.id]
	}),
	team: one(teams, {
		fields: [period_manual_income.team_id],
		references: [teams.id]
	}),
}));

export const period_savings_allocationsRelations = relations(period_savings_allocations, ({one}) => ({
	budget_period: one(budget_periods, {
		fields: [period_savings_allocations.period_id],
		references: [budget_periods.id]
	}),
	savings_goal: one(savings_goals, {
		fields: [period_savings_allocations.savings_goal_id],
		references: [savings_goals.id]
	}),
	team: one(teams, {
		fields: [period_savings_allocations.team_id],
		references: [teams.id]
	}),
}));

export const priority_categoriesRelations = relations(priority_categories, ({one}) => ({
	team: one(teams, {
		fields: [priority_categories.team_id],
		references: [teams.id]
	}),
}));

export const period_linked_invoicesRelations = relations(period_linked_invoices, ({one}) => ({
	invoice: one(invoices, {
		fields: [period_linked_invoices.invoice_id],
		references: [invoices.id]
	}),
	budget_period: one(budget_periods, {
		fields: [period_linked_invoices.period_id],
		references: [budget_periods.id]
	}),
	budget_session: one(budget_sessions, {
		fields: [period_linked_invoices.session_id],
		references: [budget_sessions.id]
	}),
}));