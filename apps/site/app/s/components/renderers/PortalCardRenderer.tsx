"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asString,
  fmtDateTime,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  FallbackCard,
  Note,
  RendererShell,
  Stat,
  StatGrid,
} from "./ShareParts";

interface PortalCardRendererProps {
  share: ShareResponse;
}

export const PortalCardRenderer: FC<PortalCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="Portal Card" />;

  const portalName = asString(payload.portal_name, "College portal");
  const syncStatus = asString(payload.sync_status, "Unknown");
  const lastSync = fmtDateTime(payload.last_sync_at);
  const snapshots = asNumber(payload.snapshots, 0);

  return (
    <RendererShell kind="portal-card">
      <h2>{portalName}</h2>
      <ArtifactMeta items={["Synced by Portal Feeder"]} />
      <StatGrid>
        <Stat label="Sync status" value={syncStatus} />
        <Stat label="Last sync" value={lastSync || "Not synced yet"} />
        <Stat label="Snapshots" value={snapshots} />
      </StatGrid>
      <Note>
        Portal credentials and login details are never shown on share pages.
      </Note>
    </RendererShell>
  );
};
