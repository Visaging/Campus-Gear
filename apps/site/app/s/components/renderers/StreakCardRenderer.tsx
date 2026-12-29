"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import { asNumber, fmtDate, payloadOf } from "@/lib/shareFormat";
import {
  ArtifactMeta,
  FallbackCard,
  Note,
  RendererShell,
  Stat,
  StatGrid,
} from "./ShareParts";

interface StreakCardRendererProps {
  share: ShareResponse;
}

function days(count: number): string {
  return `${count} day${count === 1 ? "" : "s"}`;
}

export const StreakCardRenderer: FC<StreakCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="Streak Card" />;

  const current = asNumber(payload.current_streak, 0);
  const best = asNumber(payload.best_streak, 0);
  const xp = asNumber(payload.xp, 0);
  const level = asNumber(payload.level, 1);
  const lastActive = fmtDate(payload.last_activity_date);

  return (
    <RendererShell kind="streak-card">
      <h2>Streak Card</h2>
      <ArtifactMeta items={[lastActive ? `Last active ${lastActive}` : null]} />
      <StatGrid>
        <Stat label="Current streak" value={days(current)} />
        <Stat label="Best streak" value={days(best)} />
        <Stat label="Level" value={level} />
        <Stat label="Total XP" value={xp} />
      </StatGrid>
      <Note>Check in daily in Campus Gear to keep this streak going.</Note>
    </RendererShell>
  );
};
