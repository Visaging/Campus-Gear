"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asRecordArray,
  asString,
  fmtDateTime,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  FallbackCard,
  Note,
  Pill,
  RendererShell,
} from "./ShareParts";

interface CalCardRendererProps {
  share: ShareResponse;
}

export const CalCardRenderer: FC<CalCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="CampusCal Card" />;

  const events = asRecordArray(payload.events);

  return (
    <RendererShell kind="cal-card">
      <h2>CampusCal Card</h2>
      <ArtifactMeta
        items={[
          `${events.length} upcoming event${events.length === 1 ? "" : "s"}`,
        ]}
      />
      {events.length === 0 ? (
        <Note>No upcoming events on the calendar right now.</Note>
      ) : (
        <ul className="artifact-card-list">
          {events.map((event, index) => {
            const title = asString(event.title, "Event");
            const club = asString(event.club_name);
            const description = asString(event.description);
            const location = asString(event.location);
            const starts = fmtDateTime(event.starts_at);
            const ends = fmtDateTime(event.ends_at);
            return (
              <li key={index} className="artifact-card">
                <div className="artifact-card-head">
                  <h3 className="artifact-card-title">{title}</h3>
                  {club ? <Pill>{club}</Pill> : null}
                </div>
                <ArtifactMeta
                  items={[
                    starts ? `Starts ${starts}` : null,
                    ends ? `Ends ${ends}` : null,
                    location,
                  ]}
                />
                {description ? (
                  <p className="artifact-text">{description}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <Note>Check CampusCal in Campus Gear for the full club calendar.</Note>
    </RendererShell>
  );
};
