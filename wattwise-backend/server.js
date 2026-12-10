
require("dotenv").config();

const express = require("express");
const { Pool } = require("pg");
const cors = require("cors");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const {
    S3Client,
    PutObjectCommand,
    GetObjectCommand
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const app = express();

const PORT = process.env.PORT || 5001;
const isProduction = process.env.NODE_ENV === "production";
const allowedFrontendOrigins = (process.env.FRONTEND_URL || "http://localhost:5173")
    .split(",")
    .map((value) => new URL(value.trim()).origin);
const usesCrossSiteFrontend = allowedFrontendOrigins.some((origin) => {
    const url = new URL(origin);
    return url.protocol === "https:" &&
        !["localhost", "127.0.0.1"].includes(url.hostname);
});
const secureSessionCookie = isProduction || usesCrossSiteFrontend;
const sessionCookieSameSite = secureSessionCookie ? "none" : "lax";

// ==========================================
// 1. DATABASE CONNECTION
// ==========================================

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: true }
});

pool.on("error", (err) => {
    console.error("Unexpected database error:", err);
});

let billingSchemaReady;
function ensureBillingSchema() {
    if (!billingSchemaReady) {
        billingSchemaReady = pool.query(`
            CREATE TABLE IF NOT EXISTS public.community_billing_settings (
                community_id UUID PRIMARY KEY,
                unit_rate NUMERIC(10, 2) NOT NULL CHECK (unit_rate >= 0),
                fixed_charge NUMERIC(10, 2) NOT NULL CHECK (fixed_charge >= 0),
                other_charges NUMERIC(10, 2) NOT NULL CHECK (other_charges >= 0),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `).catch((error) => {
            billingSchemaReady = undefined;
            throw error;
        });
    }

    return billingSchemaReady;
}

let readingsSchemaReady;
function ensureReadingsSchema() {
    if (!readingsSchemaReady) {
        readingsSchemaReady = pool.query(`
            CREATE TABLE IF NOT EXISTS public.community_meter_readings (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                community_id UUID NOT NULL,
                sync_id UUID NOT NULL,
                apartment_label VARCHAR(150) NOT NULL,
                reading_value NUMERIC(18, 6) NOT NULL CHECK (reading_value >= 0),
                captured_at TIMESTAMPTZ NOT NULL,
                photo_key TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (community_id, sync_id)
            )
        `).then(() => pool.query(`
            ALTER TABLE public.community_meter_readings
                ADD COLUMN IF NOT EXISTS photo_key TEXT
        `)).then(() => pool.query(`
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
            $$
        `)).then(() => pool.query(`
            CREATE INDEX IF NOT EXISTS community_meter_readings_community_captured_idx
                ON public.community_meter_readings (community_id, captured_at DESC)
        `)).catch((error) => {
            readingsSchemaReady = undefined;
            throw error;
        });
    }

    return readingsSchemaReady;
}

const meterPhotoBucket = process.env.NEON_STORAGE_BUCKET || "meterpics";
let meterPhotoStorage;
function getMeterPhotoStorage() {
    const requiredVariables = [
        "AWS_ENDPOINT_URL_S3",
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_REGION"
    ];
    const missingVariables = requiredVariables.filter((name) => !process.env[name]);
    if (missingVariables.length > 0) {
        const error = new Error(
            `Neon S3 storage is missing backend environment variables: ${missingVariables.join(", ")}`
        );
        error.code = "METER_PHOTO_CONFIG_MISSING";
        throw error;
    }

    if (!meterPhotoStorage) {
        meterPhotoStorage = new S3Client({
            endpoint: process.env.AWS_ENDPOINT_URL_S3,
            region: process.env.AWS_REGION,
            forcePathStyle: true,
            credentials: {
                accessKeyId: process.env.AWS_ACCESS_KEY_ID,
                secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
            }
        });
    }

    return meterPhotoStorage;
}

async function storeMeterPhoto(photo, communityId, syncId) {
    if (!photo) return null;

    const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(photo);
    if (!match) {
        throw new Error("Meter photo must be a JPEG data URL.");
    }

    const image = Buffer.from(match[1], "base64");
    if (image.length === 0 || image.length > 2_624_000) {
        throw new Error("Meter photo must be smaller than 2.6 MB.");
    }
    if (image.toString("base64") !== match[1]) {
        throw new Error("Meter photo must contain valid JPEG base64 data.");
    }
    if (image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) {
        throw new Error("Meter photo data is not a valid JPEG image.");
    }

    const key = `${communityId}/${syncId}.jpg`;
    await getMeterPhotoStorage().send(new PutObjectCommand({
        Bucket: meterPhotoBucket,
        Key: key,
        Body: image,
        ContentType: "image/jpeg",
        CacheControl: "private, max-age=3600"
    }));

    return key;
}

async function clearLegacyMeterPhoto(communityId, syncId) {
    const column = await pool.query(`
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'community_meter_readings'
          AND column_name = 'photo_data'
    `);
    if (column.rowCount > 0) {
        await pool.query(
            `UPDATE public.community_meter_readings
             SET photo_data = NULL
             WHERE community_id = $1 AND sync_id = $2`,
            [communityId, syncId]
        );
    }
}

async function getMeterPhotoUrl(photoKey, communityId, syncId) {
    if (!photoKey) return null;
    let key = photoKey;
    if (key.startsWith("data:image/jpeg;base64,")) {
        key = await storeMeterPhoto(key, communityId, syncId);
        await pool.query(
            `UPDATE public.community_meter_readings
             SET photo_key = $1
             WHERE community_id = $2 AND sync_id = $3 AND photo_key = $4`,
            [key, communityId, syncId, photoKey]
        );
        await clearLegacyMeterPhoto(communityId, syncId);
    } else if (key.startsWith("data:image/")) {
        return key;
    }

    return getSignedUrl(
        getMeterPhotoStorage(),
        new GetObjectCommand({ Bucket: meterPhotoBucket, Key: key }),
        { expiresIn: 3600 }
    );
}

function getBillingMonth(capturedAt) {
    const date = new Date(capturedAt);
    if (!Number.isFinite(date.getTime())) {
        throw new Error("Reading has an invalid capture timestamp.");
    }

    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

async function saveReadingToDomainTables(client, reading, communityId, recordedBy, photoKey) {
    const billingMonth = getBillingMonth(reading.capturedAt);
    const apartmentResult = await client.query(
        `SELECT a.id
         FROM public.apartments a
         JOIN public.blocks b
           ON b.id = a.block_id
          AND b.community_id = a.community_id
         WHERE a.community_id = $1
           AND a.is_active = TRUE
           AND UPPER(
                regexp_replace(b.name, '^block\\s+', '', 'i') || '-' || a.flat_number
           ) = UPPER($2)
         LIMIT 2`,
        [communityId, reading.apartment.trim()]
    );
    if (apartmentResult.rows.length !== 1) {
        const error = new Error(
            apartmentResult.rows.length === 0
                ? `Apartment ${reading.apartment} was not found in this community.`
                : `Apartment ${reading.apartment} is ambiguous in this community.`
        );
        error.code = "READING_APARTMENT_NOT_FOUND";
        throw error;
    }
    const apartmentId = apartmentResult.rows[0].id;

    const cycleResult = await client.query(
        `INSERT INTO public.billing_cycles
            (community_id, billing_month, start_date, end_date, status, created_by)
         VALUES (
            $1,
            $2::date,
            $2::date,
            ($2::date + INTERVAL '1 month - 1 day')::date,
            'OPEN',
            $3
         )
         ON CONFLICT (community_id, billing_month)
         DO UPDATE SET updated_at = NOW()
         RETURNING id, status`,
        [communityId, billingMonth, recordedBy]
    );
    const billingCycle = cycleResult.rows[0];
    if (["LOCKED", "CLOSED"].includes(billingCycle.status)) {
        const error = new Error(
            `The billing cycle for ${billingMonth.slice(0, 7)} is closed to readings.`
        );
        error.code = "READING_CYCLE_CLOSED";
        throw error;
    }

    const previousResult = await client.query(
        `SELECT previous_reading.current_reading
         FROM public.meter_readings previous_reading
         JOIN public.billing_cycles previous_cycle
           ON previous_cycle.id = previous_reading.billing_cycle_id
          AND previous_cycle.community_id = previous_reading.community_id
         WHERE previous_reading.community_id = $1
           AND previous_reading.apartment_id = $2
           AND previous_cycle.billing_month < $3::date
           AND previous_reading.current_reading IS NOT NULL
         ORDER BY previous_cycle.billing_month DESC
         LIMIT 1`,
        [communityId, apartmentId, billingMonth]
    );
    const previousReading = previousResult.rows[0]?.current_reading ?? 0;
    if (Number(reading.reading) < Number(previousReading)) {
        const error = new Error(
            `Reading for ${reading.apartment} is lower than its previous reading.`
        );
        error.code = "READING_BELOW_PREVIOUS";
        throw error;
    }

    const setupResult = await client.query(
        `SELECT unit_rate, fixed_charge, other_charges
         FROM public.community_billing_settings
         WHERE community_id = $1`,
        [communityId]
    );
    const setup = setupResult.rows[0];
    const unitRate = setup?.unit_rate ?? null;
    const fixedCharge = setup?.fixed_charge ?? 0;
    const otherCharge = setup?.other_charges ?? 0;

    const savedReadingResult = await client.query(
        `INSERT INTO public.meter_readings (
            community_id, billing_cycle_id, apartment_id,
            previous_reading, current_reading, units_consumed,
            unit_rate, fixed_charge, other_charge, meter_multiplier,
            bill_amount, status, recorded_by, recorded_at, client_record_id
         )
         VALUES (
            $1, $2, $3,
            $4, $5, GREATEST($5::numeric - $4::numeric, 0),
            $6, $7, $8, 1,
            CASE WHEN $6::numeric IS NULL THEN NULL
                 ELSE GREATEST($5::numeric - $4::numeric, 0) * $6::numeric + $7::numeric + $8::numeric
            END,
            'PENDING', $9, TO_TIMESTAMP($10::double precision / 1000.0), $11
         )
         ON CONFLICT (billing_cycle_id, apartment_id)
         DO UPDATE SET
            previous_reading = EXCLUDED.previous_reading,
            current_reading = EXCLUDED.current_reading,
            units_consumed = EXCLUDED.units_consumed,
            unit_rate = EXCLUDED.unit_rate,
            fixed_charge = EXCLUDED.fixed_charge,
            other_charge = EXCLUDED.other_charge,
            bill_amount = EXCLUDED.bill_amount,
            status = 'PENDING',
            recorded_by = EXCLUDED.recorded_by,
            recorded_at = EXCLUDED.recorded_at,
            client_record_id = EXCLUDED.client_record_id,
            updated_at = NOW()
         RETURNING id`,
        [
            communityId,
            billingCycle.id,
            apartmentId,
            previousReading,
            reading.reading,
            unitRate,
            fixedCharge,
            otherCharge,
            recordedBy,
            reading.capturedAt,
            reading.syncId
        ]
    );
    const readingId = savedReadingResult.rows[0].id;

    if (photoKey) {
        await client.query(
            `INSERT INTO public.meter_photos
                (reading_id, storage_key, file_name, mime_type, file_size, captured_at)
             VALUES ($1, $2, $3, 'image/jpeg', $4, TO_TIMESTAMP($5::double precision / 1000.0))
             ON CONFLICT (reading_id)
             DO UPDATE SET
                storage_key = EXCLUDED.storage_key,
                file_name = EXCLUDED.file_name,
                mime_type = EXCLUDED.mime_type,
                file_size = EXCLUDED.file_size,
                captured_at = EXCLUDED.captured_at`,
            [
                readingId,
                photoKey,
                `${reading.syncId}.jpg`,
                reading.photoSize ?? null,
                reading.capturedAt
            ]
        );
    }
}

const migratedReadingCommunities = new Set();
const legacyReadingsMigrationInProgress = new Map();
async function migrateLegacyReadings(communityId) {
    if (migratedReadingCommunities.has(communityId)) return;
    const inProgress = legacyReadingsMigrationInProgress.get(communityId);
    if (inProgress) return inProgress;

    const migration = (async () => {
        await ensureBillingSchema();
        const result = await pool.query(
            `SELECT sync_id, apartment_label, reading_value, captured_at, photo_key
             FROM public.community_meter_readings
             WHERE community_id = $1
             ORDER BY captured_at, sync_id`,
            [communityId]
        );

        for (const row of result.rows) {
            let photoKey = row.photo_key;
            if (photoKey?.startsWith("data:image/")) {
                photoKey = await storeMeterPhoto(
                    photoKey,
                    communityId,
                    row.sync_id
                );
            }

            const client = await pool.connect();
            try {
                await client.query("BEGIN");
                await saveReadingToDomainTables(
                    client,
                    {
                        syncId: row.sync_id,
                        apartment: row.apartment_label,
                        reading: Number(row.reading_value),
                        capturedAt: new Date(row.captured_at).getTime(),
                        photoSize: null
                    },
                    communityId,
                    null,
                    photoKey
                );
                await client.query(
                    `UPDATE public.community_meter_readings
                     SET photo_key = $1
                     WHERE community_id = $2 AND sync_id = $3`,
                    [photoKey, communityId, row.sync_id]
                );
                await client.query("COMMIT");
                await clearLegacyMeterPhoto(communityId, row.sync_id);
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            } finally {
                client.release();
            }
        }
    })();

    legacyReadingsMigrationInProgress.set(communityId, migration);
    try {
        await migration;
        migratedReadingCommunities.add(communityId);
    } finally {
        legacyReadingsMigrationInProgress.delete(communityId);
    }
}

// ==========================================
// 2. EXPRESS CONFIGURATION
// ==========================================

app.use(cors({
    origin: (requestOrigin, callback) => {
        if (!requestOrigin) {
            callback(null, true);
            return;
        }

        let normalizedOrigin;
        try {
            normalizedOrigin = new URL(requestOrigin).origin;
        } catch (error) {
            callback(error);
            return;
        }

        callback(
            null,
            allowedFrontendOrigins.includes(normalizedOrigin)
                ? normalizedOrigin
                : false
        );
    },
    credentials: true
}));

app.use(express.json({ limit: "8mb" }));
app.use(express.text({
    type: "text/csv",
    limit: "2mb"
}));

if (isProduction || usesCrossSiteFrontend) {
    app.set("trust proxy", 1);
}

// ==========================================
// 3. SESSION CONFIGURATION
// ==========================================

if (!process.env.SESSION_SECRET) {
    throw new Error("SESSION_SECRET is missing from .env");
}

app.use(session({
    store: new PgSession({
        pool: pool,
        tableName: "user_sessions",
        createTableIfMissing: true
    }),

    name: "wattwise.sid",
    secret: process.env.SESSION_SECRET,

    resave: false,
    saveUninitialized: false,

    cookie: {
        httpOnly: true,
        secure: secureSessionCookie,
        sameSite: sessionCookieSameSite,
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: "/"
    }
}));

// ==========================================
// 4. HEALTH CHECK
// ==========================================

app.get("/api/health", async (req, res) => {
    try {
        const result = await pool.query(`
      SELECT current_database() AS database,
             NOW() AS server_time
    `);

        res.json({
            success: true,
            message: "WattWise API and Neon connected",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("Health check error:", error);

        res.status(500).json({
            success: false,
            message: "Database connection failed"
        });
    }
});

// ==========================================
// 5. LOGIN API
// ==========================================

app.post("/api/auth/login", async (req, res) => {
    try {
        const { username, password } = req.body;

        if (
            typeof username !== "string" ||
            typeof password !== "string" ||
            !username.trim() ||
            !password
        ) {
            return res.status(400).json({
                success: false,
                message: "Username and password are required"
            });
        }

        const result = await pool.query(
            `SELECT
         id,
         community_id,
         name,
         username,
         role
       FROM public.users
       WHERE LOWER(username) = LOWER($1)
         AND password = $2
         AND is_active = TRUE
       LIMIT 1`,
            [username.trim(), password]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                success: false,
                message: "Invalid username or password"
            });
        }

        const user = result.rows[0];

        if (!["ADMIN", "BILL_GENERATOR"].includes(user.role)) {
            return res.status(403).json({
                success: false,
                message: "Invalid user role"
            });
        }

        // Create a fresh session
        req.session.regenerate((err) => {
            if (err) {
                console.error("Session regeneration error:", err);

                return res.status(500).json({
                    success: false,
                    message: "Could not create session"
                });
            }

            req.session.user = {
                id: user.id,
                name: user.name,
                username: user.username,
                role: user.role,
                communityId: user.community_id
            };

            req.session.save((err) => {
                if (err) {
                    console.error("Session save error:", err);

                    return res.status(500).json({
                        success: false,
                        message: "Could not save session"
                    });
                }

                return res.json({
                    success: true,
                    message: "Login successful",
                    user: req.session.user
                });
            });
        });

    } catch (error) {
        console.error("Login error:", error);

        res.status(500).json({
            success: false,
            message: "Login failed"
        });
    }
});

// ==========================================
// 6. AUTHENTICATION MIDDLEWARE
// ==========================================

function authenticate(req, res, next) {
    if (!req.session || !req.session.user) {
        return res.status(401).json({
            success: false,
            message: "Please login first"
        });
    }

    next();
}

// ==========================================
// 7. ROLE-BASED MIDDLEWARE
// ==========================================

function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.session.user ||
            !roles.includes(req.session.user.role)) {
            return res.status(403).json({
                success: false,
                message: "Access denied"
            });
        }

        next();
    };
}

function parseCsv(text) {
    const records = [];
    let record = [];
    let field = "";
    let insideQuotes = false;

    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];

        if (insideQuotes) {
            if (character === '"') {
                if (text[index + 1] === '"') {
                    field += '"';
                    index += 1;
                } else {
                    insideQuotes = false;
                }
            } else {
                field += character;
            }
            continue;
        }

        if (character === '"' && field.length === 0) {
            insideQuotes = true;
        } else if (character === ",") {
            record.push(field);
            field = "";
        } else if (character === "\n" || character === "\r") {
            record.push(field);
            if (record.some((value) => value.trim() !== "")) {
                records.push(record);
            }
            record = [];
            field = "";
            if (character === "\r" && text[index + 1] === "\n") {
                index += 1;
            }
        } else if (character === '"') {
            throw new Error("CSV contains a quote in an invalid position.");
        } else {
            field += character;
        }
    }

    if (insideQuotes) {
        throw new Error("CSV contains an unclosed quoted field.");
    }

    record.push(field);
    if (record.some((value) => value.trim() !== "")) {
        records.push(record);
    }

    return records;
}

app.post(
    "/api/apartments/import",
    authenticate,
    requireRole("ADMIN"),
    async (req, res) => {
        if (typeof req.body !== "string" || !req.body.trim()) {
            return res.status(400).json({
                success: false,
                message: "Upload a non-empty CSV file."
            });
        }

        let rows;
        try {
            rows = parseCsv(req.body.replace(/^\uFEFF/, ""));
        } catch (error) {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        if (rows.length < 2) {
            return res.status(400).json({
                success: false,
                message: "CSV must include a header and at least one apartment."
            });
        }

        const headers = rows[0].map((header) => header.trim().toLowerCase().replace(/\s+/g, " "));
        const blockIndex = headers.indexOf("block name");
        const flatIndex = headers.indexOf("flat number");

        if (blockIndex < 0 || flatIndex < 0 || blockIndex === flatIndex) {
            return res.status(400).json({
                success: false,
                message: "CSV must contain “Block Name” and “Flat Number” columns."
            });
        }

        const apartments = [];
        const validationErrors = [];
        const seen = new Set();
        const skipped = [];

        for (let index = 1; index < rows.length; index += 1) {
            const row = rows[index];
            const rowNumber = index + 1;
            const blockName = (row[blockIndex] ?? "").trim();
            const flatNumber = (row[flatIndex] ?? "").trim();

            if (!blockName || !flatNumber) {
                validationErrors.push({
                    row: rowNumber,
                    message: "Block Name and Flat Number are both required."
                });
                continue;
            }

            if (blockName.length > 100 || flatNumber.length > 100) {
                validationErrors.push({
                    row: rowNumber,
                    message: "Block Name and Flat Number must be 100 characters or fewer."
                });
                continue;
            }

            const key = `${blockName.toLocaleLowerCase()}\u0000${flatNumber.toLocaleLowerCase()}`;
            if (seen.has(key)) {
                skipped.push({
                    row: rowNumber,
                    blockName,
                    flatNumber,
                    reason: "Duplicate row in CSV"
                });
                continue;
            }

            seen.add(key);
            apartments.push({ row: rowNumber, blockName, flatNumber });
        }

        if (validationErrors.length > 0) {
            return res.status(400).json({
                success: false,
                message: "Fix the invalid rows and upload the CSV again. No apartments were imported.",
                errors: validationErrors
            });
        }

        if (apartments.length === 0) {
            return res.status(400).json({
                success: false,
                message: "CSV does not contain any apartments to import.",
                skipped
            });
        }

        if (apartments.length > 5000) {
            return res.status(400).json({
                success: false,
                message: "A single import can contain at most 5,000 apartments."
            });
        }

        const client = await pool.connect();
        let imported = 0;
        let blocksCreated = 0;

        try {
            await client.query("BEGIN");
            await client.query(
                "SELECT pg_advisory_xact_lock(hashtext('apartments-import'), hashtext($1))",
                [req.session.user.communityId]
            );

            const blockIds = new Map();
            for (const apartment of apartments) {
                const normalizedBlock = apartment.blockName.toLocaleLowerCase();
                let blockId = blockIds.get(normalizedBlock);

                if (!blockId) {
                    const existingBlock = await client.query(
                        `SELECT id
                         FROM public.blocks
                         WHERE community_id = $1
                           AND LOWER(name) = LOWER($2)
                         ORDER BY created_at ASC
                         LIMIT 1`,
                        [req.session.user.communityId, apartment.blockName]
                    );

                    if (existingBlock.rows.length > 0) {
                        blockId = existingBlock.rows[0].id;
                    } else {
                        const newBlock = await client.query(
                            `INSERT INTO public.blocks (community_id, name)
                             VALUES ($1, $2)
                             RETURNING id`,
                            [req.session.user.communityId, apartment.blockName]
                        );
                        blockId = newBlock.rows[0].id;
                        blocksCreated += 1;
                    }

                    blockIds.set(normalizedBlock, blockId);
                }

                const existingApartment = await client.query(
                    `SELECT id
                     FROM public.apartments
                     WHERE community_id = $1
                       AND block_id = $2
                       AND LOWER(flat_number) = LOWER($3)
                     LIMIT 1`,
                    [req.session.user.communityId, blockId, apartment.flatNumber]
                );

                if (existingApartment.rows.length > 0) {
                    skipped.push({
                        row: apartment.row,
                        blockName: apartment.blockName,
                        flatNumber: apartment.flatNumber,
                        reason: "Apartment already exists"
                    });
                    continue;
                }

                await client.query(
                    `INSERT INTO public.apartments
                        (community_id, block_id, flat_number, is_active)
                     VALUES ($1, $2, $3, TRUE)`,
                    [req.session.user.communityId, blockId, apartment.flatNumber]
                );
                imported += 1;
            }

            await client.query("COMMIT");
            return res.json({
                success: true,
                message: "Apartment CSV imported successfully.",
                imported,
                skipped: skipped.length,
                blocksCreated,
                skippedRows: skipped
            });
        } catch (error) {
            await client.query("ROLLBACK");
            console.error("Apartment import error:", error);
            return res.status(500).json({
                success: false,
                message: "Could not import apartments. No rows were saved."
            });
        } finally {
            client.release();
        }
    }
);

// ==========================================
// 8. CHECK CURRENT SESSION
// ==========================================

app.get("/api/auth/me", authenticate, (req, res) => {
    res.json({
        success: true,
        user: req.session.user
    });
});

app.get(
    "/api/billing/setup",
    authenticate,
    requireRole("ADMIN", "BILL_GENERATOR"),
    async (req, res) => {
        try {
            await ensureBillingSchema();
            const result = await pool.query(
                `SELECT unit_rate, fixed_charge, other_charges, updated_at
                 FROM public.community_billing_settings
                 WHERE community_id = $1`,
                [req.session.user.communityId]
            );

            if (result.rows.length === 0) {
                return res.json({ success: true, setup: null });
            }

            const row = result.rows[0];
            res.json({
                success: true,
                setup: {
                    unitRate: Number(row.unit_rate),
                    fixedCharge: Number(row.fixed_charge),
                    otherCharges: Number(row.other_charges),
                    updatedAt: row.updated_at
                }
            });
        } catch (error) {
            console.error("Billing setup load error:", error);
            res.status(500).json({
                success: false,
                message: "Could not load billing setup."
            });
        }
    }
);

app.put(
    "/api/billing/setup",
    authenticate,
    requireRole("ADMIN"),
    async (req, res) => {
        const { unitRate, fixedCharge, otherCharges } = req.body ?? {};
        const amounts = [unitRate, fixedCharge, otherCharges];
        const validAmounts = amounts.every(
            (amount) =>
                typeof amount === "number" &&
                Number.isFinite(amount) &&
                amount >= 0 &&
                amount <= 99999999.99 &&
                Math.abs(amount * 100 - Math.round(amount * 100)) < 0.000001
        );

        if (!validAmounts) {
            return res.status(400).json({
                success: false,
                message: "Enter valid non-negative charges with no more than two decimal places."
            });
        }

        try {
            await ensureBillingSchema();
            const result = await pool.query(
                `INSERT INTO public.community_billing_settings
                    (community_id, unit_rate, fixed_charge, other_charges, updated_at)
                 VALUES ($1, $2, $3, $4, NOW())
                 ON CONFLICT (community_id)
                 DO UPDATE SET
                    unit_rate = EXCLUDED.unit_rate,
                    fixed_charge = EXCLUDED.fixed_charge,
                    other_charges = EXCLUDED.other_charges,
                    updated_at = NOW()
                 RETURNING unit_rate, fixed_charge, other_charges, updated_at`,
                [req.session.user.communityId, unitRate, fixedCharge, otherCharges]
            );

            const row = result.rows[0];
            res.json({
                success: true,
                setup: {
                    unitRate: Number(row.unit_rate),
                    fixedCharge: Number(row.fixed_charge),
                    otherCharges: Number(row.other_charges),
                    updatedAt: row.updated_at
                }
            });
        } catch (error) {
            console.error("Billing setup save error:", error);
            res.status(500).json({
                success: false,
                message: error.code === "42501"
                    ? "Could not save billing setup. The database account needs permission to create the billing setup table."
                    : "Could not save billing setup. Check the backend database connection and schema."
            });
        }
    }
);

app.post(
    "/api/readings/sync",
    authenticate,
    requireRole("ADMIN", "BILL_GENERATOR"),
    async (req, res) => {
        const readings = req.body?.readings;
        if (!Array.isArray(readings) || readings.length < 1 || readings.length > 10) {
            return res.status(400).json({
                success: false,
                message: "Sync between 1 and 10 readings per request."
            });
        }

        const uuidPattern =
            /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        for (const [index, item] of readings.entries()) {
            if (
                typeof item !== "object" ||
                item === null ||
                typeof item.syncId !== "string" ||
                !uuidPattern.test(item.syncId) ||
                typeof item.apartment !== "string" ||
                !item.apartment.trim() ||
                item.apartment.length > 150 ||
                typeof item.reading !== "number" ||
                !Number.isFinite(item.reading) ||
                item.reading < 0 ||
                item.reading > 999999999999.999999 ||
                !Number.isSafeInteger(item.capturedAt) ||
                item.capturedAt <= 0 ||
                !Number.isFinite(new Date(item.capturedAt).getTime()) ||
                (item.photo !== undefined &&
                    (typeof item.photo !== "string" ||
                        !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(item.photo) ||
                        item.photo.length > 3_500_000))
            ) {
                return res.status(400).json({
                    success: false,
                    message: `Reading ${index + 1} contains invalid data.`
                });
            }
        }

        if (new Set(readings.map((item) => item.syncId)).size !== readings.length) {
            return res.status(400).json({
                success: false,
                message: "The sync request contains duplicate reading IDs."
            });
        }

        let client;
        let transactionStarted = false;
        try {
            await ensureReadingsSchema();
            await migrateLegacyReadings(req.session.user.communityId);
            client = await pool.connect();
            await client.query("BEGIN");
            transactionStarted = true;
            for (const item of readings) {
                const photoKey = await storeMeterPhoto(
                    item.photo,
                    req.session.user.communityId,
                    item.syncId
                );
                const photoSize = item.photo
                    ? Buffer.from(item.photo.slice("data:image/jpeg;base64,".length), "base64").length
                    : null;
                await saveReadingToDomainTables(
                    client,
                    { ...item, photoSize },
                    req.session.user.communityId,
                    req.session.user.id,
                    photoKey
                );
                await client.query(
                    `INSERT INTO public.community_meter_readings
                        (community_id, sync_id, apartment_label, reading_value, captured_at, photo_key)
                     VALUES ($1, $2, $3, $4, TO_TIMESTAMP($5::double precision / 1000.0), $6)
                     ON CONFLICT (community_id, sync_id) DO NOTHING`,
                    [
                        req.session.user.communityId,
                        item.syncId,
                        item.apartment.trim(),
                        item.reading,
                        item.capturedAt,
                        photoKey
                    ]
                );
            }
            await client.query("COMMIT");
            transactionStarted = false;

            res.json({
                success: true,
                syncedIds: readings.map((item) => item.syncId)
            });
        } catch (error) {
            if (client && transactionStarted) {
                try {
                    await client.query("ROLLBACK");
                } catch (rollbackError) {
                    console.error("Reading sync rollback error:", rollbackError);
                }
            }
            console.error("Reading sync error:", {
                name: error.name,
                code: error.code,
                message: error.message,
                httpStatusCode: error.$metadata?.httpStatusCode
            });
            const inputErrorCodes = new Set([
                "READING_APARTMENT_NOT_FOUND",
                "READING_CYCLE_CLOSED",
                "READING_BELOW_PREVIOUS"
            ]);
            res.status(inputErrorCodes.has(error.code) ? 400 : 500).json({
                success: false,
                message: inputErrorCodes.has(error.code)
                    ? error.message
                    : error.code === "42501"
                        ? "Could not sync readings. The database account needs permission to write meter readings."
                        : error.code === "METER_PHOTO_CONFIG_MISSING"
                            ? "Could not upload meter photos. Add the missing AWS storage settings to wattwise-backend/.env and restart the backend."
                            : readings.some((item) => item.photo)
                                ? "Could not upload meter photos. Check the backend object-storage configuration, bucket name, and permissions."
                                : "Could not sync readings. Check the backend database connection and schema."
            });
        } finally {
            client?.release();
        }
    }
);

app.get(
    "/api/readings/sync",
    authenticate,
    requireRole("ADMIN", "BILL_GENERATOR"),
    async (req, res) => {
        const offset = Number.parseInt(req.query.offset ?? "0", 10);
        const limit = Number.parseInt(req.query.limit ?? "500", 10);
        if (
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 500
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid readings page requested."
            });
        }

        try {
            await ensureReadingsSchema();
            await migrateLegacyReadings(req.session.user.communityId);
            const result = await pool.query(
                `SELECT
                    meter_reading.client_record_id AS sync_id,
                    regexp_replace(block.name, '^block\\s+', '', 'i')
                        || '-' || apartment.flat_number AS apartment_label,
                    meter_reading.current_reading AS reading_value,
                    COALESCE(meter_reading.recorded_at, meter_reading.created_at) AS captured_at,
                    meter_photo.storage_key AS photo_key
                 FROM public.meter_readings meter_reading
                 JOIN public.apartments apartment
                   ON apartment.id = meter_reading.apartment_id
                  AND apartment.community_id = meter_reading.community_id
                 JOIN public.blocks block
                   ON block.id = apartment.block_id
                  AND block.community_id = apartment.community_id
                 LEFT JOIN public.meter_photos meter_photo
                   ON meter_photo.reading_id = meter_reading.id
                 WHERE meter_reading.community_id = $1
                 ORDER BY COALESCE(meter_reading.recorded_at, meter_reading.created_at),
                          meter_reading.client_record_id
                 LIMIT $2 OFFSET $3`,
                [req.session.user.communityId, limit, offset]
            );
            const readingsWithPhotoUrls = await Promise.all(
                result.rows.map(async (row) => ({
                    syncId: row.sync_id,
                    apartment: row.apartment_label,
                    reading: Number(row.reading_value),
                    capturedAt: row.captured_at,
                    photo: await getMeterPhotoUrl(
                        row.photo_key,
                        req.session.user.communityId,
                        row.sync_id
                    )
                }))
            );
            res.json({
                success: true,
                readings: readingsWithPhotoUrls,
                hasMore: result.rows.length === limit
            });
        } catch (error) {
            console.error("Reading pull error:", error);
            res.status(500).json({
                success: false,
                message: error.code === "42501"
                    ? "Could not download readings. The database account needs permission to create the readings table."
                    : "Could not download readings. Check the backend database connection and schema."
            });
        }
    }
);

app.get(
    "/api/apartments",
    authenticate,
    requireRole("ADMIN", "BILL_GENERATOR"),
    async (req, res) => {
        try {
            const result = await pool.query(
                `SELECT
                    b.id AS block_id,
                    b.name AS block_name,
                    a.id AS apartment_id,
                    a.flat_number
                 FROM public.blocks b
                 LEFT JOIN public.apartments a
                    ON a.block_id = b.id
                   AND a.community_id = b.community_id
                   AND a.is_active = TRUE
                 WHERE b.community_id = $1
                 ORDER BY b.name, a.flat_number`,
                [req.session.user.communityId]
            );

            const blocksById = new Map();
            for (const row of result.rows) {
                let block = blocksById.get(row.block_id);
                if (!block) {
                    block = {
                        id: row.block_id,
                        name: row.block_name,
                        apartments: []
                    };
                    blocksById.set(row.block_id, block);
                }

                if (row.apartment_id) {
                    block.apartments.push({
                        id: row.apartment_id,
                        flatNumber: row.flat_number
                    });
                }
            }

            const blocks = Array.from(blocksById.values());
            const totalApartments = blocks.reduce(
                (total, block) => total + block.apartments.length,
                0
            );

            res.json({
                success: true,
                totalApartments,
                blocks
            });
        } catch (error) {
            console.error("Apartment list error:", error);
            res.status(500).json({
                success: false,
                message: "Could not load apartments."
            });
        }
    }
);

// ==========================================
// 9. LOGOUT API
// ==========================================

app.post("/api/auth/logout", (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            console.error("Logout error:", err);

            return res.status(500).json({
                success: false,
                message: "Logout failed"
            });
        }

        res.clearCookie("wattwise.sid", {
            httpOnly: true,
            secure: secureSessionCookie,
            sameSite: sessionCookieSameSite,
            path: "/"
        });

        res.json({
            success: true,
            message: "Logged out successfully"
        });
    });
});

// ==========================================
// 10. ADMIN DASHBOARD TEST API
// ==========================================

app.get(
    "/api/admin/dashboard",
    authenticate,
    requireRole("ADMIN"),
    async (req, res) => {
        try {
            const communityId = req.session.user.communityId;

            const result = await pool.query(
                `SELECT COUNT(*) AS total_apartments
         FROM apartments
         WHERE community_id = $1`,
                [communityId]
            );

            res.json({
                success: true,
                message: "Welcome to WattWise Admin Dashboard",
                totalApartments: Number(
                    result.rows[0].total_apartments
                )
            });

        } catch (error) {
            console.error("Admin dashboard error:", error);

            res.status(500).json({
                success: false,
                message: "Could not load dashboard"
            });
        }
    }
);

// ==========================================
// 11. BILL GENERATOR TEST API
// ==========================================

app.get(
    "/api/readings/dashboard",
    authenticate,
    requireRole("ADMIN", "BILL_GENERATOR"),
    (req, res) => {
        res.json({
            success: true,
            message: "Welcome to WattWise Reading Dashboard",
            user: req.session.user
        });
    }
);

// ==========================================
// 12. START SERVER
// ==========================================

app.listen(PORT, () => {
    console.log("--------------------------------");
    console.log("WattWise Backend Started");
    console.log(`Port: ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || "development"}`);
    console.log("--------------------------------");
});
