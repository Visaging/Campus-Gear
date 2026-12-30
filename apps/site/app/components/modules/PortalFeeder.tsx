"use client";

// Portal Feeder — the module view for your college portal connection.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  getPortalSnapshot,
  portalStatus,
  portalAttemptSync,
  portalDisconnect,
  type PortalSnapshotResponse,
  type PortalStatus,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatWhen, messageFrom, type ModuleViewProps } from "./_ui";

export default function PortalFeeder({ token, user }: ModuleViewProps) {
  const [snapshot, setSnapshot] = useState<PortalSnapshotResponse | null>(null);
  const [status, setStatus] = useState<PortalStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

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

  const handleSync = useCallback(async () => {
    setSyncing(true);
    setSyncNotice(null);
    try {
      const res = await portalAttemptSync(token);
      setSyncNotice(res.message || "Sync complete.");
      void load();
    } catch (err) {
      setError(messageFrom(err, "Sync failed. Try again."));
    } finally {
      setSyncing(false);
    }
  }, [load, token]);

  const handleRefreshCredentials = useCallback(async () => {
    setRefreshing(true);
    try {
      await portalDisconnect(token);
      setRefreshing(false);
      setSyncNotice("Credentials cleared — reconnect your portal to store fresh ones.");
      void load();
    } catch (err) {
      setRefreshing(false);
      setError(messageFrom(err, "Couldn't refresh credentials. Try again."));
    }
  }, [load, token]);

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

  return (
    <div className="mod-stack">
      <Panel
        title="Your connected portal"
        subtitle={status?.message || (status?.automated === false ? "Automated sync isn't available — records are entered manually." : undefined)}
      >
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
            <dd>{account?.sync_status || status?.sync_status || "—"}</dd>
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
          Auto-sync runs on demand via the Portal Feeder. Use the manual CAPTCHA helper whenever CUIMS prompts for verification.
        </p>
        <div className="mod-actions" style={{ gap: "0.5rem" }}>
          <button
            type="button"
            className="btn-outline"
            onClick={() => void handleSync()}
            disabled={syncing}
          >
            {syncing ? ( <> <span className="spinner" aria-hidden="true" /> Syncing… </> ) : "Sync now"}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void handleRefreshCredentials()}
            disabled={refreshing}
            title="Clears the stored CUIMS credentials so you can reconnect with fresh ones"
          >
            {refreshing ? "Refreshing…" : "Refresh credentials"}
          </button>
          <Link href="/portal" className="btn-primary">
            Open Portal Feeder
          </Link>
        </div>
        <SuccessNote message={syncNotice} />
        {snapshot?.credential_health && snapshot.credential_health !== "healthy" ? (
          <div className="mod-actions" style={{ marginTop: "0.75rem" }}>
            <span className="artifact-pill">⚠ Credential health: {snapshot.credential_health}</span>
          </div>
        ) : null}
      </Panel>

      <Panel title="Imported records" subtitle={`${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} stored from your portal`}>
        {snapshots.length === 0 ? (
          <EmptyBlock icon="📡" title="No portal records yet">
            <p>Open the Portal Feeder and sync or import records from your CUIMS account.</p>
          </EmptyBlock>
        ) : (
          <ul className="mod-list">
            {snapshots.map((item) => (
              <li key={item.id} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <h3 className="mod-item-title">{item.type}</h3>
                  <span className="badge">{formatWhen(item.created_at)}</span>
                </div>
                {item.field_a || item.field_b ? (
                  <p className="mod-item-text">
                    {item.field_a}
                    {item.field_b ? ` → ${item.field_b}` : ""}
                  </p>
                ) : null}
                {item.note ? <p className="mod-panel-sub">{item.note}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <ShareBlock shareType="portal_card" refId={user.id} ownerId={user.id} label="Share portal card" />
    </div>
  );
}
