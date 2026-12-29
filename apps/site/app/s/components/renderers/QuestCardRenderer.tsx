"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asRecordArray,
  asString,
  fmtDate,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  FallbackCard,
  Note,
  Pill,
  ProgressBar,
  RendererShell,
  Row,
  Section,
  Stat,
  StatGrid,
} from "./ShareParts";

interface QuestCardRendererProps {
  share: ShareResponse;
}

export const QuestCardRenderer: FC<QuestCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="ShellQuest Card" />;

  const totalXp = asNumber(payload.total_xp, 0);
  const tracks = asRecordArray(payload.tracks);
  const completed = asRecordArray(payload.completed);

  return (
    <RendererShell kind="quest-card">
      <h2>ShellQuest Card</h2>
      <StatGrid>
        <Stat label="Total XP" value={totalXp} />
        <Stat label="Quests completed" value={completed.length} />
      </StatGrid>

      <Section title="Quest tracks">
        {tracks.length === 0 ? (
          <Note>No quest tracks have been started yet.</Note>
        ) : (
          <ul className="artifact-card-list">
            {tracks.map((track, index) => {
              const trackName = asString(track.track_name);
              const title = asString(track.title) || trackName || "Track";
              const level = asNumber(track.current_level, 1);
              const xp = asNumber(track.xp, 0);
              const toNext = asNumber(track.xp_to_next_level, 0);
              return (
                <li key={index} className="artifact-card">
                  <div className="artifact-card-head">
                    <h3 className="artifact-card-title">{title}</h3>
                    <Pill>Level {level}</Pill>
                  </div>
                  <ArtifactMeta
                    items={[
                      trackName ? `Track: ${trackName}` : null,
                      `${xp} XP`,
                    ]}
                  />
                  {toNext > 0 ? (
                    <>
                      <ProgressBar
                        value={xp}
                        max={xp + toNext}
                        label={`${title} progress to next level`}
                      />
                      <Note>{toNext} XP to next level.</Note>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Completed quests">
        {completed.length === 0 ? (
          <Note>No quests completed yet.</Note>
        ) : (
          <ul className="artifact-row-list">
            {completed.map((quest, index) => {
              const trackTitle =
                asString(quest.track_title) || asString(quest.track);
              return (
                <Row
                  key={index}
                  name={asString(quest.title, "Quest")}
                  meta={[
                    trackTitle,
                    `+${asNumber(quest.xp, 0)} XP`,
                    fmtDate(quest.completed_at),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
              );
            })}
          </ul>
        )}
      </Section>
    </RendererShell>
  );
};
