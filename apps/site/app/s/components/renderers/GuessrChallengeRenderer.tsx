"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  fmtDistance,
  fmtNum,
  payloadOf,
} from "@/lib/shareFormat";
import {
  FallbackCard,
  Note,
  RendererShell,
  Stat,
  StatGrid,
} from "./ShareParts";

interface GuessrChallengeRendererProps {
  share: ShareResponse;
}

export const GuessrChallengeRenderer: FC<GuessrChallengeRendererProps> = ({
  share,
}) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="Guessr Challenge" />;

  const rounds = asNumber(payload.rounds, 0);
  const totalScore = asNumber(payload.total_score, 0);
  const bestScore = asNumber(payload.best_score, 0);
  const bestDistance = asNumber(payload.best_distance_meters, 0);
  const rank = asNumber(payload.rank, 0);

  return (
    <RendererShell kind="guessr-challenge">
      <h2>Campus Guessr Challenge</h2>
      <StatGrid>
        <Stat label="Rounds played" value={rounds} />
        <Stat label="Total score" value={fmtNum(totalScore, 0)} />
        <Stat label="Best round" value={fmtNum(bestScore, 0)} />
        <Stat
          label="Closest guess"
          value={bestDistance > 0 ? fmtDistance(bestDistance) : "—"}
        />
        <Stat label="Rank" value={rank > 0 ? `#${rank}` : "—"} />
      </StatGrid>
      <Note>
        Think you can beat it? Play Campus Guessr in the Campus Gear app.
      </Note>
    </RendererShell>
  );
};
