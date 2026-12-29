"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asBool,
  asNumber,
  asRecordArray,
  asString,
  fmtDateTime,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  ExternalLink,
  FallbackCard,
  Note,
  Pill,
  ProgressBar,
  RendererShell,
  Section,
} from "./ShareParts";

interface SprintCardRendererProps {
  share: ShareResponse;
}

export const SprintCardRenderer: FC<SprintCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="BuildSprint Card" />;

  const name = asString(payload.challenge_name, "BuildSprint");
  const day = asNumber(payload.day_completed, 0);
  const total = asNumber(payload.total_days, 0);
  const isCompleted = asBool(payload.is_completed);
  const completedAt = fmtDateTime(payload.completed_at);
  const logs = asRecordArray(payload.logs);

  return (
    <RendererShell kind="sprint-card">
      <h2>{name}</h2>
      <ArtifactMeta
        items={[
          day || total ? `Day ${day} of ${total}` : null,
          isCompleted ? "Completed" : "In progress",
          completedAt ? `Finished ${completedAt}` : null,
        ]}
      />
      {total > 0 ? (
        <ProgressBar value={day} max={total} label="Sprint progress" />
      ) : null}
      <div className="artifact-actions">
        <ExternalLink href={payload.project_url}>View project</ExternalLink>
      </div>

      <Section title={`Build logs (${logs.length})`}>
        {logs.length === 0 ? (
          <Note>No build logs posted yet.</Note>
        ) : (
          <ul className="artifact-card-list">
            {logs.map((log, index) => {
              const logDay = asNumber(log.day, 0);
              const loggedAt = fmtDateTime(log.logged_at);
              const note = asString(log.note);
              return (
                <li key={index} className="artifact-card">
                  <div className="artifact-card-head">
                    <h3 className="artifact-card-title">Day {logDay}</h3>
                    {loggedAt ? <Pill>{loggedAt}</Pill> : null}
                  </div>
                  {note ? <p className="artifact-text">{note}</p> : null}
                  <ExternalLink href={log.project_url}>
                    Open project update
                  </ExternalLink>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </RendererShell>
  );
};
