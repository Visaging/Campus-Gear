"use client";

// Portal Feeder — the module view for your college portal connection.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  getPortalSnapshot,
  portalStatus,
  portalAttemptSync,
  portalDisconnect,
  portalSyncSucceeded,
  type PortalSnapshotResponse,
  type PortalStatus,
} from "@/lib/api";
import { PortalSnapshotList } from "../PortalRecords";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatWhen, messageFrom, type ModuleViewProps } from "./_ui";

export function SyncFeedback({ result }: { result: PortalStatus }) {
  if (result.sync_status === "captcha_required") {
    return (
      <p className="mod-panel-sub mod-live" role="status">
        CUIMS requires a CAPTCHA. <Link href="/portal">Enter the code yourself or reconnect CUIMS</Link> to continue.
      </p>
    );
  }
  return portalSyncSucceeded(result)
    ? <SuccessNote message={result.message || "Sync complete."} />
    : <ErrorNote message={result.message || "CUIMS did not confirm the sync. Try again."} />;
}

export default function PortalFeeder({ token, user }: ModuleViewProps) {
  const [snapshot, setSnapshot] = useState<PortalSnapshotResponse | null>(null);
  const [status, setStatus] = useState<PortalStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<"sync" | "clear" | null>(null);
  const [syncResult, setSyncResult] = useState<PortalStatus | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [snap, stat] = await Promise.all([getPortalSnapshot(token), portalStatus(token)]);
      setSnapshot(snap);
      setStatus(stat);
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your portal data."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAction(next: "sync" | "clear") {
    if (action) return;
    setAction(next);
    setSyncResult(null);
    setActionError(null);
    try {
      if (next === "sync") {
        const result = await portalAttemptSync(token);
        setSyncResult(result);
        // A manual challenge is actionable immediately; don't replace it with a loading screen.
        if (!portalSyncSucceeded(result)) return;
      } else {
        await portalDisconnect(token);
      }
      await load();
    } catch (err) {
      setActionError(messageFrom(err, next === "sync" ? "Sync failed. Try again." : "Could not clear credentials. Try again."));
    } finally {
      setAction(null);
    }
  }

  if (loading) return <Loading label="Loading your portal data…" />;

  if (error) {
    return (
      <Panel title="Portal Feeder">
        <ErrorNote message={error} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  const account = snapshot?.account ?? null;
  const snapshots = snapshot?.snapshots ?? [];
  const syncStatus = syncResult?.sync_status || account?.sync_status || status?.sync_status;

  return (
    <div className="mod-stack">
      <Panel title="Your portal" subtitle="Complete the CUIMS CAPTCHA yourself to sync attendance and marks.">
        <dl className="account-grid">
          <div className="account-row">
            <dt>Portal name</dt>
            <dd>{status?.adapter || account?.portal_name || "CUIMS"}</dd>
          </div>
          <div className="account-row">
            <dt>Portal user ID</dt>
            <dd>{account?.portal_user_id || status?.portal_user_id || "—"}</dd>
          </div>
          <div className="account-row">
            <dt>Sync status</dt>
            <dd>{syncStatus === "captcha_required" ? "CAPTCHA required" : syncStatus || "—"}</dd>
          </div>
          <div className="account-row">
            <dt>Last synced at</dt>
            <dd>{formatWhen(account?.last_sync_at ?? null)}</dd>
          </div>
          <div className="account-row">
            <dt>Credential health</dt>
            <dd>
              <span className={`artifact-pill ${snapshot?.credential_health === "healthy" ? "artifact-pill--ok" : ""}`}>
                {snapshot?.credential_health || "unknown"}
              </span>
            </dd>
          </div>
          {snapshot?.diff_summary ? (
            <div className="account-row">
              <dt>Changes since last sync</dt>
              <dd>{snapshot.diff_summary}</dd>
            </div>
          ) : null}
        </dl>
        <p className="mod-panel-sub" style={{ marginTop: "0.5rem" }}>
          Saving CUIMS credentials is optional. If you clear them, reconnect before your next sync.
        </p>
        <div className="mod-actions" style={{ gap: "0.5rem" }}>
          <button type="button" className="btn-outline" onClick={() => void handleAction("sync")} disabled={!!action}>
            {action === "sync" ? <><span className="spinner" aria-hidden="true" /> Syncing…</> : "Sync now"}
          </button>
          <button type="button" className="btn-ghost" onClick={() => void handleAction("clear")} disabled={!!action}>
            {action === "clear" ? "Clearing…" : "Clear CUIMS credentials"}
          </button>
          {syncResult?.sync_status !== "captcha_required" && (
            <Link href="/portal" className="btn-primary">Verify or reconnect CUIMS</Link>
          )}
        </div>
        {syncResult && <SyncFeedback result={syncResult} />}
        <ErrorNote message={actionError} />
        {snapshot?.credential_health && snapshot.credential_health !== "healthy" ? (
          <div className="mod-actions" style={{ marginTop: "0.75rem" }}>
            <span className="artifact-pill">⚠ Credential health: {snapshot.credential_health}</span>
          </div>
        ) : null}
      </Panel>

      <Panel title="Imported records" subtitle={`${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} stored from your portal`}>
        {snapshots.length === 0 ? (
          <EmptyBlock icon="📡" title="No portal records yet">
            <p>Verify your CUIMS account to sync attendance and marks.</p>
          </EmptyBlock>
        ) : (
          <PortalSnapshotList snapshots={snapshots} />
        )}
      </Panel>

      <ShareBlock shareType="portal_card" refId={user.id} ownerId={user.id} label="Share portal card" />
    </div>
  );
}
