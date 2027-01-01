"use client";

import { useRef, useState, type FormEvent } from "react";
import { ApiError, portalCaptcha, portalSyncCaptcha, portalSyncSucceeded, type CaptchaImage } from "@/lib/api";

interface PortalVerificationProps {
  token: string;
  onReconnect: () => void;
  onSynced: () => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
}

export default function PortalVerification({
  token, onReconnect, onSynced, onBusyChange, disabled,
}: PortalVerificationProps) {
  const [captcha, setCaptcha] = useState<CaptchaImage | null>(null);
  const [answer, setAnswer] = useState("");
  const [consent, setConsent] = useState(false);
  const [activity, setActivity] = useState<"loading" | "syncing" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [synced, setSynced] = useState(false);
  const pending = useRef(false);

  // Both refreshing and submitting invalidate the current single-use challenge.
  function begin(action: "loading" | "syncing") {
    pending.current = true;
    onBusyChange?.(true);
    setActivity(action);
    setCaptcha(null);
    setAnswer("");
    setConsent(false);
    setError(null);
    setSynced(false);
  }

  function finish() {
    pending.current = false;
    setActivity(null);
    onBusyChange?.(false);
  }

  async function loadImage() {
    if (pending.current || disabled) return;
    begin("loading");
    try {
      setCaptcha(await portalCaptcha(token));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load the CAPTCHA. Try again.");
    } finally {
      finish();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!captcha || pending.current || disabled || !consent || !answer.trim()) return;
    begin("syncing");
    try {
      const result = await portalSyncCaptcha({
        captcha_nonce: captcha.nonce, captcha_answer: answer.trim(), consent,
      }, token);
      if (portalSyncSucceeded(result)) {
        setSynced(true);
        onSynced();
      } else if (result?.sync_status === "captcha_required") {
        setError("CUIMS could not verify this attempt. Load a fresh CAPTCHA or reconnect CUIMS.");
      } else {
        setError(result?.message || "CUIMS did not confirm the sync. Try again.");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not confirm the sync. Try again.");
    } finally {
      finish();
    }
  }

  return (
    <>
      <section className="step-card step-card--featured step-fade" aria-labelledby="step2-label">
        <p className="step-label" id="step2-label">STEP 2 · CAPTCHA image</p>
        <p className="step-note">
          Load an image and enter the code yourself. If you didn&apos;t save your CUIMS credentials,
          reconnect after each attempt or when they expire.
        </p>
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
          <button type="button" className={captcha ? "btn-outline" : "btn-primary"} onClick={loadImage} disabled={disabled || !!activity}>
            {captcha ? "Refresh image" : "Load CAPTCHA"}
          </button>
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
            <label className="checkbox-row">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required disabled={disabled} />
              <span>I agree to let Campus Gear fetch and store my CUIMS academic records.</span>
            </label>
            <div className="step-actions">
              <button type="submit" className="btn-primary" disabled={disabled || !consent || !answer.trim()}>
                Sync records
              </button>
            </div>
          </form>
        </section>
      )}
    </>
  );
}
