import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  db,
  type ApartmentCache,
  type BillingSetup,
  type MeterReading
} from "./db";

type IconName =
  | "apartments"
  | "billing"
  | "import"
  | "readings"
  | "export"
  | "reports";

type Page = "dashboard" | "readings" | "billing" | "apartments";

const flatNumberCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base"
});

function getDescendingFlatNumbers(count: number): string[] {
  return Array.from({ length: count }, (_, index) => String(101 + index))
    .sort((first, second) => flatNumberCollator.compare(second, first));
}

const readingBlocks: RecordingBlock[] = [
  { id: "A", name: "Block A", letter: "A", apartments: 110, flatNumbers: getDescendingFlatNumbers(110) },
  { id: "B", name: "Block B", letter: "B", apartments: 110, flatNumbers: getDescendingFlatNumbers(110) },
  { id: "C", name: "Block C", letter: "C", apartments: 110, flatNumbers: getDescendingFlatNumbers(110) },
  { id: "D", name: "Block D", letter: "D", apartments: 111, flatNumbers: getDescendingFlatNumbers(111) }
];

interface DashboardTile {
  title: string;
  description: string;
  icon: IconName;
  color: string;
  action?: () => void;
}

interface LoginUser {
  id: string;
  name: string;
  username: string;
  role: string;
  communityId: string;
}

interface ApartmentRecord {
  id: string;
  flatNumber: string;
}

interface CommunityBlock {
  id: string;
  name: string;
  apartments: ApartmentRecord[];
}

interface RecordingBlock {
  id: string;
  letter: string;
  name: string;
  apartments: number;
  flatNumbers?: string[];
}

interface ApartmentListResponse {
  success: true;
  totalApartments: number;
  blocks: CommunityBlock[];
}

interface BillingSetupResponse {
  success: true;
  setup: {
    unitRate: number;
    fixedCharge: number;
    otherCharges: number;
    updatedAt: string;
  } | null;
}

interface ReadingsSyncResponse {
  success: true;
  readings: Array<{
    syncId: string;
    apartment: string;
    reading: number;
    capturedAt: string;
    photo?: string | null;
  }>;
  hasMore: boolean;
}

interface LoginScreenProps {
  onLogin: (user: LoginUser) => void;
  apiBaseUrl: string;
  initialMessage: string;
}

function isLoginUser(value: unknown): value is LoginUser {
  if (typeof value !== "object" || value === null) return false;
  const user = value as Record<string, unknown>;
  return (
    typeof user.id === "string" &&
    typeof user.name === "string" &&
    typeof user.username === "string" &&
    typeof user.role === "string" &&
    typeof user.communityId === "string"
  );
}

function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    apartments: (
      <>
        <path d="M4 20V8h7v12M11 20V3h9v17M2 20h20" />
        <path d="M7 11h1M7 14h1M15 7h1M15 10h1M15 13h1M15 16h1" />
      </>
    ),
    billing: (
      <>
        <path d="M4 5h16M4 12h16M4 19h16" />
        <circle cx="8" cy="5" r="2" />
        <circle cx="16" cy="12" r="2" />
        <circle cx="10" cy="19" r="2" />
      </>
    ),
    import: (
      <>
        <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
        <path d="M13 2v7h7M12 18v-6m-3 3 3-3 3 3" />
      </>
    ),
    readings: (
      <>
        <path d="M12 20a8 8 0 1 1 8-8" />
        <path d="M12 12 16 8M12 5v1M5 12h1M18 12h1M8 7l.7.7" />
        <path d="M19 16v4M16 20h6" />
      </>
    ),
    export: (
      <>
        <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
        <path d="M13 2v7h7M12 12v7m-3-3 3 3 3-3" />
      </>
    ),
    reports: (
      <>
        <path d="M4 20h16" />
        <rect x="5" y="12" width="3" height="8" rx="1" />
        <rect x="11" y="8" width="3" height="12" rx="1" />
        <rect x="17" y="3" width="3" height="17" rx="1" />
      </>
    )
  };

  return (
    <svg
      aria-hidden="true"
      className={`tile-icon tile-icon-${name}`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      {paths[name]}
    </svg>
  );
}

interface ApartmentImportResponse {
  success: boolean;
  message: string;
  imported?: number;
  skipped?: number;
  blocksCreated?: number;
  skippedRows?: Array<{
    row: number;
    blockName: string;
    flatNumber: string;
    reason: string;
  }>;
  errors?: Array<{ row: number; message: string }>;
}

function isApartmentImportResponse(value: unknown): value is ApartmentImportResponse {
  if (typeof value !== "object" || value === null) return false;
  const response = value as Record<string, unknown>;
  return typeof response.success === "boolean" && typeof response.message === "string";
}

function isApartmentListResponse(value: unknown): value is ApartmentListResponse {
  if (typeof value !== "object" || value === null) return false;
  const response = value as Record<string, unknown>;
  return (
    response.success === true &&
    typeof response.totalApartments === "number" &&
    Array.isArray(response.blocks) &&
    response.blocks.every((block: unknown) => {
      if (typeof block !== "object" || block === null) return false;
      const item = block as Record<string, unknown>;
      return (
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        Array.isArray(item.apartments) &&
        item.apartments.every((apartment: unknown) => {
          if (typeof apartment !== "object" || apartment === null) return false;
          const unit = apartment as Record<string, unknown>;
          return typeof unit.id === "string" && typeof unit.flatNumber === "string";
        })
      );
    })
  );
}

function isBillingSetupResponse(value: unknown): value is BillingSetupResponse {
  if (typeof value !== "object" || value === null) return false;
  const response = value as Record<string, unknown>;
  if (response.success !== true) return false;
  if (response.setup === null) return true;
  if (typeof response.setup !== "object") return false;
  const setup = response.setup as Record<string, unknown>;
  return (
    typeof setup.unitRate === "number" &&
    typeof setup.fixedCharge === "number" &&
    typeof setup.otherCharges === "number" &&
    typeof setup.updatedAt === "string" &&
    Number.isFinite(Date.parse(setup.updatedAt))
  );
}

function isReadingsSyncResponse(value: unknown): value is ReadingsSyncResponse {
  if (typeof value !== "object" || value === null) return false;
  const response = value as Record<string, unknown>;
  return (
    response.success === true &&
    typeof response.hasMore === "boolean" &&
    Array.isArray(response.readings) &&
    response.readings.every((item: unknown) => {
      if (typeof item !== "object" || item === null) return false;
      const reading = item as Record<string, unknown>;
      return (
        typeof reading.syncId === "string" &&
        typeof reading.apartment === "string" &&
        typeof reading.reading === "number" &&
        Number.isFinite(reading.reading) &&
        typeof reading.capturedAt === "string" &&
        Number.isFinite(Date.parse(reading.capturedAt)) &&
        (reading.photo === undefined || reading.photo === null || typeof reading.photo === "string")
      );
    })
  );
}

async function getCommunityBillingSetup(communityId: string): Promise<BillingSetup | undefined> {
  const setup = await db.billingSetups.get(communityId);
  if (setup) return setup;

  const legacySetup = await db.billingSetups.get("current");
  if (!legacySetup) return undefined;

  const migratedSetup: BillingSetup = {
    ...legacySetup,
    id: communityId,
    communityId,
    syncedAt: undefined
  };
  await db.billingSetups.put(migratedSetup);
  await db.billingSetups.delete("current");
  return migratedSetup;
}

function ApartmentImportCard({
  apiBaseUrl,
  onImported
}: {
  apiBaseUrl: string;
  onImported?: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [skippedRows, setSkippedRows] = useState<ApartmentImportResponse["skippedRows"]>([]);
  const [validationErrors, setValidationErrors] = useState<ApartmentImportResponse["errors"]>([]);

  async function handleUpload() {
    if (!file) {
      setIsError(true);
      setMessage("Choose a CSV file first.");
      return;
    }

    if (!apiBaseUrl) {
      setIsError(true);
      setMessage("Import service is not configured. Set VITE_API_URL and restart the app.");
      return;
    }

    setIsUploading(true);
    setMessage("");
    setIsError(false);
    setSkippedRows([]);
    setValidationErrors([]);

    try {
      const csv = await file.text();
      const response = await fetch(`${apiBaseUrl}/api/apartments/import`, {
        method: "POST",
        headers: { "Content-Type": "text/csv" },
        credentials: "include",
        body: csv
      });
      const result: unknown = await response.json().catch(() => null);

      if (!isApartmentImportResponse(result)) {
        setIsError(true);
        setMessage("The server returned an unexpected import response.");
        return;
      }

      if (!response.ok || !result.success) {
        setIsError(true);
        setMessage(result.message);
        setValidationErrors(result.errors ?? []);
        setSkippedRows(result.skippedRows ?? []);
        return;
      }

      setMessage(
        `${result.imported ?? 0} apartments imported, ${result.skipped ?? 0} skipped, ` +
          `${result.blocksCreated ?? 0} new blocks created.`
      );
      setSkippedRows(result.skippedRows ?? []);
      onImported?.();
    } catch {
      setIsError(true);
      setMessage("Could not upload the CSV. Check your connection and try again.");
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <section className="import-card" aria-labelledby="import-card-title">
      <span className="spreadsheet-icon" aria-hidden="true">X</span>
      <div className="import-card-copy">
        <strong id="import-card-title">Import Apartments</strong>
        <span>Upload a CSV file with columns:</span>
        <span className="column-chip">Block Name, Flat Number</span>
        {file && <span className="selected-file">Selected: {file.name}</span>}
      </div>
      <label className="import-file-button">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
        </svg>
        Choose CSV
        <input
          accept=".csv,text/csv"
          onChange={(event) => {
            setFile(event.currentTarget.files?.[0] ?? null);
            setMessage("");
            setIsError(false);
            setSkippedRows([]);
            setValidationErrors([]);
          }}
          type="file"
        />
      </label>
      <button
        className="import-submit-button"
        disabled={!file || isUploading}
        onClick={() => void handleUpload()}
        type="button"
      >
        {isUploading ? "Uploading..." : "Upload"}
      </button>
      {message && (
        <div className={`import-feedback ${isError ? "is-error" : "is-success"}`} role={isError ? "alert" : "status"}>
          <p>{message}</p>
          {validationErrors?.slice(0, 5).map((item) => (
            <span key={`${item.row}-${item.message}`}>Row {item.row}: {item.message}</span>
          ))}
          {skippedRows && skippedRows.length > 0 && (
            <>
              {skippedRows.slice(0, 5).map((item) => (
                <span key={`${item.row}-${item.blockName}-${item.flatNumber}`}>
                  Row {item.row}: {item.blockName} / {item.flatNumber} — {item.reason}
                </span>
              ))}
              {skippedRows.length > 5 && <span>And {skippedRows.length - 5} more skipped rows.</span>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function LoginScreen({ onLogin, apiBaseUrl, initialMessage }: LoginScreenProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState(initialMessage);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");

    if (!apiBaseUrl) {
      setMessage("Sign-in service is not configured. Set VITE_API_URL and restart the app.");
      return;
    }

    setIsSubmitting(true);

    const formData = new FormData(event.currentTarget);
    const username = String(formData.get("username") ?? "").trim();
    const password = String(formData.get("password") ?? "");

    try {
      const response = await fetch(`${apiBaseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username, password })
      });

      const result: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const detail =
          typeof result === "object" &&
            result !== null &&
            "message" in result &&
            typeof result.message === "string"
            ? result.message
            : "Unable to sign in. Please check your credentials and try again.";
        setMessage(detail);
        return;
      }

      if (
        typeof result !== "object" ||
        result === null ||
        !("success" in result) ||
        result.success !== true ||
        !("user" in result) ||
        !isLoginUser(result.user)
      ) {
        setMessage("The server returned an unexpected sign-in response. Please try again.");
        return;
      }

      onLogin(result.user);
    } catch {
      setMessage("Could not connect to the sign-in service. Check your connection and try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-brand-panel">
        <div className="login-brand">
          <span className="brand-mark" aria-hidden="true">⚡</span>
          <span>WattWise</span>
        </div>
        <div className="login-brand-message">
          <p className="login-kicker">COMMUNITY ENERGY, SIMPLIFIED</p>
          <h1>Powering better communities.</h1>
          <p>One clear view of every meter, reading, and billing cycle.</p>
        </div>
        <div className="login-visual" aria-hidden="true">
          <div className="visual-glow" />
          <div className="visual-building building-back">
            <span /><span /><span /><span /><span /><span />
          </div>
          <div className="visual-building building-front">
            <span /><span /><span /><span /><span /><span /><span /><span />
          </div>
          <div className="visual-meter">
            <span className="visual-meter-bolt">⚡</span>
            <span className="visual-meter-display">07356</span>
            <span className="visual-meter-caption">kWh</span>
          </div>
          <span className="visual-orbit orbit-one" />
          <span className="visual-orbit orbit-two" />
        </div>
        <p className="login-panel-footer">Smart utilities for connected living</p>
      </section>

      <section className="login-form-panel">
        <div className="login-form-wrap">
          <div className="login-mobile-brand">
            <span className="brand-mark" aria-hidden="true">⚡</span>
            <span>WattWise</span>
          </div>
          <p className="login-welcome">WELCOME BACK</p>
          <h2>Sign in to your account</h2>
          <p className="login-description">
            Enter your administrator credentials to manage your community.
          </p>

          <form className="login-form" onSubmit={handleSubmit}>
            <label htmlFor="login-username">Username</label>
            <div className="login-input-wrap">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="8" r="4" />
                <path d="M5 21a7 7 0 0 1 14 0" />
              </svg>
              <input
                autoComplete="username"
                id="login-username"
                name="username"
                placeholder="Enter your username"
                type="text"
                required
              />
            </div>

            <div className="password-label-row">
              <label htmlFor="login-password">Password</label>
              <button
                className="forgot-password"
                onClick={() => setMessage("Password reset is not available yet. Please contact your system administrator.")}
                type="button"
              >
                Forgot password?
              </button>
            </div>
            <div className="login-input-wrap">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="4" y="10" width="16" height="11" rx="2" />
                <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
              </svg>
              <input
                autoComplete="current-password"
                id="login-password"
                name="password"
                placeholder="Enter your password"
                type={showPassword ? "text" : "password"}
                required
              />
              <button
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="password-visibility"
                onClick={() => setShowPassword((visible) => !visible)}
                type="button"
              >
                {showPassword ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" />
                    <path d="M9.9 5.2A10.7 10.7 0 0 1 12 5c5 0 8.5 4.5 9.5 7-.4 1-1.2 2.2-2.4 3.3M6.2 6.2C3.9 7.7 2.8 9.8 2.5 12c.5 1.2 3.9 7 9.5 7 1.1 0 2.1-.2 3-.6" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>

            {message && <p className="login-message" role="status">{message}</p>}

            <button className="login-submit" type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Signing In..." : "Sign In"}
              {!isSubmitting && <span aria-hidden="true">→</span>}
            </button>
          </form>

          <div className="login-security-note">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" />
              <path d="m9 12 2 2 4-4" />
            </svg>
            <span>Built for trusted community management</span>
          </div>

        </div>
        <p className="login-copyright">© 2026 WattWise <span>·</span> Community Admin Portal</p>
      </section>
    </main>
  );
}

function App() {
  const [user, setUser] = useState<LoginUser | null>(null);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [authMessage, setAuthMessage] = useState("");
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const apiBaseUrl = import.meta.env.VITE_API_URL?.replace(/\/+$/, "") ?? "";
  const [reading, setReading] = useState("");
  const [readings, setReadings] = useState<MeterReading[]>([]);
  const [isSyncingReadings, setIsSyncingReadings] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [isSyncError, setIsSyncError] = useState(false);
  const [isBillingSetupPending, setIsBillingSetupPending] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");
  const [readingSaveMessage, setReadingSaveMessage] = useState("");
  const [page, setPage] = useState<Page>("dashboard");
  const [apartmentTab, setApartmentTab] = useState<"list" | "import">("list");
  const [apartmentSearch, setApartmentSearch] = useState("");
  const [communityBlocks, setCommunityBlocks] = useState<CommunityBlock[]>([]);
  const [totalApartments, setTotalApartments] = useState(0);
  const [isLoadingApartments, setIsLoadingApartments] = useState(false);
  const [apartmentLoadError, setApartmentLoadError] = useState("");
  const [apartmentRefreshKey, setApartmentRefreshKey] = useState(0);
  const [readingBlock, setReadingBlock] = useState("A");
  const [apartmentIndex, setApartmentIndex] = useState(0);
  const [meterPhoto, setMeterPhoto] = useState("");
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [isOpeningCamera, setIsOpeningCamera] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [unitRate, setUnitRate] = useState("6.00");
  const [fixedCharge, setFixedCharge] = useState("0.00");
  const [otherCharges, setOtherCharges] = useState("0.00");
  const [isLoadingSetup, setIsLoadingSetup] = useState(false);
  const [isSavingSetup, setIsSavingSetup] = useState(false);
  const [setupMessage, setSetupMessage] = useState("");
  const availableReadingBlocks: RecordingBlock[] = communityBlocks.length > 0
    ? communityBlocks.map((block) => ({
        id: block.id,
        letter: block.id,
        name: block.name,
        apartments: block.apartments.length,
        flatNumbers: block.apartments
          .map((apartment) => apartment.flatNumber)
          .sort((first, second) => flatNumberCollator.compare(second, first))
      }))
    : readingBlocks;
  const selectedBlock =
    availableReadingBlocks.find((block) => block.letter === readingBlock) ?? availableReadingBlocks[0];
  const currentFlatNumber =
    selectedBlock.flatNumbers?.[apartmentIndex] ?? String(101 + apartmentIndex);
  const currentBlockCode = selectedBlock.name.replace(/^block\s+/i, "").trim();
  const currentApartment = `${currentBlockCode}-${currentFlatNumber}`;
  const completedApartments = new Set(
    readings
      .filter((item) => item.apartment.startsWith(`${currentBlockCode}-`))
      .map((item) => item.apartment)
  ).size;
  const apartmentQuery = apartmentSearch.trim().toLowerCase();
  const filteredCommunityBlocks = communityBlocks.filter((block) => {
    if (!apartmentQuery) return true;
    const blockCode = block.name.replace(/^block\s+/i, "").trim().toLowerCase();
    return (
      block.name.toLowerCase().includes(apartmentQuery) ||
      blockCode === apartmentQuery ||
      block.apartments.some((apartment) => {
        const flatNumber = apartment.flatNumber.toLowerCase();
        return (
          flatNumber.includes(apartmentQuery) ||
          `${blockCode}-${flatNumber}`.includes(apartmentQuery) ||
          `${block.name.toLowerCase()}-${flatNumber}`.includes(apartmentQuery)
        );
      })
    );
  });

  useEffect(() => {
    if (communityBlocks.length === 0) return;
    setReadingBlock((currentBlock) =>
      communityBlocks.some((block) => block.id === currentBlock)
        ? currentBlock
        : communityBlocks[0].id
    );
    setApartmentIndex(0);
  }, [communityBlocks]);

  useEffect(() => {
    let active = true;

    async function restoreSession() {
      let cachedUser: LoginUser | null = null;
      try {
        const cachedState = await db.appStates.get("lastUser");
        if (cachedState && isLoginUser(cachedState.user)) {
          cachedUser = cachedState.user;
          if (active) setUser(cachedUser);
        }
      } catch {
        if (active) setAuthMessage("Could not load the saved offline profile.");
      }

      if (!apiBaseUrl) {
        if (active) {
          setAuthMessage(
            cachedUser
              ? "Offline mode: showing data saved on this device. Connect to sync."
              : "Sign-in service is not configured. Set VITE_API_URL and restart the app."
          );
        }
        setIsCheckingSession(false);
        return;
      }

      try {
        const response = await fetch(`${apiBaseUrl}/api/auth/me`, {
          credentials: "include"
        });

        if (response.status === 401) {
          if (active) {
            setUser(null);
            setAuthMessage("Your server session has expired. Sign in again when connected.");
          }
          return;
        }

        const result: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const detail =
            typeof result === "object" &&
              result !== null &&
              "message" in result &&
              typeof result.message === "string"
              ? result.message
              : "Could not verify your saved session. Please try signing in.";
          if (active) setAuthMessage(detail);
          return;
        }

        if (
          typeof result !== "object" ||
          result === null ||
          !("success" in result) ||
          result.success !== true ||
          !("user" in result) ||
          !isLoginUser(result.user)
        ) {
          if (active) setAuthMessage("The server returned an unexpected session response. Please sign in again.");
          return;
        }

        if (active) {
          setUser(result.user);
          setAuthMessage("");
        }
        await db.appStates.put({ id: "lastUser", user: result.user });
      } catch {
        if (active) {
          if (cachedUser) {
            setAuthMessage("Offline mode: showing data saved on this device. Connect to sync.");
          } else {
            setAuthMessage("Could not verify your saved session. Check your connection and sign in again.");
          }
        }
      } finally {
        if (active) setIsCheckingSession(false);
      }
    }

    void restoreSession();
    return () => {
      active = false;
    };
  }, [apiBaseUrl]);

  useEffect(() => {
    if (!user) return;
    const communityId = user.communityId;

    let active = true;
    setReadings([]);
    setCommunityBlocks([]);
    setTotalApartments(0);
    setIsBillingSetupPending(false);
    setUnitRate("6.00");
    setFixedCharge("0.00");
    setOtherCharges("0.00");

    async function loadLocalData() {
      try {
        await db.transaction("rw", db.readings, async () => {
          const legacyReadings = await db.readings.filter((item) => !item.communityId).toArray();
          for (const item of legacyReadings) {
            await db.readings.put({ ...item, communityId });
          }
        });
        const [savedReadings, setup, apartmentCache] = await Promise.all([
          db.readings.where("communityId").equals(communityId).toArray(),
          getCommunityBillingSetup(communityId),
          db.apartmentCaches.get(communityId)
        ]);
        savedReadings.sort((first, second) => second.capturedAt - first.capturedAt);
        if (!active) return;
        setReadings(savedReadings);
        if (apartmentCache) {
          setCommunityBlocks(apartmentCache.blocks);
          setTotalApartments(apartmentCache.totalApartments);
        }
        if (setup) {
          setUnitRate(setup.unitRate.toFixed(2));
          setFixedCharge(setup.fixedCharge.toFixed(2));
          setOtherCharges(setup.otherCharges.toFixed(2));
          setIsBillingSetupPending(!setup.syncedAt);
        } else {
          setIsBillingSetupPending(false);
        }
      } catch {
        if (active) setError("Could not load saved data from this device.");
      }
    }

    void loadLocalData();

    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user || page !== "billing") return;
    const communityId = user.communityId;
    let active = true;
    setIsLoadingSetup(false);
    setSetupMessage("");

    async function loadBillingSetup() {
      try {
        const cachedSetup = await getCommunityBillingSetup(communityId);
        if (active && cachedSetup) {
          setUnitRate(cachedSetup.unitRate.toFixed(2));
          setFixedCharge(cachedSetup.fixedCharge.toFixed(2));
          setOtherCharges(cachedSetup.otherCharges.toFixed(2));
          setIsBillingSetupPending(!cachedSetup.syncedAt);
          setSetupMessage(
            cachedSetup.syncedAt
              ? "Showing the last billing setup saved on this device."
              : "Showing an unsynced billing setup saved on this device."
          );
        }

        if (!apiBaseUrl) {
          if (active && !cachedSetup) {
            setSetupMessage("No billing setup saved on this device yet. Connect and sync to download it.");
          }
          return;
        }

        if (active) setIsLoadingSetup(true);
        const response = await fetch(`${apiBaseUrl}/api/billing/setup`, {
          credentials: "include"
        });
        const result: unknown = await response.json().catch(() => null);

        if (!response.ok) {
          const message =
            typeof result === "object" &&
              result !== null &&
              "message" in result &&
              typeof result.message === "string"
              ? result.message
              : "Could not load billing setup.";
          throw new Error(message);
        }

        if (!isBillingSetupResponse(result)) {
          throw new Error("The server returned an unexpected billing setup response.");
        }

        if (!active) return;
        if (result.setup) {
          const setup: BillingSetup = {
            id: communityId,
            communityId,
            unitRate: result.setup.unitRate,
            fixedCharge: result.setup.fixedCharge,
            otherCharges: result.setup.otherCharges,
            updatedAt: Date.parse(result.setup.updatedAt),
            syncedAt: Date.now()
          };
          await db.billingSetups.put(setup);
          setIsBillingSetupPending(false);
          setUnitRate(result.setup.unitRate.toFixed(2));
          setFixedCharge(result.setup.fixedCharge.toFixed(2));
          setOtherCharges(result.setup.otherCharges.toFixed(2));
          setSetupMessage("Billing setup loaded from the backend and cached on this device.");
        } else {
          if (!cachedSetup) setSetupMessage("No saved billing setup yet. Enter the charges and save.");
        }
      } catch (loadError) {
        if (active) {
          setSetupMessage(
            `Could not refresh billing setup. ${loadError instanceof Error ? loadError.message : "Check your connection."} ` +
              "Any cached setup is still available."
          );
        }
      } finally {
        if (active) setIsLoadingSetup(false);
      }
    }

    void loadBillingSetup();
    return () => {
      active = false;
    };
  }, [apiBaseUrl, page, user]);

  useEffect(() => {
    if (!user || page !== "apartments" || apartmentTab !== "list") return;
    const communityId = user.communityId;
    let active = true;
    setIsLoadingApartments(false);
    setApartmentLoadError("");

    async function loadApartments() {
      try {
        const cached = await db.apartmentCaches.get(communityId);
        if (active && cached) {
          setCommunityBlocks(cached.blocks);
          setTotalApartments(cached.totalApartments);
        }

        if (!apiBaseUrl) {
          if (active && !cached) {
            setApartmentLoadError("No apartment list is saved on this device yet. Connect and sync to download it.");
          }
          return;
        }

        if (active) setIsLoadingApartments(true);
        const response = await fetch(`${apiBaseUrl}/api/apartments`, {
          credentials: "include"
        });
        const result: unknown = await response.json().catch(() => null);

        if (!response.ok) {
          const message =
            typeof result === "object" &&
              result !== null &&
              "message" in result &&
              typeof result.message === "string"
              ? result.message
              : "Could not load apartments.";
          throw new Error(message);
        }

        if (!isApartmentListResponse(result)) {
          throw new Error("The server returned an unexpected apartment list response.");
        }

        if (active) {
          setCommunityBlocks(result.blocks);
          setTotalApartments(result.totalApartments);
          const apartmentCache: ApartmentCache = {
            id: communityId,
            blocks: result.blocks,
            totalApartments: result.totalApartments,
            updatedAt: Date.now()
          };
          await db.apartmentCaches.put(apartmentCache);
        }
      } catch (loadError) {
        if (active) {
          setApartmentLoadError(
            `Could not refresh apartments. ${loadError instanceof Error ? loadError.message : "Check your connection."} ` +
              "Any cached list is still available."
          );
        }
      } finally {
        if (active) setIsLoadingApartments(false);
      }
    }

    void loadApartments();
    return () => {
      active = false;
    };
  }, [apiBaseUrl, apartmentRefreshKey, apartmentTab, page, user]);

  useEffect(() => {
    if (!cameraStream) return;

    if (videoRef.current) {
      videoRef.current.srcObject = cameraStream;
    }

    return () => {
      cameraStream.getTracks().forEach((track) => track.stop());
    };
  }, [cameraStream]);

  async function openMeterCamera() {
    setError("");

    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera access requires a supported browser and a secure connection (HTTPS or localhost).");
      return;
    }

    setIsOpeningCamera(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      });
      setCameraStream(stream);
    } catch (cameraError) {
      if (cameraError instanceof DOMException && cameraError.name === "NotAllowedError") {
        setError("Camera permission was denied. Allow camera access in your browser settings and try again.");
      } else if (cameraError instanceof DOMException && cameraError.name === "NotFoundError") {
        setError("No camera was found on this device.");
      } else {
        setError("Could not open the camera. Check camera permissions and try again.");
      }
    } finally {
      setIsOpeningCamera(false);
    }
  }

  function captureMeterPhoto() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setError("The camera is not ready yet. Please wait a moment and try again.");
      return;
    }

    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1024 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const context = canvas.getContext("2d");
      if (!context) {
        setError("Could not capture the photo. Please try again.");
        return;
      }

      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      let photo = canvas.toDataURL("image/jpeg", 0.72);
      if (photo.length > 3_500_000) {
        photo = canvas.toDataURL("image/jpeg", 0.5);
      }
      if (photo.length > 3_500_000) {
        setError("The captured photo is too large to sync. Please retake it in better lighting.");
        return;
      }
      setMeterPhoto(photo);
      setCameraStream(null);
      setError("");
    } catch {
      setError("Could not capture the photo. Please try again.");
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedApartment = currentApartment;
    const numericReading = Number(reading);

    if (reading === "" || !Number.isFinite(numericReading) || numericReading < 0) {
      setError("Enter a valid non-negative meter reading.");
      return;
    }

    setIsSaving(true);
    setError("");
    setReadingSaveMessage("");

    try {
      const activeUser = user;
      const newReading: MeterReading = {
        syncId: crypto.randomUUID(),
        communityId: activeUser?.communityId,
        apartment: trimmedApartment,
        reading: numericReading,
        capturedAt: Date.now(),
        ...(meterPhoto ? { photo: meterPhoto } : {})
      };
      const id = await db.readings.add(newReading);
      setReadings((currentReadings) =>
        [{ ...newReading, id }, ...currentReadings].sort(
          (first, second) => second.capturedAt - first.capturedAt
        )
      );

      let savedToBackend = false;
      let backendFailure = "";
      if (activeUser && apiBaseUrl) {
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 3000);
        try {
          const response = await fetch(`${apiBaseUrl}/api/readings/sync`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            signal: controller.signal,
            body: JSON.stringify({
              readings: [{
                syncId: newReading.syncId,
                apartment: newReading.apartment,
                reading: newReading.reading,
                capturedAt: newReading.capturedAt,
                ...(newReading.photo ? { photo: newReading.photo } : {})
              }]
            })
          });
          const result: unknown = await response.json().catch(() => null);
          if (!response.ok) {
            const message =
              typeof result === "object" &&
                result !== null &&
                "message" in result &&
                typeof result.message === "string"
                ? result.message
                : `Backend rejected the reading (${response.status}).`;
            throw new Error(message);
          }
          if (
            typeof result !== "object" ||
            result === null ||
            !("success" in result) ||
            result.success !== true ||
            !("syncedIds" in result) ||
            !Array.isArray(result.syncedIds) ||
            !result.syncedIds.includes(newReading.syncId)
          ) {
            throw new Error("The backend did not confirm saving this reading.");
          }

          const syncedAt = Date.now();
          await db.readings.update(id, { syncedAt });
          setReadings((currentReadings) =>
            currentReadings.map((item) =>
              item.id === id ? { ...item, syncedAt } : item
            )
          );
          savedToBackend = true;
        } catch (syncError) {
          backendFailure =
            syncError instanceof DOMException && syncError.name === "AbortError"
              ? "The database did not confirm within 3 seconds."
              : syncError instanceof Error
                ? syncError.message
                : "The backend could not confirm the save.";
        } finally {
          window.clearTimeout(timeoutId);
        }
      } else {
        backendFailure = "The app is offline or the sync service is not configured.";
      }

      setReadingSaveMessage(
        savedToBackend
          ? `Reading and photo saved on this device and synced to the database for ${newReading.apartment}.`
          : `Saved offline for ${newReading.apartment}. ${backendFailure} It will sync later.`
      );
      setReading("");
      setMeterPhoto("");
      setApartmentIndex((index) => Math.min(index + 1, selectedBlock.apartments - 1));
    } catch {
      setError("Could not save this reading. Please try again.");
    } finally {
      setIsSaving(false);
    }
  }

  function moveToApartment(index: number) {
    setApartmentIndex(Math.max(0, Math.min(index, selectedBlock.apartments - 1)));
    setReading("");
    setMeterPhoto("");
    setError("");
    setReadingSaveMessage("");
  }

  function skipApartment() {
    moveToApartment(apartmentIndex + 1);
  }

  if (isCheckingSession) {
    return (
      <main className="session-loading" aria-live="polite">
        <span className="session-spinner" aria-hidden="true" />
        <p>Loading...</p>
      </main>
    );
  }

  if (!user) {
    return (
      <LoginScreen
        apiBaseUrl={apiBaseUrl}
        initialMessage={authMessage}
        onLogin={(authenticatedUser) => {
          setAuthMessage("");
          setUser(authenticatedUser);
          void db.appStates
            .put({ id: "lastUser", user: authenticatedUser })
            .catch(() => setAuthMessage("Signed in, but could not save the offline profile."));
        }}
      />
    );
  }

  async function handleLogout() {
    if (!apiBaseUrl) {
      setAuthMessage("Sign-in service is not configured. Could not end the server session.");
      return;
    }

    setIsLoggingOut(true);
    setAuthMessage("");
    try {
      const response = await fetch(`${apiBaseUrl}/api/auth/logout`, {
        method: "POST",
        credentials: "include"
      });
      const result: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const detail =
          typeof result === "object" &&
            result !== null &&
            "message" in result &&
            typeof result.message === "string"
            ? result.message
            : "Could not sign out. Please try again.";
        setAuthMessage(detail);
        return;
      }

      setUser(null);
      setPage("dashboard");
      try {
        await db.appStates.delete("lastUser");
      } catch {
        setAuthMessage("Signed out, but could not clear the offline profile from this device.");
      }
    } catch {
      setAuthMessage("Could not connect to sign out. Please check your connection and try again.");
    } finally {
      setIsLoggingOut(false);
    }
  }

  async function handleSyncReadings() {
    const activeUser = user;
    if (!activeUser) {
      setIsSyncError(true);
      setSyncMessage("Sign in before syncing data.");
      return;
    }

    if (!apiBaseUrl) {
      setIsSyncError(true);
      setSyncMessage("Sync service is not configured. Data remains saved on this device.");
      return;
    }

    setIsSyncingReadings(true);
    setSyncMessage("");
    setIsSyncError(false);

    try {
      const localReadings = await db.readings.where("communityId").equals(activeUser.communityId).toArray();
      const pendingReadings = localReadings.filter((item) => !item.syncedAt);
      const localSetup = await getCommunityBillingSetup(activeUser.communityId);
      let syncedCount = 0;
      const batchSize = 2;

      for (let index = 0; index < pendingReadings.length; index += batchSize) {
        const batch = pendingReadings.slice(index, index + batchSize);
        const response = await fetch(`${apiBaseUrl}/api/readings/sync`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            readings: batch.map(({ syncId, apartment, reading: value, capturedAt, photo }) => ({
              syncId,
              communityId: activeUser.communityId,
              apartment,
              reading: value,
              capturedAt,
              ...(photo ? { photo } : {})
            }))
          })
        });
        const result: unknown = await response.json().catch(() => null);

        if (!response.ok) {
          const message =
            typeof result === "object" &&
              result !== null &&
              "message" in result &&
              typeof result.message === "string"
              ? result.message
              : "The server could not sync readings.";
          throw new Error(message);
        }

        if (
          typeof result !== "object" ||
          result === null ||
          !("success" in result) ||
          result.success !== true ||
          !("syncedIds" in result) ||
          !Array.isArray(result.syncedIds) ||
          !result.syncedIds.every((id: unknown) => typeof id === "string")
        ) {
          throw new Error("The server returned an unexpected sync response.");
        }

        const confirmedIds = result.syncedIds as string[];
        if (batch.some((item) => !confirmedIds.includes(item.syncId))) {
          throw new Error("The server did not confirm every reading in the batch.");
        }

        const syncedAt = Date.now();
        await db.readings
          .where("syncId")
          .anyOf(confirmedIds)
          .modify({ syncedAt });
        setReadings((currentReadings) =>
          currentReadings.map((item) =>
            confirmedIds.includes(item.syncId) ? { ...item, syncedAt } : item
          )
        );
        syncedCount += confirmedIds.length;
      }

      if (localSetup && !localSetup.syncedAt) {
        const response = await fetch(`${apiBaseUrl}/api/billing/setup`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            unitRate: localSetup.unitRate,
            fixedCharge: localSetup.fixedCharge,
            otherCharges: localSetup.otherCharges
          })
        });
        const result: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const message =
            typeof result === "object" &&
              result !== null &&
              "message" in result &&
              typeof result.message === "string"
              ? result.message
              : "Could not sync billing setup.";
          throw new Error(message);
        }
        if (!isBillingSetupResponse(result) || !result.setup) {
          throw new Error("The server returned an unexpected billing setup response.");
        }
        await db.billingSetups.put({
          id: activeUser.communityId,
          communityId: activeUser.communityId,
          unitRate: result.setup.unitRate,
          fixedCharge: result.setup.fixedCharge,
          otherCharges: result.setup.otherCharges,
          updatedAt: Date.parse(result.setup.updatedAt),
          syncedAt: Date.now()
        });
        setIsBillingSetupPending(false);
      }

      const billingResponse = await fetch(`${apiBaseUrl}/api/billing/setup`, {
        credentials: "include"
      });
      const billingResult: unknown = await billingResponse.json().catch(() => null);
      if (!billingResponse.ok || !isBillingSetupResponse(billingResult)) {
        const message =
          typeof billingResult === "object" &&
            billingResult !== null &&
            "message" in billingResult &&
            typeof billingResult.message === "string"
            ? billingResult.message
            : "Could not download the latest billing setup.";
        throw new Error(message);
      }
      if (billingResult.setup) {
        await db.billingSetups.put({
          id: activeUser.communityId,
          communityId: activeUser.communityId,
          unitRate: billingResult.setup.unitRate,
          fixedCharge: billingResult.setup.fixedCharge,
          otherCharges: billingResult.setup.otherCharges,
          updatedAt: Date.parse(billingResult.setup.updatedAt),
          syncedAt: Date.now()
        });
        setIsBillingSetupPending(false);
      }

      const apartmentsResponse = await fetch(`${apiBaseUrl}/api/apartments`, {
        credentials: "include"
      });
      const apartmentsResult: unknown = await apartmentsResponse.json().catch(() => null);
      if (!apartmentsResponse.ok || !isApartmentListResponse(apartmentsResult)) {
        const message =
          typeof apartmentsResult === "object" &&
            apartmentsResult !== null &&
            "message" in apartmentsResult &&
            typeof apartmentsResult.message === "string"
            ? apartmentsResult.message
            : "Could not download the latest apartment list.";
        throw new Error(message);
      }
      const apartmentCache: ApartmentCache = {
        id: activeUser.communityId,
        blocks: apartmentsResult.blocks,
        totalApartments: apartmentsResult.totalApartments,
        updatedAt: Date.now()
      };
      await db.apartmentCaches.put(apartmentCache);
      setCommunityBlocks(apartmentCache.blocks);
      setTotalApartments(apartmentCache.totalApartments);

      let offset = 0;
      let hasMore = true;
      const syncedAt = Date.now();
      while (hasMore) {
        const response = await fetch(
          `${apiBaseUrl}/api/readings/sync?offset=${offset}&limit=500`,
          { credentials: "include" }
        );
        const result: unknown = await response.json().catch(() => null);
        if (!response.ok || !isReadingsSyncResponse(result)) {
          const message =
            typeof result === "object" &&
              result !== null &&
              "message" in result &&
              typeof result.message === "string"
              ? result.message
              : "Could not download the latest readings.";
          throw new Error(message);
        }

        await db.transaction("rw", db.readings, async () => {
          for (const remote of result.readings) {
            const capturedAt = Date.parse(remote.capturedAt);
            if (!Number.isFinite(capturedAt)) {
              throw new Error("The server returned a reading with an invalid timestamp.");
            }
            const existing = await db.readings.where("syncId").equals(remote.syncId).first();
            if (existing && existing.communityId !== activeUser.communityId) {
              throw new Error("A local reading ID conflicts with another community's cached data.");
            }
            await db.readings.put({
              id: existing?.id,
              syncId: remote.syncId,
              communityId: activeUser.communityId,
              syncedAt,
              apartment: remote.apartment,
              reading: remote.reading,
              capturedAt,
              ...(existing?.photo?.startsWith("data:image/")
                ? { photo: existing.photo }
                : remote.photo?.startsWith("data:image/")
                  ? { photo: remote.photo }
                  : {})
            });
          }
        });

        offset += result.readings.length;
        hasMore = result.hasMore;
        if (hasMore && result.readings.length === 0) {
          throw new Error("The server returned an incomplete readings page.");
        }
      }

      const [savedReadings, latestSetup] = await Promise.all([
        db.readings.orderBy("capturedAt").reverse().toArray(),
        getCommunityBillingSetup(activeUser.communityId)
      ]);
      setReadings(savedReadings);
      if (latestSetup) {
        setUnitRate(latestSetup.unitRate.toFixed(2));
        setFixedCharge(latestSetup.fixedCharge.toFixed(2));
        setOtherCharges(latestSetup.otherCharges.toFixed(2));
        setIsBillingSetupPending(!latestSetup.syncedAt);
      }
      if (page === "apartments") setApartmentRefreshKey((key) => key + 1);
      setAuthMessage("");
      setIsSyncError(false);
      setSyncMessage(
        `Sync complete: ${syncedCount} pending ${syncedCount === 1 ? "reading" : "readings"} uploaded; ` +
          "latest backend apartments, readings, and billing setup downloaded. Local data is cached for offline use."
      );
    } catch (syncError) {
      setIsSyncError(true);
      setSyncMessage(
        `${syncError instanceof Error ? syncError.message : "Could not sync readings."} ` +
          "Your readings remain saved on this device; try again when connected."
      );
    } finally {
      setIsSyncingReadings(false);
    }
  }

  async function handleBillingSetupSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const activeUser = user;
    if (!activeUser) {
      setSetupMessage("Sign in before saving billing setup.");
      return;
    }
    const values = [unitRate, fixedCharge, otherCharges].map(Number);

    if (
      [unitRate, fixedCharge, otherCharges].some((value) => value.trim() === "") ||
      values.some(
        (value) =>
          !Number.isFinite(value) ||
          value < 0 ||
          value > 99999999.99 ||
          Math.abs(value * 100 - Math.round(value * 100)) >= 0.000001
      )
    ) {
      setSetupMessage("Enter valid charges up to ₹99,999,999.99 with no more than two decimal places.");
      return;
    }

    setIsSavingSetup(true);
    setSetupMessage("");

    try {
      const setup: BillingSetup = {
        id: activeUser.communityId,
        communityId: activeUser.communityId,
        unitRate: values[0],
        fixedCharge: values[1],
        otherCharges: values[2],
        updatedAt: Date.now()
      };
      await db.billingSetups.put(setup);
      setIsBillingSetupPending(true);
      setSetupMessage("Billing setup saved on this device. Use Sync now on the home screen to upload it.");
    } catch (saveError) {
      setSetupMessage(
        saveError instanceof Error
          ? `Could not save billing setup locally: ${saveError.message}`
          : "Could not save billing setup on this device."
      );
    } finally {
      setIsSavingSetup(false);
    }
  }

  const tiles: DashboardTile[] = [
    {
      title: "Apartments",
      description: "Manage 441 units",
      icon: "apartments",
      color: "blue",
      action: () => {
        setApartmentTab("list");
        setApartmentSearch("");
        setPage("apartments");
      }
    },
    {
      title: "Billing Setup",
      description: "Unit rate, charges",
      icon: "billing",
      color: "green",
      action: () => {
        setSetupMessage("");
        setPage("billing");
      }
    },
    {
      title: "Import Readings",
      description: "From Excel / CSV",
      icon: "import",
      color: "amber"
    },
    {
      title: "Record Readings",
      description: "Capture meter readings",
      icon: "readings",
      color: "purple",
      action: () => {
        setError("");
        setPage("readings");
      }
    },
    {
      title: "Export Billing",
      description: "For MyGate (Excel/CSV)",
      icon: "export",
      color: "blue"
    },
    {
      title: "Reports",
      description: "Consumption & billing",
      icon: "reports",
      color: "rose"
    }
  ];

  return (
    <main className="app-shell">
      {authMessage && <p className="session-notice" role="alert">{authMessage}</p>}
      <header className="topbar">
        {page === "dashboard" ? (
          <span className="menu-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M3 6h18M3 12h18M3 18h18" />
            </svg>
          </span>
        ) : (
          <button
            className="header-back"
            onClick={() => setPage("dashboard")}
            type="button"
            aria-label="Back to admin dashboard"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m15 18-6-6 6-6M9 12h12" />
            </svg>
          </button>
        )}
        <a
          className="brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            setPage("dashboard");
          }}
          aria-label="WattWise Admin home"
        >
          <span className="brand-mark" aria-hidden="true">⚡</span>
          <span className="brand-copy">
            <strong>WattWise</strong>
            <span>
              {page === "billing"
                ? "Billing Setup"
                : page === "readings"
                  ? "Record Readings"
                  : page === "apartments"
                    ? "Apartments"
                    : "Admin"}
            </span>
          </span>
        </a>
        <button
          className="profile-icon profile-button"
          disabled={isLoggingOut}
          onClick={() => void handleLogout()}
          title={`Signed in as ${user.name}. Click to sign out.`}
          type="button"
          aria-label={isLoggingOut ? "Signing out" : `Sign out ${user.name}`}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="9" r="3" />
            <path d="M6.8 18c1.2-2.1 3-3 5.2-3s4 .9 5.2 3" />
          </svg>
        </button>
      </header>

      {page === "dashboard" ? (
        <div className="dashboard">
          <section className="billing-cycle" aria-label="Current billing cycle">
            <span className="calendar-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M16 3v4M8 3v4M3 10h18" />
                <path d="M8 14h.01M12 14h.01" />
              </svg>
            </span>
            <span className="cycle-copy">
              <strong>Nov 2026</strong>
              <span>Billing Cycle</span>
            </span>
            <span className="cycle-status">Active</span>
            <span className="chevron" aria-hidden="true" />
          </section>

          <section className="tile-grid" aria-label="Admin tools">
            {tiles.map((tile) => {
              const content = (
                <>
                  <Icon name={tile.icon} />
                  <strong>{tile.title}</strong>
                  <span>{tile.description}</span>
                </>
              );

              return tile.action ? (
                <button
                  className={`dashboard-tile tile-${tile.color}`}
                  key={tile.title}
                  onClick={tile.action}
                  type="button"
                >
                  {content}
                </button>
              ) : (
                <article className={`dashboard-tile tile-${tile.color}`} key={tile.title}>
                  {content}
                </article>
              );
            })}
          </section>

          <section className="progress-card" aria-labelledby="progress-title">
            <div className="progress-heading">
              <h1 id="progress-title">Reading Progress</h1>
              <strong>28.3%</strong>
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-label="Apartments with completed readings"
              aria-valuenow={125}
              aria-valuemin={0}
              aria-valuemax={441}
            >
              <span />
            </div>
            <p>125 of 441 apartments completed</p>
          </section>

          <section className="sync-card" aria-label="Sync saved readings">
            <div className="sync-card-copy">
              <strong>Reading Sync</strong>
              <span>
                {readings.filter((item) => !item.syncedAt).length + Number(isBillingSetupPending)} pending changes ·
                {" "}{readings.filter((item) => item.syncedAt).length} synced readings
              </span>
            </div>
            <button
              className="sync-button"
              disabled={isSyncingReadings}
              onClick={() => void handleSyncReadings()}
              type="button"
            >
              {isSyncingReadings ? "Syncing..." : "Sync now"}
            </button>
            {syncMessage && (
              <p className={isSyncError ? "sync-message is-error" : "sync-message"} role={isSyncError ? "alert" : "status"}>
                {syncMessage}
              </p>
            )}
          </section>
        </div>
      ) : page === "readings" ? (
        <div className="recording-page">
          <section className="recording-cycle" aria-label="Current billing month">
            <span className="calendar-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M16 3v4M8 3v4M3 10h18" />
                <path d="M8 14h.01M12 14h.01" />
              </svg>
            </span>
            <span className="cycle-copy">
              <strong>Nov 2026</strong>
              <span>Billing Month</span>
            </span>
            <label className="block-select">
              <span className="sr-only">Select block</span>
              <select
                value={readingBlock}
                onChange={(event) => {
                  setReadingBlock(event.target.value);
                  setApartmentIndex(0);
                  setReading("");
                  setMeterPhoto("");
                  setError("");
                  setReadingSaveMessage("");
                }}
              >
                {availableReadingBlocks.map((block) => (
                  <option key={block.letter} value={block.letter}>
                    {block.name}
                  </option>
                ))}
              </select>
            </label>
            <span className="select-chevron" aria-hidden="true" />
          </section>

          <section className="apartment-navigator" aria-label="Current apartment">
            <button
              aria-label="Previous apartment"
              disabled={apartmentIndex === 0}
              onClick={() => moveToApartment(apartmentIndex - 1)}
              type="button"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <div>
              <strong>{currentApartment}</strong>
              <span>{apartmentIndex + 1} of {selectedBlock.apartments} · {selectedBlock.name}</span>
            </div>
            <button
              aria-label="Next apartment"
              disabled={apartmentIndex >= selectedBlock.apartments - 1}
              onClick={() => moveToApartment(apartmentIndex + 1)}
              type="button"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m9 18 6-6-6-6" />
              </svg>
            </button>
          </section>

          <form className="recording-form" onSubmit={handleSubmit}>
            <section className="current-reading-card">
              <label htmlFor="reading-value">
                <span aria-hidden="true">⚡</span>
                Current Reading (Units)
              </label>
              <input
                autoFocus
                id="reading-value"
                name="reading"
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                placeholder="Enter meter reading"
                value={reading}
                onChange={(event) => {
                  setReading(event.target.value);
                  setError("");
                  setReadingSaveMessage("");
                }}
                required
              />
            </section>

            <section className="meter-photo-card" aria-labelledby="meter-photo-heading">
              <h2 id="meter-photo-heading">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 7h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
                Meter Photo
              </h2>
              <button
                className={`photo-picker ${meterPhoto ? "has-photo" : ""}`}
                disabled={isOpeningCamera}
                onClick={openMeterCamera}
                type="button"
              >
                {meterPhoto ? (
                  <>
                    <img src={meterPhoto} alt={`Meter for ${currentApartment}`} />
                    <span className="photo-confirmation" aria-label="Photo attached">✓</span>
                  </>
                ) : (
                  <>
                    <span className="photo-placeholder-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <path d="M4 7h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
                        <circle cx="12" cy="13" r="4" />
                      </svg>
                    </span>
                    <span>{isOpeningCamera ? "Opening camera..." : "Tap to open camera"}</span>
                  </>
                )}
              </button>
            </section>

            {error && <p className="form-error" role="alert">{error}</p>}
            {readingSaveMessage && (
              <p className="reading-save-message" role="status">{readingSaveMessage}</p>
            )}

            <div className="recording-actions">
              <button
                className="skip-reading"
                disabled={isSaving || apartmentIndex >= selectedBlock.apartments - 1}
                onClick={skipApartment}
                type="button"
              >
                Skip
              </button>
              <button className="save-next" type="submit" disabled={isSaving}>
                {isSaving ? "Saving..." : "Save & Next"}
                <span aria-hidden="true">›</span>
              </button>
            </div>
          </form>

          <section className="recording-progress" aria-label="Block reading progress">
            <div>
              <span className="completed-check" aria-hidden="true">✓</span>
              <strong>{completedApartments}</strong> Completed
            </div>
            <span className="progress-divider" aria-hidden="true" />
            <div>
              <strong>{selectedBlock.apartments - completedApartments}</strong> Pending
            </div>
          </section>
        </div>
      ) : page === "apartments" ? (
        <div className="apartments-page">
          <div className="apartment-tabs" role="tablist" aria-label="Apartment tools">
            <button
              aria-selected={apartmentTab === "list"}
              className={`apartment-tab ${apartmentTab === "list" ? "is-active" : ""}`}
              id="apartment-list-tab"
              onClick={() => setApartmentTab("list")}
              role="tab"
              type="button"
            >
              <Icon name="apartments" />
              Apartment List
            </button>
            <button
              aria-selected={apartmentTab === "import"}
              className={`apartment-tab ${apartmentTab === "import" ? "is-active" : ""}`}
              id="apartment-import-tab"
              onClick={() => setApartmentTab("import")}
              role="tab"
              type="button"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
              </svg>
              Import Apartments
            </button>
          </div>

          <section className="apartment-stats" aria-label="Apartment summary">
            <div className="apartment-stat">
              <span className="stat-icon stat-icon-total" aria-hidden="true">
                <Icon name="apartments" />
              </span>
              <span>
                <span className="stat-label">Total Apartments</span>
                <strong>{isLoadingApartments ? "…" : totalApartments}</strong>
              </span>
            </div>
            <span className="stats-divider" aria-hidden="true" />
            <div className="apartment-stat">
              <span className="stat-icon stat-icon-blocks" aria-hidden="true">
                <Icon name="billing" />
              </span>
              <span>
                <span className="stat-label">Blocks</span>
                <strong>{isLoadingApartments ? "…" : communityBlocks.length}</strong>
              </span>
            </div>
          </section>

          {apartmentTab === "list" ? (
            <section
              aria-labelledby="apartment-list-tab"
              className="apartment-list-panel"
              role="tabpanel"
            >
              <label className="apartment-search">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="10.8" cy="10.8" r="7.2" />
                  <path d="m16 16 5 5" />
                </svg>
                <input
                  type="search"
                  value={apartmentSearch}
                  onChange={(event) => setApartmentSearch(event.target.value)}
                  placeholder="Search block or apartment (e.g. A-102)"
                  aria-label="Search block or apartment"
                />
              </label>

              <div className="block-list">
                {apartmentLoadError && communityBlocks.length > 0 && (
                  <p className="apartment-empty" role="status">{apartmentLoadError}</p>
                )}
                {isLoadingApartments && communityBlocks.length === 0 ? (
                  <p className="apartment-empty" role="status">Loading apartments…</p>
                ) : apartmentLoadError && communityBlocks.length === 0 ? (
                  <p className="apartment-empty" role="alert">{apartmentLoadError}</p>
                ) : (
                  <>
                    {filteredCommunityBlocks.map((block, index) => {
                        const colors = ["blue", "green", "amber", "purple"];
                        const blockCode = block.name.replace(/^block\s+/i, "").trim();
                        return (
                          <article className="block-card" key={block.id}>
                            <span className={`block-letter block-letter-${colors[index % colors.length]}`}>
                              {blockCode.charAt(0).toUpperCase() || "#"}
                            </span>
                            <span className="block-copy">
                              <strong>{block.name}</strong>
                              <span>{block.apartments.length} apartments</span>
                            </span>
                            <span className="block-chevron" aria-hidden="true" />
                          </article>
                        );
                      })}
                    {communityBlocks.length === 0 && (
                      <p className="apartment-empty">No apartments have been added to this community yet.</p>
                    )}
                    {communityBlocks.length > 0 && filteredCommunityBlocks.length === 0 && (
                        <p className="apartment-empty">No apartments match “{apartmentSearch}”.</p>
                      )}
                  </>
                )}
              </div>

              <ApartmentImportCard
                apiBaseUrl={apiBaseUrl}
                onImported={() => setApartmentRefreshKey((key) => key + 1)}
              />
            </section>
          ) : (
            <section
              aria-labelledby="apartment-import-tab"
              className="apartment-import-panel"
              role="tabpanel"
            >
              <ApartmentImportCard
                apiBaseUrl={apiBaseUrl}
                onImported={() => setApartmentRefreshKey((key) => key + 1)}
              />
              <p className="import-note">
                Expected columns: <strong>Block Name</strong> and <strong>Flat Number</strong>.
                Existing apartments and duplicate rows are skipped; missing blocks are created automatically.
              </p>
            </section>
          )}
        </div>
      ) : (
        <div className="billing-page">
          <section className="billing-cycle billing-cycle-detail" aria-label="Current billing month">
            <span className="calendar-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M16 3v4M8 3v4M3 10h18" />
                <path d="M8 14h.01M12 14h.01" />
              </svg>
            </span>
            <span className="cycle-copy">
              <strong>Nov 2026</strong>
              <span>Billing Month</span>
            </span>
            <span className="cycle-status">Active</span>
            <span className="chevron" aria-hidden="true" />
          </section>

          <form className="billing-form" onSubmit={handleBillingSetupSubmit}>
            <div className="charge-row">
              <span className="charge-icon charge-icon-rate" aria-hidden="true">⚡</span>
              <label className="charge-label" htmlFor="unit-rate">
                <strong>Unit Rate</strong>
                <span>Electricity rate per unit (₹)</span>
              </label>
              <span className="currency-input">
                <span aria-hidden="true">₹</span>
                <input
                  disabled={isLoadingSetup}
                  id="unit-rate"
                  name="unitRate"
                  type="number"
                  min="0"
                  step="0.01"
                  value={unitRate}
                  onChange={(event) => {
                    setUnitRate(event.target.value);
                    setSetupMessage("");
                  }}
                  aria-label="Electricity rate per unit in rupees"
                />
              </span>
            </div>

            <div className="charge-row">
              <span className="charge-icon charge-icon-fee" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5" />
                </svg>
              </span>
              <label className="charge-label" htmlFor="fixed-charge">
                <strong>Fixed Charge</strong>
              </label>
              <span className="info-icon" title="A fixed amount added to each apartment bill" aria-label="A fixed amount added to each apartment bill">i</span>
              <span className="currency-input">
                <span aria-hidden="true">₹</span>
                <input
                  disabled={isLoadingSetup}
                  id="fixed-charge"
                  name="fixedCharge"
                  type="number"
                  min="0"
                  step="0.01"
                  value={fixedCharge}
                  onChange={(event) => {
                    setFixedCharge(event.target.value);
                    setSetupMessage("");
                  }}
                  aria-label="Fixed charge in rupees"
                />
              </span>
            </div>

            <div className="charge-row">
              <span className="charge-icon charge-icon-fee" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5" />
                </svg>
              </span>
              <label className="charge-label" htmlFor="other-charges">
                <strong>Other Charges</strong>
              </label>
              <span className="info-icon" title="Additional charges added to each apartment bill" aria-label="Additional charges added to each apartment bill">i</span>
              <span className="currency-input">
                <span aria-hidden="true">₹</span>
                <input
                  disabled={isLoadingSetup}
                  id="other-charges"
                  name="otherCharges"
                  type="number"
                  min="0"
                  step="0.01"
                  value={otherCharges}
                  onChange={(event) => {
                    setOtherCharges(event.target.value);
                    setSetupMessage("");
                  }}
                  aria-label="Other charges in rupees"
                />
              </span>
            </div>

            <section className="calculation-card" aria-live="polite">
              <span className="calculation-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <rect x="4" y="3" width="16" height="18" rx="2" />
                  <path d="M8 7h8M8 11h3M8 15h.01M8 18h.01M13 11h3v7h-3z" />
                </svg>
              </span>
              <div>
                <strong>Bill Calculation</strong>
                <p>
                  Bill = (Units × ₹{(Number(unitRate) || 0).toFixed(2)}) + ₹
                  {(Number(fixedCharge) || 0).toFixed(2)} + ₹
                  {(Number(otherCharges) || 0).toFixed(2)}
                </p>
              </div>
            </section>

            {isLoadingSetup && <p className="setup-message" role="status">Loading billing setup...</p>}
            {setupMessage && (
              <p className={setupMessage.startsWith("No saved") || setupMessage.startsWith("Billing setup saved") ? "setup-message" : "setup-message setup-error"} role="status">
                {setupMessage}
              </p>
            )}

            <button className="save-setup-button" type="submit" disabled={isSavingSetup || isLoadingSetup}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 3h12l4 4v14H3V3h2ZM7 3v6h10V3M7 21v-8h10v8" />
              </svg>
              {isLoadingSetup ? "Loading..." : isSavingSetup ? "Saving..." : "Save Billing Setup"}
            </button>
          </form>
        </div>
      )}
      {cameraStream && (
        <div className="camera-overlay" role="presentation">
          <section
            aria-labelledby="camera-title"
            aria-modal="true"
            className="camera-dialog"
            role="dialog"
          >
            <div className="camera-dialog-heading">
              <h2 id="camera-title">Meter Photo</h2>
              <button
                aria-label="Close camera"
                className="camera-close"
                onClick={() => setCameraStream(null)}
                type="button"
              >
                ×
              </button>
            </div>
            <video
              autoPlay
              className="camera-preview"
              playsInline
              ref={videoRef}
            />
            <p>Position the meter inside the frame, then take a photo.</p>
            <div className="camera-actions">
              <button
                className="camera-cancel"
                onClick={() => setCameraStream(null)}
                type="button"
              >
                Cancel
              </button>
              <button className="camera-capture" onClick={captureMeterPhoto} type="button">
                Take Photo
              </button>
            </div>
          </section>
        </div>
      )}
      <footer>WattWise <span>·</span> Offline-ready</footer>
    </main>
  );
}

export default App;
