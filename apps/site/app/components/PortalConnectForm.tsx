"use client";

import { useState, type FormEvent } from "react";
import { ApiError, portalConnect, setToken } from "@/lib/api";

interface PortalConnectFormProps {
  initialUserId?: string;
  persistent?: boolean;
  onConnected: (token: string, userId: string) => void;
  onCancel?: () => void;
  fullWidth?: boolean;
}

export default function PortalConnectForm({
  initialUserId = "", persistent = false, onConnected, onCancel, fullWidth,
}: PortalConnectFormProps) {
  const [userId, setUserId] = useState(initialUserId);
  const [password, setPassword] = useState("");
  const [consent, setConsent] = useState(false);
  const [retainCredentials, setRetainCredentials] = useState(false);
  const [staySignedIn, setStaySignedIn] = useState(persistent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const id = userId.trim();
    if (!id || !password) {
      setError("Enter your CUIMS user ID and password.");
      return;
    }
    if (!consent) {
      setError("Agree to connect CUIMS before continuing.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const result = await portalConnect({
        portal_user_id: id, password, consent, stay_logged_in: retainCredentials,
      });
      setPassword("");
      setToken(result.access_token, staySignedIn);
      onConnected(result.access_token, id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not connect. Please try again.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} aria-busy={busy}>
      <div className="field">
        <label className="field-label" htmlFor="cuims-user-id">CUIMS User ID</label>
        <input
          id="cuims-user-id" name="cuims-user-id" className="input" type="text"
          placeholder="e.g. 21CS001" autoComplete="username" autoCapitalize="none" spellCheck={false}
          value={userId} onChange={(e) => setUserId(e.target.value)} required disabled={busy}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="cuims-password">Password</label>
        <input
          id="cuims-password" name="cuims-password" className="input" type="password"
          placeholder="••••••••" autoComplete="current-password"
          value={password} onChange={(e) => setPassword(e.target.value)} required disabled={busy}
        />
      </div>
      <label className="checkbox-row">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required disabled={busy} />
        <span>I agree to let Campus Gear use my CUIMS credentials to sign in and connect my portal.</span>
      </label>
      <label className="checkbox-row">
        <input type="checkbox" checked={retainCredentials} onChange={(e) => setRetainCredentials(e.target.checked)} disabled={busy} />
        <span>Save my encrypted CUIMS credentials on the server for future syncs.</span>
      </label>
      <label className="checkbox-row">
        <input type="checkbox" checked={staySignedIn} onChange={(e) => setStaySignedIn(e.target.checked)} disabled={busy} />
        <span>Stay signed in to Campus Gear on this browser after closing this tab.</span>
      </label>
      <p className="step-note">
        Without saving, CUIMS credentials are temporary. Reconnect after one attempt or five minutes.
      </p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="step-actions">
        <button type="submit" className={fullWidth ? "btn-primary btn-block" : "btn-primary"} disabled={busy || !consent}>
          {busy ? <><span className="spinner" aria-hidden="true" />Connecting…</> : "Connect"}
        </button>
        {onCancel && <button type="button" className="btn-outline" onClick={onCancel} disabled={busy}>Cancel</button>}
      </div>
    </form>
  );
}
