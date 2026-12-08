-- Caashflow's own database (Neon). Baseline built from the Supabase caashflow schema on
-- 2026-12-08: the same tables and session triggers, minus Supabase-only parts (row security
-- policies and helpers that read Supabase's auth.uid()). The app checks the team on every
-- query instead. Sign-in tables are Better Auth's.

-- Function bodies refer to tables created further down
SET check_function_bodies = false;

-- ── Sign-in (Better Auth core schema) ──────────────────────────────────────
CREATE TABLE public."user" (
    id text PRIMARY KEY,
    name text NOT NULL,
    email text NOT NULL UNIQUE,
    email_verified boolean NOT NULL DEFAULT false,
    image text,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE public.session (
    id text PRIMARY KEY,
    expires_at timestamp NOT NULL,
    token text NOT NULL UNIQUE,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now(),
    ip_address text,
    user_agent text,
    user_id text NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE
);
CREATE INDEX session_user_id_idx ON public.session (user_id);
CREATE TABLE public.account (
    id text PRIMARY KEY,
    account_id text NOT NULL,
    provider_id text NOT NULL,
    user_id text NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
    access_token text,
    refresh_token text,
    id_token text,
    access_token_expires_at timestamp,
    refresh_token_expires_at timestamp,
    scope text,
    password text,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX account_user_id_idx ON public.account (user_id);
CREATE TABLE public.verification (
    id text PRIMARY KEY,
    identifier text NOT NULL,
    value text NOT NULL,
    expires_at timestamp NOT NULL,
    created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX verification_identifier_idx ON public.verification (identifier);

-- ── The family (was public.teams / team_members / team_invites, shared across apps) ──
CREATE TABLE public.teams (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL DEFAULT 'My Family',
    slug text UNIQUE,
    avatar_url text,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);
-- user_id is empty until that person signs up: a migrated or invited member waits here by
-- email and is linked the first time they sign in with it.
CREATE TABLE public.team_members (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
    user_id text REFERENCES public."user"(id) ON DELETE CASCADE,
    role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
    access text NOT NULL DEFAULT 'full' CHECK (access IN ('full', 'read')),
    email text,
    display_name text,
    avatar_url text,
    -- The person's user id on Supabase, kept only to relink their profile on first sign-in
    legacy_user_id text,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    UNIQUE (team_id, user_id)
);
CREATE INDEX team_members_user_id_idx ON public.team_members (user_id);
CREATE INDEX team_members_email_idx ON public.team_members (lower(email));
CREATE TABLE public.team_invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
    token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    invited_by text REFERENCES public."user"(id) ON DELETE SET NULL,
    invited_email text,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'expired')),
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    expires_at timestamp with time zone NOT NULL DEFAULT (now() + interval '7 days')
);

-- ── Caashflow ───────────────────────────────────────────────────────────────
CREATE FUNCTION public.create_first_session() RETURNS trigger
    LANGUAGE plpgsql 
    SET search_path TO 'public'
    AS $$
BEGIN
  INSERT INTO public.budget_sessions (team_id, period_id, seq, session_date)
  VALUES (NEW.team_id, NEW.id, 1, current_date);
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.current_session_id(p_period_id uuid) RETURNS uuid
    LANGUAGE sql STABLE 
    SET search_path TO 'public'
    AS $$
  SELECT id FROM public.budget_sessions WHERE period_id = p_period_id ORDER BY seq DESC LIMIT 1
$$;

CREATE FUNCTION public.expense_session_on_pay() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.pay_now AND NEW.session_id IS NULL THEN
    NEW.session_id := public.current_session_id(NEW.period_id);
  ELSIF NOT NEW.pay_now AND NOT NEW.paid AND NOT NEW.cleared AND NOT NEW.is_complete
        AND NOT NEW.is_split THEN
    NEW.session_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.payment_session_on_pay() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.pay_now AND NEW.session_id IS NULL THEN
    NEW.session_id := public.current_session_id(
      (SELECT period_id FROM public.period_expenses WHERE id = NEW.period_expense_id));
  ELSIF NOT NEW.pay_now AND NOT NEW.paid AND NOT NEW.cleared THEN
    NEW.session_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE public.accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.base_budget_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    name text NOT NULL,
    default_amount numeric(10,2) DEFAULT 0 NOT NULL,
    due_day integer,
    account text,
    priority_category text,
    frequency text DEFAULT 'Monthly'::text NOT NULL,
    auto_pay boolean DEFAULT false NOT NULL,
    pay_url text,
    notes text,
    tags text[] DEFAULT '{}'::text[],
    sort_order integer DEFAULT 0 NOT NULL,
    debt_id uuid,
    savings_goal_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    track_spending boolean DEFAULT false NOT NULL,
    due_month smallint,
    remind_months smallint,
    split_months smallint,
    archived_at timestamp with time zone,
    CONSTRAINT base_budget_items_due_day_check CHECK (((due_day IS NULL) OR ((due_day >= 1) AND (due_day <= 31)))),
    CONSTRAINT base_budget_items_due_month_check CHECK (((due_month >= 1) AND (due_month <= 12))),
    CONSTRAINT base_budget_items_frequency_check CHECK ((frequency = ANY (ARRAY['Monthly'::text, 'Weekly'::text, 'Annually'::text, 'One-Time'::text]))),
    CONSTRAINT base_budget_items_remind_months_check CHECK (((remind_months >= 0) AND (remind_months <= 11))),
    CONSTRAINT base_budget_items_split_months_check CHECK (((split_months >= 2) AND (split_months <= 12)))
);

CREATE TABLE public.bill_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    expense_id uuid,
    base_item_id uuid,
    name text NOT NULL,
    amount numeric NOT NULL,
    account text,
    paid_on date NOT NULL,
    for_month date,
    note text,
    prior_amount_override numeric,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.budget_periods (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    period_name text NOT NULL,
    income_amount numeric(10,2) DEFAULT 0 NOT NULL,
    deduction_overrides jsonb DEFAULT '{}'::jsonb,
    period_month date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    completed_at timestamp with time zone,
    deduction_paid jsonb DEFAULT '{}'::jsonb NOT NULL,
    deduction_cash jsonb DEFAULT '{}'::jsonb NOT NULL,
    kind text DEFAULT 'monthly'::text NOT NULL,
    apply_deductions boolean DEFAULT false NOT NULL,
    CONSTRAINT budget_periods_kind_check CHECK ((kind = ANY (ARRAY['monthly'::text, 'event'::text]))),
    CONSTRAINT budget_periods_status_check CHECK ((status = ANY (ARRAY['active'::text, 'complete'::text])))
);

COMMENT ON COLUMN public.budget_periods.apply_deductions IS 'Event budgets only: when true, run tithe/savings/tax/profit/giving deductions and account transfers just like a monthly budget. Monthly budgets always deduct regardless of this flag.';

CREATE TABLE public.budget_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    name text NOT NULL,
    amount numeric(10,2) DEFAULT 0 NOT NULL,
    priority_category text DEFAULT 'P7: UpNext'::text,
    status text DEFAULT 'requested'::text NOT NULL,
    tags text[] DEFAULT '{}'::text[],
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    requested_for text,
    image_url text,
    url text,
    CONSTRAINT budget_requests_status_check CHECK ((status = ANY (ARRAY['requested'::text, 'approved'::text, 'purchased'::text, 'obtained'::text])))
);

CREATE TABLE public.budget_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    period_id uuid NOT NULL,
    seq integer NOT NULL,
    name text,
    session_date date DEFAULT CURRENT_DATE NOT NULL,
    deduction_overrides jsonb DEFAULT '{}'::jsonb NOT NULL,
    deduction_paid jsonb DEFAULT '{}'::jsonb NOT NULL,
    deduction_cash jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.debts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    name text NOT NULL,
    original_balance numeric(12,2) NOT NULL,
    current_balance numeric(12,2) NOT NULL,
    interest_rate numeric(5,2),
    minimum_payment numeric(12,2),
    due_day integer,
    notes text,
    is_paid_off boolean DEFAULT false NOT NULL,
    paid_off_at timestamp with time zone,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.house_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    text text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT house_rules_text_check CHECK ((length(TRIM(BOTH FROM text)) > 0))
);

CREATE TABLE public.invoices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    client_name text NOT NULL,
    project_name text,
    amount numeric(10,2) DEFAULT 0 NOT NULL,
    status text DEFAULT 'projected'::text NOT NULL,
    projected_date date,
    actual_received_date date,
    month text,
    budgeted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invoices_status_check CHECK ((status = ANY (ARRAY['projected'::text, 'sent'::text, 'received'::text])))
);

CREATE TABLE public.period_account_transfers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    period_id uuid NOT NULL,
    team_id uuid NOT NULL,
    account_name text NOT NULL,
    transferred boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    cash_done boolean DEFAULT false NOT NULL,
    session_id uuid
);

CREATE TABLE public.period_adjustments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    period_id uuid NOT NULL,
    amount numeric DEFAULT 0 NOT NULL,
    note text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    session_id uuid
);

CREATE TABLE public.period_deduction_contributions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    period_id uuid NOT NULL,
    source_kind text NOT NULL,
    source_id uuid NOT NULL,
    source_label text,
    income_amount numeric DEFAULT 0 NOT NULL,
    tithe numeric DEFAULT 0 NOT NULL,
    savings numeric DEFAULT 0 NOT NULL,
    tax numeric DEFAULT 0 NOT NULL,
    profit numeric DEFAULT 0 NOT NULL,
    fun_money numeric DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    session_id uuid,
    CONSTRAINT period_deduction_contributions_source_kind_check CHECK ((source_kind = ANY (ARRAY['manual'::text, 'invoice'::text])))
);

CREATE TABLE public.period_expense_adjustments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    period_expense_id uuid NOT NULL,
    amount numeric DEFAULT 0 NOT NULL,
    note text,
    image_url text,
    spent_at timestamp with time zone DEFAULT now() NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    period_expense_payment_id uuid
);

CREATE TABLE public.period_expense_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    period_expense_id uuid NOT NULL,
    label text,
    amount numeric DEFAULT 0 NOT NULL,
    due_day integer,
    transferred boolean DEFAULT false NOT NULL,
    paid boolean DEFAULT false NOT NULL,
    cleared boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    pay_now boolean DEFAULT false NOT NULL,
    paid_amount numeric DEFAULT 0 NOT NULL,
    session_id uuid
);

CREATE TABLE public.period_expense_transfers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    period_id uuid NOT NULL,
    from_expense_id uuid NOT NULL,
    to_expense_id uuid NOT NULL,
    amount numeric DEFAULT 0 NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.period_expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    period_id uuid NOT NULL,
    team_id uuid NOT NULL,
    base_item_id uuid,
    name text NOT NULL,
    default_amount numeric(10,2) DEFAULT 0 NOT NULL,
    due_day integer,
    account text,
    priority_category text,
    frequency text DEFAULT 'Monthly'::text NOT NULL,
    auto_pay boolean DEFAULT false NOT NULL,
    pay_url text,
    notes text,
    tags text[] DEFAULT '{}'::text[],
    pay_now boolean DEFAULT false NOT NULL,
    transferred boolean DEFAULT false NOT NULL,
    paid boolean DEFAULT false NOT NULL,
    cleared boolean DEFAULT false NOT NULL,
    amount_override numeric(10,2),
    override_notes text,
    paid_amount numeric(12,2) DEFAULT 0 NOT NULL,
    debt_id uuid,
    savings_goal_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_split boolean DEFAULT false NOT NULL,
    is_complete boolean DEFAULT false NOT NULL,
    is_overdue boolean DEFAULT false NOT NULL,
    is_cash boolean DEFAULT false NOT NULL,
    track_spending boolean DEFAULT false NOT NULL,
    session_id uuid,
    paid_outside boolean DEFAULT false NOT NULL,
    annual_part smallint,
    annual_parts smallint,
    urgent boolean DEFAULT false NOT NULL,
    late_copy_of uuid
);

CREATE TABLE public.period_linked_invoices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    period_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    is_done boolean DEFAULT false NOT NULL,
    session_id uuid,
    income_type text DEFAULT 'paycheck'::text NOT NULL,
    skip_deductions text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT period_linked_invoices_income_type_check CHECK ((income_type = ANY (ARRAY['paycheck'::text, 'gift'::text, 'refund'::text])))
);

CREATE TABLE public.period_manual_income (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    period_id uuid NOT NULL,
    team_id uuid NOT NULL,
    description text NOT NULL,
    amount numeric(10,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_done boolean DEFAULT false NOT NULL,
    exclude_from_reports boolean DEFAULT false NOT NULL,
    session_id uuid,
    income_type text DEFAULT 'paycheck'::text NOT NULL,
    skip_deductions text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT period_manual_income_income_type_check CHECK ((income_type = ANY (ARRAY['paycheck'::text, 'gift'::text, 'refund'::text])))
);

CREATE TABLE public.period_savings_allocations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    period_id uuid NOT NULL,
    team_id uuid NOT NULL,
    savings_goal_id uuid NOT NULL,
    amount numeric DEFAULT 0 NOT NULL,
    contributed numeric DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.priority_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    name text NOT NULL,
    color_key text DEFAULT 'blue'::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

CREATE TABLE public.savings_goal_adjustments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    savings_goal_id uuid NOT NULL,
    amount numeric DEFAULT 0 NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.savings_goals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    name text NOT NULL,
    goal_type text NOT NULL,
    target_amount numeric(12,2) NOT NULL,
    current_amount numeric(12,2) DEFAULT 0 NOT NULL,
    monthly_contribution numeric(12,2),
    target_date date,
    notes text,
    is_achieved boolean DEFAULT false NOT NULL,
    achieved_at timestamp with time zone,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT savings_goals_goal_type_check CHECK ((goal_type = ANY (ARRAY['purchase'::text, 'fund'::text])))
);

CREATE TABLE public.settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    tithe_percentage numeric(5,2) DEFAULT 10 NOT NULL,
    savings_percentage numeric(5,2) DEFAULT 2 NOT NULL,
    tax_percentage numeric(5,2) DEFAULT 25 NOT NULL,
    profit_percentage numeric(5,2) DEFAULT 10 NOT NULL,
    fun_money_percentage numeric(5,2) DEFAULT 2 NOT NULL,
    monthly_income_goal numeric,
    monthly_expense_goal numeric,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tithe_account text,
    savings_account text,
    tax_account text,
    profit_account text,
    fun_money_account text,
    income_month_answers jsonb DEFAULT '{}'::jsonb NOT NULL,
    house_rules_seeded boolean DEFAULT false NOT NULL
);

COMMENT ON COLUMN public.settings.income_month_answers IS 'Answers for finished months with no income, keyed YYYY-MM: not_tracked (left out of the stability score) or no_earnings (counts as $0).';

CREATE TABLE public.user_profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    display_name text,
    avatar_url text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.base_budget_items
    ADD CONSTRAINT base_budget_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.bill_payments
    ADD CONSTRAINT bill_payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.budget_periods
    ADD CONSTRAINT budget_periods_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.budget_requests
    ADD CONSTRAINT budget_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.budget_sessions
    ADD CONSTRAINT budget_sessions_period_id_seq_key UNIQUE (period_id, seq);

ALTER TABLE ONLY public.budget_sessions
    ADD CONSTRAINT budget_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.house_rules
    ADD CONSTRAINT house_rules_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_account_transfers
    ADD CONSTRAINT period_account_transfers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_account_transfers
    ADD CONSTRAINT period_account_transfers_session_account_key UNIQUE (session_id, account_name);

ALTER TABLE ONLY public.period_adjustments
    ADD CONSTRAINT period_adjustments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_deduction_contributions
    ADD CONSTRAINT period_deduction_contributions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_expense_adjustments
    ADD CONSTRAINT period_expense_adjustments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_expense_payments
    ADD CONSTRAINT period_expense_payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_expense_transfers
    ADD CONSTRAINT period_expense_transfers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_linked_invoices
    ADD CONSTRAINT period_linked_invoices_period_id_invoice_id_key UNIQUE (period_id, invoice_id);

ALTER TABLE ONLY public.period_linked_invoices
    ADD CONSTRAINT period_linked_invoices_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_manual_income
    ADD CONSTRAINT period_manual_income_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.period_savings_allocations
    ADD CONSTRAINT period_savings_allocations_period_goal_key UNIQUE (period_id, savings_goal_id);

ALTER TABLE ONLY public.period_savings_allocations
    ADD CONSTRAINT period_savings_allocations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.priority_categories
    ADD CONSTRAINT priority_categories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.savings_goal_adjustments
    ADD CONSTRAINT savings_goal_adjustments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.savings_goals
    ADD CONSTRAINT savings_goals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_team_id_key UNIQUE (team_id);

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_user_id_key UNIQUE (user_id);

CREATE UNIQUE INDEX bill_payments_one_per_line ON public.bill_payments USING btree (expense_id) WHERE (expense_id IS NOT NULL);

CREATE UNIQUE INDEX bill_payments_one_per_month ON public.bill_payments USING btree (base_item_id, for_month) WHERE (expense_id IS NULL);

CREATE INDEX budget_periods_kind_idx ON public.budget_periods USING btree (team_id, kind);

CREATE INDEX idx_bill_payments_team ON public.bill_payments USING btree (team_id);

CREATE INDEX idx_budget_sessions_period ON public.budget_sessions USING btree (period_id);

CREATE INDEX idx_caashflow_base_budget_items_team ON public.base_budget_items USING btree (team_id);

CREATE INDEX idx_caashflow_budget_periods_team ON public.budget_periods USING btree (team_id);

CREATE INDEX idx_caashflow_budget_requests_team ON public.budget_requests USING btree (team_id);

CREATE INDEX idx_caashflow_invoices_team ON public.invoices USING btree (team_id);

CREATE INDEX idx_caashflow_period_expenses_period ON public.period_expenses USING btree (period_id);

CREATE INDEX idx_caashflow_period_expenses_team ON public.period_expenses USING btree (team_id);

CREATE INDEX idx_caashflow_period_linked_invoices_period ON public.period_linked_invoices USING btree (period_id);

CREATE INDEX idx_caashflow_period_manual_income_period ON public.period_manual_income USING btree (period_id);

CREATE INDEX idx_house_rules_team ON public.house_rules USING btree (team_id, sort_order);

CREATE INDEX idx_period_adjustments_session ON public.period_adjustments USING btree (session_id);

CREATE INDEX idx_period_expense_payments_session ON public.period_expense_payments USING btree (session_id);

CREATE INDEX idx_period_expenses_session ON public.period_expenses USING btree (session_id);

CREATE INDEX idx_period_linked_invoices_session ON public.period_linked_invoices USING btree (session_id);

CREATE INDEX idx_period_manual_income_session ON public.period_manual_income USING btree (session_id);

CREATE INDEX period_adjustments_period_idx ON public.period_adjustments USING btree (period_id);

CREATE INDEX period_deduction_contributions_period_idx ON public.period_deduction_contributions USING btree (period_id);

CREATE UNIQUE INDEX period_deduction_contributions_source_uidx ON public.period_deduction_contributions USING btree (period_id, source_kind, source_id);

CREATE INDEX period_expense_adjustments_expense_idx ON public.period_expense_adjustments USING btree (period_expense_id);

CREATE INDEX period_expense_adjustments_payment_idx ON public.period_expense_adjustments USING btree (period_expense_payment_id);

CREATE INDEX period_expense_adjustments_team_idx ON public.period_expense_adjustments USING btree (team_id);

CREATE INDEX period_expense_payments_expense_idx ON public.period_expense_payments USING btree (period_expense_id);

CREATE INDEX period_expense_transfers_from_idx ON public.period_expense_transfers USING btree (from_expense_id);

CREATE INDEX period_expense_transfers_period_idx ON public.period_expense_transfers USING btree (period_id);

CREATE INDEX period_expense_transfers_to_idx ON public.period_expense_transfers USING btree (to_expense_id);

CREATE INDEX period_expenses_late_copy_of_idx ON public.period_expenses USING btree (late_copy_of);

CREATE INDEX savings_goal_adjustments_goal_idx ON public.savings_goal_adjustments USING btree (savings_goal_id);

CREATE TRIGGER budget_periods_first_session AFTER INSERT ON public.budget_periods FOR EACH ROW EXECUTE FUNCTION public.create_first_session();

CREATE TRIGGER period_expense_payments_session_on_pay BEFORE INSERT OR UPDATE OF pay_now, paid, cleared ON public.period_expense_payments FOR EACH ROW EXECUTE FUNCTION public.payment_session_on_pay();

CREATE TRIGGER period_expenses_session_on_pay BEFORE INSERT OR UPDATE OF pay_now, paid, cleared, is_complete ON public.period_expenses FOR EACH ROW EXECUTE FUNCTION public.expense_session_on_pay();

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.base_budget_items
    ADD CONSTRAINT base_budget_items_debt_id_fkey FOREIGN KEY (debt_id) REFERENCES public.debts(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.base_budget_items
    ADD CONSTRAINT base_budget_items_savings_goal_id_fkey FOREIGN KEY (savings_goal_id) REFERENCES public.savings_goals(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.base_budget_items
    ADD CONSTRAINT base_budget_items_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.bill_payments
    ADD CONSTRAINT bill_payments_base_item_id_fkey FOREIGN KEY (base_item_id) REFERENCES public.base_budget_items(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.bill_payments
    ADD CONSTRAINT bill_payments_expense_id_fkey FOREIGN KEY (expense_id) REFERENCES public.period_expenses(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.bill_payments
    ADD CONSTRAINT bill_payments_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.budget_periods
    ADD CONSTRAINT budget_periods_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.budget_requests
    ADD CONSTRAINT budget_requests_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.budget_sessions
    ADD CONSTRAINT budget_sessions_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.budget_sessions
    ADD CONSTRAINT budget_sessions_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.debts
    ADD CONSTRAINT debts_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.house_rules
    ADD CONSTRAINT house_rules_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_account_transfers
    ADD CONSTRAINT period_account_transfers_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_account_transfers
    ADD CONSTRAINT period_account_transfers_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.budget_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_account_transfers
    ADD CONSTRAINT period_account_transfers_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_adjustments
    ADD CONSTRAINT period_adjustments_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_adjustments
    ADD CONSTRAINT period_adjustments_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.budget_sessions(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_adjustments
    ADD CONSTRAINT period_adjustments_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_deduction_contributions
    ADD CONSTRAINT period_deduction_contributions_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_deduction_contributions
    ADD CONSTRAINT period_deduction_contributions_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.budget_sessions(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_deduction_contributions
    ADD CONSTRAINT period_deduction_contributions_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_adjustments
    ADD CONSTRAINT period_expense_adjustments_period_expense_id_fkey FOREIGN KEY (period_expense_id) REFERENCES public.period_expenses(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_adjustments
    ADD CONSTRAINT period_expense_adjustments_period_expense_payment_id_fkey FOREIGN KEY (period_expense_payment_id) REFERENCES public.period_expense_payments(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_adjustments
    ADD CONSTRAINT period_expense_adjustments_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_payments
    ADD CONSTRAINT period_expense_payments_period_expense_id_fkey FOREIGN KEY (period_expense_id) REFERENCES public.period_expenses(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_payments
    ADD CONSTRAINT period_expense_payments_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.budget_sessions(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_expense_payments
    ADD CONSTRAINT period_expense_payments_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_transfers
    ADD CONSTRAINT period_expense_transfers_from_expense_id_fkey FOREIGN KEY (from_expense_id) REFERENCES public.period_expenses(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_transfers
    ADD CONSTRAINT period_expense_transfers_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_transfers
    ADD CONSTRAINT period_expense_transfers_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expense_transfers
    ADD CONSTRAINT period_expense_transfers_to_expense_id_fkey FOREIGN KEY (to_expense_id) REFERENCES public.period_expenses(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_base_item_id_fkey FOREIGN KEY (base_item_id) REFERENCES public.base_budget_items(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_debt_id_fkey FOREIGN KEY (debt_id) REFERENCES public.debts(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_late_copy_of_fkey FOREIGN KEY (late_copy_of) REFERENCES public.period_expenses(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_savings_goal_id_fkey FOREIGN KEY (savings_goal_id) REFERENCES public.savings_goals(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.budget_sessions(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_expenses
    ADD CONSTRAINT period_expenses_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_linked_invoices
    ADD CONSTRAINT period_linked_invoices_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES public.invoices(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_linked_invoices
    ADD CONSTRAINT period_linked_invoices_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_linked_invoices
    ADD CONSTRAINT period_linked_invoices_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.budget_sessions(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_manual_income
    ADD CONSTRAINT period_manual_income_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_manual_income
    ADD CONSTRAINT period_manual_income_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.budget_sessions(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.period_manual_income
    ADD CONSTRAINT period_manual_income_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_savings_allocations
    ADD CONSTRAINT period_savings_allocations_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.budget_periods(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_savings_allocations
    ADD CONSTRAINT period_savings_allocations_savings_goal_id_fkey FOREIGN KEY (savings_goal_id) REFERENCES public.savings_goals(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.period_savings_allocations
    ADD CONSTRAINT period_savings_allocations_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.priority_categories
    ADD CONSTRAINT priority_categories_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.savings_goal_adjustments
    ADD CONSTRAINT savings_goal_adjustments_savings_goal_id_fkey FOREIGN KEY (savings_goal_id) REFERENCES public.savings_goals(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.savings_goal_adjustments
    ADD CONSTRAINT savings_goal_adjustments_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.savings_goals
    ADD CONSTRAINT savings_goals_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.user_profiles
    ADD CONSTRAINT user_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;
