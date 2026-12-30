"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import Logo from "../components/Logo";
import ThemeToggle from "../components/ThemeToggle";
import { MODULES, moduleHref } from "@/lib/modules";
import {
  ApiError,
  clearPortalPassword,
  clearToken,
  getPortalPassword,
  getPortalSnapshot,
  getToken,
  me,
  portalCaptcha,
  portalConnect,
  portalDisconnect,
  portalSyncCaptcha,
  setPortalPassword,
  setToken,
  type CaptchaImage,
  type PortalAccount,
  type User,
} from "@/lib/api";

type Phase = "loading" | "locked" | "open";

const BRIDGE_DOMAIN = "@cuims.campusgear.local";

function messageFrom(err: unknown, fallback: string): string {
  return err instanceof ApiError && err.message ? err.message : fallback;
}

function formatWhen(value: string | null): string {
  if (!value) return "Not synced yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function syncStatusLabel(status: string | undefined): string {
  const s = (status ?? "").toLowerCase();
  return s === "synced" || s === "success" || s === "ok" ? "Synced" : "Not synced";
}

function stripBridgeDomain(value: string): string {
  const at = value.indexOf(BRIDGE_DOMAIN);
  return at > 0 ? value.slice(0, at) : value;
}

function LockerIcon() {
  return (
    <svg
      width="30"
      height="30"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M12 3v18" />
      <circle cx="10" cy="12" r="0.9" />
      <circle cx="14" cy="12" r="0.9" />
    </svg>
  );
}

export default function PortalPage() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [token, setTokenState] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [account, setAccount] = useState<PortalAccount | null>(null);
  const [started, setStarted] = useState(false);

  // Step 1 — connect
  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [staySignedIn, setStaySignedIn] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  // Step 2 — CAPTCHA image
  const [captcha, setCaptcha] = useState<CaptchaImage | null>(null);
  const [loadingCaptcha, setLoadingCaptcha] = useState(false);
  const [captchaError, setCaptchaError] = useState<string | null>(null);

  // Step 3 — CAPTCHA answer + sync
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncSuccess, setSyncSuccess] = useState(false);

  // Step 4 — disconnect
  const [disconnecting, setDisconnecting] = useState(false);

  // Which session already had its CAPTCHA auto-loaded.
  const autoCaptchaFor = useRef<string | null>(null);

  const refreshAccount = useCallback(async (authToken: string) => {
    try {
      const snapshot = await getPortalSnapshot(authToken);
      if (snapshot.account) setAccount(snapshot.account);
    } catch {
      // Keep the account details we already have; the page stays usable.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      const stored = getToken();
      if (!stored) {
        if (!cancelled) setPhase("locked");
        return;
      }
      try {
        const profile = await me(stored);
        if (cancelled) return;
        setTokenState(stored);
        // Restore saved password (only set when "stay signed in" was checked)
        const savedPassword = getPortalPassword();
        if (savedPassword) setPassword(savedPassword);
        setUser(profile);
        setPhase("open");
        void refreshAccount(stored);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          clearToken();
          setPhase("locked");
        } else {
          setTokenState(stored);
          setPhase("open");
        }
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [refreshAccount]);

  const effectiveAccount: PortalAccount | null =
    account ??
    (token
      ? {
          portal_name: "CUIMS",
          portal_user_id: stripBridgeDomain(user?.portal_user_id || "") || userId.trim(),
          sync_status: "not_synced",
          last_sync_at: null,
        }
      : null);

  const effectiveUserId =
    account?.portal_user_id || userId.trim() || stripBridgeDomain(user?.portal_user_id || "");

  async function handleConnect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConnectError(null);

    const trimmed = userId.trim();
    if (!trimmed || !password) {
      setConnectError("Enter your CUIMS user ID and password.");
      return;
    }

    setConnecting(true);
    try {
      const result = await portalConnect({
        portal_user_id: trimmed,
        password,
        stay_logged_in: staySignedIn,
      });
      setToken(result.access_token);
      setTokenState(result.access_token);
      // Persist password so resync works on reload (only when "stay signed in")
      if (staySignedIn) setPortalPassword(password); else clearPortalPassword();
      setUser({ id: "", portal_user_id: trimmed });
      setAccount({
        portal_name: "CUIMS",
        portal_user_id: trimmed,
        sync_status: "not_synced",
        last_sync_at: null,
      });
      autoCaptchaFor.current = null;
      setCaptcha(null);
      setCaptchaAnswer("");
      setCaptchaError(null);
      setSyncError(null);
      setSyncSuccess(false);
      setPhase("open");
      void refreshAccount(result.access_token);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 400 || err.status === 401 || err.status === 403)) {
        setConnectError("That user ID or password didn't match.");
      } else {
        setConnectError(messageFrom(err, "Something went wrong. Please try again."));
      }
    } finally {
      setConnecting(false);
    }
  }

  const fetchCaptcha = useCallback(async (authToken: string | null) => {
    setCaptchaError(null);
    if (!authToken) {
      setCaptchaError("Connect your college portal first.");
      return;
    }
    setLoadingCaptcha(true);
    try {
      const image = await portalCaptcha(authToken);
      setCaptcha(image);
      setCaptchaAnswer("");
      setSyncError(null);
      setSyncSuccess(false);
    } catch (err) {
      setCaptcha(null);
      if (err instanceof ApiError && err.status === 500) {
        setCaptchaError("CUIMS is busy or temporarily unavailable. Please try again in a few minutes.");
      } else if (err instanceof ApiError && err.status === 400) {
        setCaptchaError(messageFrom(err, "Please connect your CUIMS credentials first."));
      } else {
        setCaptchaError(messageFrom(err, "The CAPTCHA image didn't load. Try again."));
      }
    } finally {
      setLoadingCaptcha(false);
    }
  }, []);

  // Load the CAPTCHA automatically as soon as the portal opens: on page load
  // with a saved session and right after connecting in Step 1.
  useEffect(() => {
    if (phase !== "open" || !token) return;
    if (autoCaptchaFor.current === token) return;
    autoCaptchaFor.current = token;
    void fetchCaptcha(token);
  }, [phase, token, fetchCaptcha]);

  async function handleSyncCaptcha(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSyncError(null);
    setSyncSuccess(false);
    if (!captcha) return;

    const answer = captchaAnswer.trim();
    if (!answer) {
      setSyncError("That code didn't match. Try again.");
      return;
    }

    setSyncing(true);
    try {
      const result = await portalSyncCaptcha({
        portal_user_id: effectiveUserId,
        password,
        captcha_answer: answer,
        captcha_nonce: captcha.nonce,
      });
      const status = (result.sync_status ?? "").toLowerCase();
      if (status === "synced" || status === "success" || status === "ok" || result.automated === true) {
        setSyncSuccess(true);
        if (token) void refreshAccount(token);
      } else if (status === "captcha_required" || status === "") {
        setSyncError("That code didn't match. Try again.");
      } else {
        setSyncError(result.message?.trim() || "That code didn't match. Try again.");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 500) {
        setSyncError("CUIMS is busy or temporarily unavailable. Please try again in a few minutes.");
      } else if (err instanceof ApiError && err.status === 400) {
        setSyncError(messageFrom(err, "That code didn't match. Try again."));
      } else {
        setSyncError(messageFrom(err, "Something went wrong. Please try again."));
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      if (token) await portalDisconnect(token);
    } catch {
      // Clear the local session even if the server call fails.
    } finally {
      clearToken();      clearPortalPassword();      setTokenState(null);
      setUser(null);
      setAccount(null);
      setUserId("");
      setPassword("");
      setStaySignedIn(true);
      setConnectError(null);
      autoCaptchaFor.current = null;
      setCaptcha(null);
      setCaptchaAnswer("");
      setCaptchaError(null);
      setSyncError(null);
      setSyncSuccess(false);
      setStarted(false);
      setPhase("locked");
      setDisconnecting(false);
    }
  }

  return (
    <div className="portal-page">
      <header className="portal-topbar">
        <Logo />
        <ThemeToggle />
      </header>
      <main className="container portal-column">
        <Link href="/" className="portal-back">
          <span aria-hidden="true">←</span> Back
        </Link>
        <div className="portal-head">
          <h1>Connect CUIMS</h1>
        </div>

        {phase === "loading" && (
          <div className="loading-row" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            Loading your portal…
          </div>
        )}

        {/* Empty state before Step 1 */}
        {phase === "locked" && !started && (
          <div className="card panel-print empty-card step-fade">
            <span className="empty-icon" aria-hidden="true">
              <LockerIcon />
            </span>
            <h2>Not connected yet</h2>
            <p>Link your CUIMS portal to sync attendance and marks automatically.</p>
            <button type="button" className="btn-primary" onClick={() => setStarted(true)}>
              Connect CUIMS
            </button>
          </div>
        )}

        {/* Step 1 — connect */}
        {phase === "locked" && started && (
          <section className="step-card step-fade" aria-labelledby="step1-label">
            <p className="step-label" id="step1-label">
              STEP 1 · Connect your college portal
            </p>
            <form onSubmit={handleConnect} noValidate>
              <div className="field">
                <label className="field-label" htmlFor="portal-user-id">
                  CUIMS User ID
                </label>
                <input
                  id="portal-user-id"
                  name="portal-user-id"
                  className="input"
                  type="text"
                  placeholder="e.g. 21CS001"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="portal-password">
                  Password
                </label>
                <input
                  id="portal-password"
                  name="portal-password"
                  className="input"
                  type="password"
                  placeholder="••••••••"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={staySignedIn}
                  onChange={(e) => setStaySignedIn(e.target.checked)}
                />
                <span>Stay logged in</span>
              </label>
              <div aria-live="polite">
                {connectError && (
                  <p className="error-text" role="alert">
                    {connectError}
                  </p>
                )}
              </div>
              <div className="step-actions">
                <button type="submit" className="btn-primary" disabled={connecting}>
                  {connecting ? (
                    <>
                      <span className="spinner" aria-hidden="true" />
                      Connecting…
                    </>
                  ) : (
                    "Connect"
                  )}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Step 2 — CAPTCHA image (loads automatically) */}
        {phase === "open" && (
          <section className="step-card step-card--featured step-fade" aria-labelledby="step2-label">
            <p className="step-label" id="step2-label">
              STEP 2 · CAPTCHA image
            </p>
            <p className="step-note">CUIMS shows a CAPTCHA. The image loads automatically.</p>
            {(captcha || !captchaError) && (
              <div className="captcha-wrap">
                <div className="captcha-panel">
                  <div className="captcha-panel-inner">
                    {captcha ? (
                      <img
                        className="captcha-image"
                        src={captcha.image}
                        alt="CAPTCHA challenge image"
                      />
                    ) : (
                      <div className="captcha-loading" role="status" aria-live="polite">
                        <span className="spinner" aria-hidden="true" />
                        Loading CAPTCHA…
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
            {(captcha || captchaError) && (
              <div className="step-actions">
                {captcha ? (
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() => void fetchCaptcha(token)}
                    disabled={loadingCaptcha}
                  >
                    {loadingCaptcha ? (
                      <>
                        <span className="spinner" aria-hidden="true" />
                        Refreshing…
                      </>
                    ) : (
                      "Refresh image"
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void fetchCaptcha(token)}
                    disabled={loadingCaptcha}
                  >
                    Try loading again
                  </button>
                )}
              </div>
            )}
            <div aria-live="polite">
              {captchaError && (
                <p className="error-text" role="alert">
                  {captchaError}
                </p>
              )}
            </div>
          </section>
        )}

        {/* Step 3 — CAPTCHA answer */}
        {phase === "open" && captcha && (
          <section className="step-card step-fade" aria-labelledby="step3-label">
            <p className="step-label" id="step3-label">
              STEP 3 · Enter the CAPTCHA code
            </p>
            <form onSubmit={handleSyncCaptcha} noValidate>
              <div className="field">
                <label className="field-label" htmlFor="captcha-answer">
                  CAPTCHA code
                </label>
                <input
                  id="captcha-answer"
                  name="captcha-answer"
                  className="input"
                  type="text"
                  placeholder="Type the 6 characters shown"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={12}
                  value={captchaAnswer}
                  onChange={(e) => setCaptchaAnswer(e.target.value)}
                  required
                />
              </div>
              <div aria-live="polite">
                {syncSuccess && (
                  <p className="success-text" role="status">
                    <span className="inline-check" aria-hidden="true">
                      ✓
                    </span>
                    Records synced.
                  </p>
                )}
                {syncError && (
                  <p className="error-text" role="alert">
                    {syncError}
                  </p>
                )}
              </div>
              <div className="step-actions">
                <button type="submit" className="btn-primary" disabled={syncing}>
                  {syncing ? (
                    <>
                      <span className="spinner" aria-hidden="true" />
                      Syncing…
                    </>
                  ) : (
                    "Sync records"
                  )}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Step 4 — your portal account */}
        {phase === "open" && effectiveAccount && (
          <section className="step-card step-fade" aria-labelledby="step4-label">
            <p className="step-label" id="step4-label">
              STEP 4 · Your Portal Account
            </p>
            <dl className="account-grid">
              <div className="account-row">
                <dt>Portal name</dt>
                <dd>{effectiveAccount.portal_name || "CUIMS"}</dd>
              </div>
              <div className="account-row">
                <dt>Portal user ID</dt>
                <dd>{effectiveAccount.portal_user_id || "—"}</dd>
              </div>
              <div className="account-row">
                <dt>Sync status</dt>
                <dd>{syncStatusLabel(effectiveAccount.sync_status)}</dd>
              </div>
              <div className="account-row">
                <dt>Last synced at</dt>
                <dd>{formatWhen(effectiveAccount.last_sync_at)}</dd>
              </div>
            </dl>
            <div className="step-actions">
              <button
                type="button"
                className="btn-outline"
                onClick={handleDisconnect}
                disabled={disconnecting}
              >
                {disconnecting ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    Disconnecting…
                  </>
                ) : (
                  "Disconnect"
                )}
              </button>
            </div>
          </section>
        )}

        {/* Your toolkit — every module unlocks once connected */}
        {phase === "open" && (
          <section className="step-card step-fade" aria-labelledby="portal-toolkit-title">
            <p className="step-label">YOUR TOOLKIT</p>
            <h2 id="portal-toolkit-title">Your modules are ready</h2>
            <p className="step-note">
              You&apos;re connected
              {effectiveUserId ? ` as ${effectiveUserId}` : ""}. Every Campus Gear module is
              unlocked — open any one below.
            </p>
            <div className="step-actions">
              <Link href="/modules" className="btn-primary">
                Open the toolkit
              </Link>
            </div>
            <ul className="mod-toolkit-grid">
              {MODULES.map((m) => (
                <li key={m.id}>
                  <Link href={moduleHref(m)} className="mod-toolkit-link">
                    <span className="mod-toolkit-title">{m.title}</span>
                    <span className="muted mod-toolkit-sub">{m.subtitle}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
