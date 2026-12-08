BEGIN;

INSERT INTO public.billing_cycles
    (community_id, billing_month, start_date, end_date, status)
SELECT DISTINCT
    community_id,
    date_trunc('month', captured_at AT TIME ZONE 'UTC')::date,
    date_trunc('month', captured_at AT TIME ZONE 'UTC')::date,
    (date_trunc('month', captured_at AT TIME ZONE 'UTC') + INTERVAL '1 month - 1 day')::date,
    'OPEN'
FROM public.community_meter_readings
ON CONFLICT (community_id, billing_month) DO NOTHING;

WITH mapped AS (
    SELECT
        legacy.community_id,
        legacy.sync_id,
        legacy.reading_value,
        legacy.captured_at,
        legacy.photo_key,
        apartment.id AS apartment_id,
        cycle.id AS billing_cycle_id,
        cycle.billing_month,
        ROW_NUMBER() OVER (
            PARTITION BY legacy.community_id, apartment.id, cycle.id
            ORDER BY legacy.captured_at DESC, legacy.sync_id DESC
        ) AS apartment_cycle_rank
    FROM public.community_meter_readings legacy
    JOIN public.apartments apartment
      ON apartment.community_id = legacy.community_id
     AND apartment.is_active = TRUE
    JOIN public.blocks block
      ON block.id = apartment.block_id
     AND block.community_id = apartment.community_id
     AND UPPER(
            regexp_replace(block.name, '^block\s+', '', 'i')
            || '-' || apartment.flat_number
         ) = UPPER(legacy.apartment_label)
    JOIN public.billing_cycles cycle
      ON cycle.community_id = legacy.community_id
     AND cycle.billing_month =
            date_trunc('month', legacy.captured_at AT TIME ZONE 'UTC')::date
),
latest_per_cycle AS (
    SELECT *
    FROM mapped
    WHERE apartment_cycle_rank = 1
),
with_previous AS (
    SELECT
        latest_per_cycle.*,
        COALESCE(
            LAG(reading_value) OVER (
                PARTITION BY community_id, apartment_id
                ORDER BY billing_month
            ),
            0
        ) AS previous_reading
    FROM latest_per_cycle
),
saved_readings AS (
    INSERT INTO public.meter_readings (
        community_id, billing_cycle_id, apartment_id,
        previous_reading, current_reading, units_consumed,
        status, recorded_at, client_record_id
    )
    SELECT
        community_id, billing_cycle_id, apartment_id,
        previous_reading, reading_value,
        GREATEST(reading_value - previous_reading, 0),
        'PENDING', captured_at, sync_id
    FROM with_previous
    ON CONFLICT (billing_cycle_id, apartment_id)
    DO UPDATE SET
        previous_reading = EXCLUDED.previous_reading,
        current_reading = EXCLUDED.current_reading,
        units_consumed = EXCLUDED.units_consumed,
        status = 'PENDING',
        recorded_at = EXCLUDED.recorded_at,
        client_record_id = EXCLUDED.client_record_id,
        updated_at = NOW()
    RETURNING id, client_record_id
)
INSERT INTO public.meter_photos
    (reading_id, storage_key, file_name, mime_type, captured_at)
SELECT
    saved_readings.id,
    with_previous.photo_key,
    with_previous.sync_id::text || '.jpg',
    'image/jpeg',
    with_previous.captured_at
FROM saved_readings
JOIN with_previous
  ON with_previous.sync_id = saved_readings.client_record_id
WHERE with_previous.photo_key IS NOT NULL
  AND with_previous.photo_key NOT LIKE 'data:image/%'
ON CONFLICT (reading_id)
DO UPDATE SET
    storage_key = EXCLUDED.storage_key,
    file_name = EXCLUDED.file_name,
    mime_type = EXCLUDED.mime_type,
    captured_at = EXCLUDED.captured_at;

COMMIT;
