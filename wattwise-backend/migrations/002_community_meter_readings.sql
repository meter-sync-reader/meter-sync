CREATE TABLE IF NOT EXISTS public.community_meter_readings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    community_id UUID NOT NULL,
    sync_id UUID NOT NULL,
    apartment_label VARCHAR(150) NOT NULL,
    reading_value NUMERIC(18, 6) NOT NULL CHECK (reading_value >= 0),
    captured_at TIMESTAMPTZ NOT NULL,
    photo_data TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (community_id, sync_id)
);

CREATE INDEX IF NOT EXISTS community_meter_readings_community_captured_idx
    ON public.community_meter_readings (community_id, captured_at DESC);
