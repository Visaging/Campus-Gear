"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Logo from "../components/Logo";
import PortalConnectForm from "../components/PortalConnectForm";
import ThemeToggle from "../components/ThemeToggle";
import { ApiError, clearToken, getToken, me } from "@/lib/api";

export default function PortalConnectPage() {
  const router = useRouter();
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
                Sign in to Campus Gear first. To sync attendance and marks, complete the CUIMS CAPTCHA next.
              </p>
              <PortalConnectForm fullWidth onConnected={() => router.push("/portal")} />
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
