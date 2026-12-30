"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Logo from "../components/Logo";
import ThemeToggle from "../components/ThemeToggle";
import { ApiError, clearPortalPassword, clearToken, getPortalPassword, getToken, me, portalConnect, setPortalPassword, setToken } from "@/lib/api";

export default function PortalConnectPage() {
  const router = useRouter();
  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [staySignedIn, setStaySignedIn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function checkExisting() {
      const stored = getToken();
      if (!stored) {
        if (!cancelled) setChecking(false);
        return;
      }
      try {
        await me(stored);
        // Restore saved password so portal resync works on reload
        const savedPassword = getPortalPassword();
        if (savedPassword) setPassword(savedPassword);
        if (cancelled) return;
        router.replace("/portal");
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          clearToken();
        }
        setChecking(false);
      }
    }

    void checkExisting();
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const trimmed = userId.trim();
    if (!trimmed || !password) {
      setError("Enter your CUIMS user ID and password.");
      return;
    }

    setBusy(true);
    try {
      const result = await portalConnect({
        portal_user_id: trimmed,
        password,
        stay_logged_in: staySignedIn,
      });
      setToken(result.access_token);
      // Persist password so portal resync works on reload (only when "stay signed in")
      if (staySignedIn) setPortalPassword(password); else clearPortalPassword();
      router.push("/portal");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 400 || err.status === 401 || err.status === 403) {
          setError("That user ID or password didn't match.");
        } else {
          setError(err.message);
        }
      } else {
        setError("Something went wrong. Please try again.");
      }
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <header className="auth-topbar">
        <Logo />
        <ThemeToggle />
      </header>
      <main className="auth-main">
        <div className="card panel-print auth-card">
          {checking ? (
            <div className="loading-row" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              Checking your connection…
            </div>
          ) : (
            <>
          <h1>Connect your college portal</h1>
          <p className="auth-sub">
            Sign in with your CUIMS credentials to access your papers, streak, and everything else
            in Campus Gear.
          </p>
          <form onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="cuims-user-id">
                CUIMS User ID
              </label>
              <input
                id="cuims-user-id"
                name="cuims-user-id"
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
              <label className="field-label" htmlFor="cuims-password">
                Password
              </label>
              <input
                id="cuims-password"
                name="cuims-password"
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
              <span>Stay signed in</span>
            </label>
            <div aria-live="polite">
              {error && (
                <p className="error-text" role="alert">
                  {error}
                </p>
              )}
            </div>
            <button type="submit" className="btn-primary btn-block" disabled={busy}>
              {busy ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  Connecting…
                </>
              ) : (
                "Connect"
              )}
            </button>
          </form>
          <p className="auth-forgot">
            <a href="https://uims.cuchd.in/uims/" target="_blank" rel="noreferrer noopener">
              Forgot your CUIMS password?
            </a>
          </p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
