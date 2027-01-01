"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Logo from "../components/Logo";
import PortalConnectForm from "../components/PortalConnectForm";
import { PortalSnapshotList } from "../components/PortalRecords";
import PortalVerification from "../components/PortalVerification";
import ThemeToggle from "../components/ThemeToggle";
import { MODULES, moduleHref } from "@/lib/modules";
import {
  ApiError,
  clearToken,
  displayPortalId,
  getPortalSnapshot,
  getToken,
  isPersistentSession,
  portalDisconnect,
  portalSyncSucceeded,
  type PortalSnapshotResponse,
} from "@/lib/api";

type Phase = "loading" | "locked" | "connect" | "open";

function formatWhen(value: string | null): string {
  if (!value) return "Not synced yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function syncStatusLabel(status: string | undefined): string {
  if (status === "captcha_required") return "CAPTCHA required";
  return portalSyncSucceeded({ sync_status: status }) ? "Synced" : "Not synced";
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
  const [userId, setUserId] = useState("");
  const [snapshot, setSnapshot] = useState<PortalSnapshotResponse | null>(null);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verificationKey, setVerificationKey] = useState(0);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  function openSession(nextToken: string | null, id = "") {
    setTokenState(nextToken);
    setUserId(id);
    setSnapshot(null);
    setLoadError(false);
    setDisconnectError(null);
    setPhase(nextToken ? "open" : "locked");
  }

  useEffect(() => {
    openSession(getToken());
  }, []);

  // The authenticated snapshot contains the linked CUIMS identity and records.
  useEffect(() => {
    if (phase !== "open" || !token) return;
    let cancelled = false;
    setLoadError(false);
    getPortalSnapshot(token).then((data) => {
      if (!cancelled) setSnapshot(data);
    }).catch((err) => {
      if (cancelled) return;
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        if (getToken() === token) clearToken();
        openSession(null);
      } else {
        setLoadError(true);
      }
    });
    return () => { cancelled = true; };
  }, [phase, revision, token]);

  const account = snapshot?.account;
  const effectiveUserId = displayPortalId(account?.portal_user_id || userId);
  const snapshots = snapshot?.snapshots ?? [];
  const refreshAccount = () => setRevision((n) => n + 1);

  async function handleDisconnect() {
    if (!token || verifying || disconnecting) return;
    setDisconnecting(true);
    setDisconnectError(null);
    try {
      await portalDisconnect(token);
      // Disconnect invalidates the staged CAPTCHA, not the Campus Gear session.
      setVerificationKey((n) => n + 1);
      refreshAccount();
    } catch (err) {
      setDisconnectError(err instanceof ApiError ? err.message : "Could not disconnect CUIMS. Please retry.");
    } finally {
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

        {phase === "locked" && (
          <div className="card panel-print empty-card step-fade">
            <span className="empty-icon" aria-hidden="true">
              <LockerIcon />
            </span>
            <h2>Not connected yet</h2>
            <p>Connect your CUIMS portal and enter the CAPTCHA to sync attendance and marks.</p>
            <button type="button" className="btn-primary" onClick={() => setPhase("connect")}>
              Connect CUIMS
            </button>
          </div>
        )}

        {phase === "connect" && (
          <section className="step-card step-fade" aria-labelledby="step1-label">
            <p className="step-label" id="step1-label">STEP 1 · Connect your college portal</p>
            <PortalConnectForm
              initialUserId={effectiveUserId}
              persistent={isPersistentSession()}
              onConnected={openSession}
              onCancel={() => openSession(getToken())}
            />
          </section>
        )}

        {phase === "open" && token && (
          <PortalVerification
            key={verificationKey}
            token={token}
            disabled={disconnecting}
            onBusyChange={setVerifying}
            onReconnect={() => setPhase("connect")}
            onSynced={refreshAccount}
          />
        )}

        {/* Step 4 — your portal account */}
        {phase === "open" && (
          <section className="step-card step-fade" aria-labelledby="step4-label">
            <p className="step-label" id="step4-label">
              STEP 4 · Your Portal Account
            </p>
            {snapshot ? (
              <dl className="account-grid">
                <div className="account-row">
                  <dt>Portal name</dt>
                  <dd>{account?.portal_name || "CUIMS"}</dd>
                </div>
                <div className="account-row">
                  <dt>Portal user ID</dt>
                  <dd>{effectiveUserId || "—"}</dd>
                </div>
                <div className="account-row">
                  <dt>Sync status</dt>
                  <dd>{syncStatusLabel(account?.sync_status)}</dd>
                </div>
                <div className="account-row">
                  <dt>Last synced at</dt>
                  <dd>{formatWhen(account?.last_sync_at ?? null)}</dd>
                </div>
              </dl>
            ) : !loadError && <p className="step-note" role="status">Loading account and records…</p>}
            {loadError && (
              <p className="error-text" role="alert">Could not load the latest account details and records.</p>
            )}
            {disconnectError && <p className="error-text" role="alert">{disconnectError}</p>}
            <div className="step-actions">
              {loadError && (
                <button type="button" className="btn-outline" onClick={refreshAccount} disabled={disconnecting || verifying}>
                  Retry loading records
                </button>
              )}
              <button
                type="button"
                className="btn-outline"
                onClick={handleDisconnect}
                disabled={disconnecting || verifying}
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

        {phase === "open" && snapshot && (
          <section className="step-card step-fade" aria-labelledby="portal-records-title">
            <h2 className="step-label" id="portal-records-title">Academic records</h2>
            {snapshots.length ? (
              <PortalSnapshotList snapshots={snapshots} />
            ) : (
              <p className="step-note">No records yet. Complete CUIMS verification to sync attendance and marks.</p>
            )}
          </section>
        )}

        {phase === "open" && (
          <section className="step-card step-fade" aria-labelledby="portal-toolkit-title">
            <p className="step-label">YOUR TOOLKIT</p>
            <h2 id="portal-toolkit-title">Your modules are ready</h2>
            <p className="step-note">
              You can use the Campus Gear toolkit before you sync your CUIMS records.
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
