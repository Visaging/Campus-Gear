"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, portalCaptcha, portalSyncCaptcha, portalSyncSucceeded, type CaptchaImage } from "@/lib/api";

interface PortalVerificationProps {
  token: string;
  saved: boolean;
  onReconnect: () => void;
  onSynced: () => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
}

export default function PortalVerification({
  token, saved, onReconnect, onSynced, onBusyChange, disabled,
}: PortalVerificationProps) {
  const [captcha, setCaptcha] = useState<CaptchaImage | null>(null);
  const [answer, setAnswer] = useState("");
  const [activity, setActivity] = useState<"loading" | "syncing" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [synced, setSynced] = useState(false);
  const pending = useRef<symbol | null>(null);
  const started = useRef(false);

  useEffect(() => () => {
    started.current = false;
    if (pending.current) onBusyChange?.(false);
    pending.current = null;
  }, [token, onBusyChange]);

  // Both refreshing and submitting invalidate the current single-use challenge.
  function begin(action: "loading" | "syncing") {
    const request = Symbol();
    pending.current = request;
    onBusyChange?.(true);
    setActivity(action);
    setCaptcha(null);
    setAnswer("");
    setError(null);
    setSynced(false);
    return request;
  }

  function finish(request: symbol) {
    if (pending.current !== request) return;
    pending.current = null;
    setActivity(null);
    onBusyChange?.(false);
  }

  async function loadImage() {
    if (pending.current || disabled) return;
    const request = begin("loading");
    try {
      const image = await portalCaptcha(token);
      if (pending.current === request) setCaptcha(image);
    } catch (err) {
      if (pending.current !== request) return;
      setError(err instanceof ApiError ? err.message : "Could not load the CAPTCHA. Try again.");
    } finally {
      finish(request);
    }
  }

  useEffect(() => {
    if (disabled || started.current) return;
    // Let Strict Mode clean up its first effect before staging a single-use image.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      started.current = true;
      void loadImage();
    });
    return () => { cancelled = true; };
  }, [token, disabled, loadImage]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!captcha || pending.current || disabled || !answer.trim()) return;
    const request = begin("syncing");
    try {
      // Consent is required when connecting. Only a manual submit starts the sync.
      const result = await portalSyncCaptcha({
        captcha_nonce: captcha.nonce, captcha_answer: answer.trim(), consent: true,
      }, token);
      if (pending.current !== request) return;
      if (portalSyncSucceeded(result)) {
        setSynced(true);
        onSynced();
      } else if (result?.sync_status === "captcha_required") {
        setError(saved ? "CUIMS could not verify this attempt. Try a new image or reconnect."
          : "CUIMS could not verify this attempt. Reconnect to try again.");
      } else {
        setError(result?.message || "CUIMS did not confirm the sync. Try again.");
      }
    } catch (err) {
      if (pending.current !== request) return;
      setError(err instanceof ApiError ? err.message : "Could not confirm the sync. Try again.");
    } finally {
      finish(request);
    }
  }

  return (
    <>
      <section className="step-card step-card--featured step-fade" aria-labelledby="step2-label">
        <p className="step-label" id="step2-label">STEP 2 · CAPTCHA image</p>
        {!synced && <p className="step-note">
          The image loads automatically. Enter the code below to sync your records.
          {!saved && " Reconnect after one attempt or five minutes."}
        </p>}
        {(captcha || activity === "loading") && (
          <div className="captcha-wrap">
            <div className="captcha-panel">
              <div className="captcha-panel-inner">
                {captcha ? (
                  <img className="captcha-image" src={captcha.image} alt="CUIMS CAPTCHA challenge" />
                ) : (
                  <div className="captcha-loading" role="status">
                    <span className="spinner" aria-hidden="true" /> Loading CAPTCHA…
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
        <div className="step-actions">
          {(captcha || (saved && (error || synced))) && (
            <button type="button" className="btn-outline" onClick={loadImage} disabled={disabled || !!activity}>
              {captcha ? "Refresh image" : synced ? "Sync again" : "Retry image"}
            </button>
          )}
          <button type="button" className="btn-outline" onClick={onReconnect} disabled={disabled || !!activity}>
            Reconnect CUIMS
          </button>
        </div>
        <div aria-live="polite">
          {activity === "syncing" && <p className="step-note" role="status">Syncing records…</p>}
          {synced && (
            <p className="success-text" role="status">
              <span className="inline-check" aria-hidden="true">✓</span> Records synced.
            </p>
          )}
          {error && <p className="error-text" role="alert">{error}</p>}
        </div>
      </section>
      {captcha && (
        <section className="step-card step-fade" aria-labelledby="step3-label">
          <p className="step-label" id="step3-label">STEP 3 · Enter the CAPTCHA code</p>
          <form onSubmit={submit}>
            <div className="field">
              <label className="field-label" htmlFor="captcha-answer">CAPTCHA code</label>
              <input
                id="captcha-answer" name="captcha-answer" className="input" type="text"
                placeholder="Type the characters shown" autoComplete="off" autoCapitalize="characters"
                spellCheck={false} maxLength={64} value={answer} onChange={(e) => setAnswer(e.target.value)}
                required disabled={disabled}
              />
            </div>
            <div className="step-actions">
              <button type="submit" className="btn-primary" disabled={disabled || !answer.trim()}>
                Sync records
              </button>
            </div>
          </form>
        </section>
      )}
    </>
  );
}
