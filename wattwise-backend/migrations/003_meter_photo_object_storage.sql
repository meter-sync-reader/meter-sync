ALTER TABLE public.community_meter_readings
    ADD COLUMN IF NOT EXISTS photo_key TEXT;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'community_meter_readings'
          AND column_name = 'photo_data'
    ) THEN
        UPDATE public.community_meter_readings
        SET photo_key = photo_data
        WHERE photo_key IS NULL AND photo_data IS NOT NULL;
    END IF;
END
$$;
