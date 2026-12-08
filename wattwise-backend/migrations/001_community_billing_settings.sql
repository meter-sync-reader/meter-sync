CREATE TABLE IF NOT EXISTS public.community_billing_settings (
    community_id UUID PRIMARY KEY,
    unit_rate NUMERIC(10, 2) NOT NULL CHECK (unit_rate >= 0),
    fixed_charge NUMERIC(10, 2) NOT NULL CHECK (fixed_charge >= 0),
    other_charges NUMERIC(10, 2) NOT NULL CHECK (other_charges >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
