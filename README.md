# WattWise Admin

A React + Vite PWA starter for managing apartment electricity meter readings.
The dashboard currently uses static placeholder values based on the provided
admin design. **Apartments**, **Billing Setup**, and **Record Readings** have
starter screens; apartment counts and block data are static placeholders, but
the Apartments list loads its block and unit data from the backend, and the CSV
importer saves rows there. Other dashboard tiles remain placeholders.

The app opens on a WattWise sign-in screen and posts the username/password to
the backend's `POST /api/auth/login` endpoint. API requests use the same origin
as the frontend by default. Set `VITE_API_URL` to the backend's public origin
when the frontend and backend are hosted separately; do not include `/api` in
the value. For example, use `https://your-backend.example.com`. Vite proxies
`/api` requests to `http://localhost:5001` during local development when the
variable is unset. On Vercel, the `app` service serves the Vite frontend and the
`wattwise-backend` Express service receives `/api/*` requests through service
rewrites when the variable is unset. Cross-origin production requests require
the backend's `FRONTEND_URL` to match the deployed frontend origin (for example
`https://meter-sync.metersync.workers.dev`, without a trailing slash). Multiple
allowed origins can be comma-separated. The backend normalizes configured
origins. For HTTPS frontends on another site, the backend uses
`SameSite=None; Secure` session cookies and trusts the hosting proxy, including
when `NODE_ENV` is not set to `production`.

Configure backend secrets in the Vercel project's environment variables:
`DATABASE_URL`, `SESSION_SECRET`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`,
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `NEON_STORAGE_BUCKET`.
Configure `FRONTEND_URL` as the deployed frontend origin. Never place backend
secrets in frontend variables such as `VITE_*`.

## Requirements

- Node.js 20 or newer
- npm
- The `wattwise-backend` API running on port `5001`

## Run locally

```sh
npm install
npm run dev
```

Start the backend separately from its folder:

```sh
cd wattwise-backend
npm run dev
```

For a production build and local preview:

```sh
npm run build
npm run preview
```

The service worker and installable PWA are generated for production builds.
Use a secure context (HTTPS, or localhost) to test installation and offline
behavior.

## Local data

Each reading contains an apartment identifier, meter reading in kWh, capture
time, and an optional meter photo captured directly from the device camera.
Readings are committed to IndexedDB first. The app then attempts a direct
backend save for up to three seconds; if the server doesn't confirm, the
reading stays pending locally for **Sync now**. Camera access requires browser
permission and HTTPS (or localhost). Billing
setup is stored in the backend database for the signed-in community. Meter
readings and photos are first saved in this browser's IndexedDB database
(`meter-log`). Use **Sync now** on the home screen to upload pending readings
and billing changes when connected, then download and cache the latest
apartments, readings, and billing setup. Local copies are kept after sync;
failed uploads remain pending for a later retry. Previously loaded data can be
viewed offline after a successful sync on that device; the last signed-in
profile is cached locally for offline launch. Signing out clears that offline
profile. Clearing this browser's site data will remove local copies. Dashboard
summary values and other dashboard tiles remain static placeholders.

## Import apartments

Sign in as a community administrator and use the Apartments screen's Import
tab to upload a `.csv` file. The first row must contain `Block Name` and
`Flat Number` headers. The authenticated session determines the community;
the CSV cannot select or change it. Missing blocks are created automatically.
Existing apartments and duplicate rows in the file are skipped, and the result
reports imported and skipped rows. Imports are limited to 5,000 apartments and
2 MB per file.

## Billing setup database

The backend creates the billing settings table automatically on the first
request. Alternatively, apply
`wattwise-backend/migrations/001_community_billing_settings.sql` manually. The
backend database account must have permission to create the table if relying
on automatic setup. Billing rates and charges are stored per community.

## Reading sync database

Apply `wattwise-backend/migrations/002_community_meter_readings.sql` after the
billing migration, then apply
`wattwise-backend/migrations/003_meter_photo_object_storage.sql` to add object
storage keys while retaining compatibility with existing photo data. Apply
`wattwise-backend/migrations/004_backfill_domain_meter_readings.sql` to copy
previously synced readings into the application's `meter_readings` table and
link photo object keys in `meter_photos`. Current backend syncs write those
application tables and keep `community_meter_readings` as an idempotent sync
compatibility table. The backend also migrates legacy sync rows on the first
read/sync request after startup.

Sync requests are authenticated, community-scoped, and idempotent, so retrying
after a connection failure does not create duplicate readings. Captured photos
are resized and encoded as JPEG data URLs, kept in IndexedDB while offline, and
uploaded to the configured private Neon S3-compatible bucket when syncing.
PostgreSQL stores the object's key in `meter_photos.storage_key`, not the new
image bytes. Older JPEG photos still in PostgreSQL are moved to object storage
the first time readings are downloaded. The API returns short-lived signed
photo URLs; these URLs are not stored in IndexedDB. Photos captured on the
current device remain available offline from their local IndexedDB copies.

Configure storage credentials only in `wattwise-backend/.env` (never in the
frontend `.env` or source code):

```dotenv
AWS_ENDPOINT_URL_S3=your-Neon-S3-endpoint
AWS_ACCESS_KEY_ID=your-rotated-access-key
AWS_SECRET_ACCESS_KEY=your-rotated-secret-key
AWS_REGION=your-storage-region
NEON_STORAGE_BUCKET=meterpics
```

The bucket defaults to `meterpics`; set `NEON_STORAGE_BUCKET` if your bucket has
a different name. The backend requires permission to upload and read objects.
After adding the AWS SDK dependencies, install backend packages from
`wattwise-backend` with `npm install`.
The installed PWA caches the app shell; pending records stay in IndexedDB until
the server confirms them.

The backend uses an HTTP-only session cookie. On startup, the frontend checks
`GET /api/auth/me` and restores the authenticated user from that server session,
so a page refresh does not require signing in again. Signing out calls
`POST /api/auth/logout`.
