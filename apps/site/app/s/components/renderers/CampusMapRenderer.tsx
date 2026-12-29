"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asRecord,
  asRecordArray,
  asString,
  asStringArray,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  BulletList,
  FallbackCard,
  Note,
  Pill,
  RendererShell,
  Section,
  Stat,
  StatGrid,
} from "./ShareParts";

interface CampusMapRendererProps {
  share: ShareResponse;
}

export const CampusMapRenderer: FC<CampusMapRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="Campus Map" />;

  const campus = asString(payload.campus, "Campus");
  const mapName = asString(payload.map_name);
  const center = asRecord(payload.center);
  const centerLat = asNumber(center?.lat, 0);
  const centerLng = asNumber(center?.lng, 0);
  const buildings = asRecordArray(payload.buildings);

  return (
    <RendererShell kind="campus-map">
      <h2>Campus Map</h2>
      <ArtifactMeta
        items={[
          campus,
          mapName ? `Map: ${mapName}` : null,
          centerLat || centerLng
            ? `Centre ${centerLat.toFixed(4)}, ${centerLng.toFixed(4)}`
            : null,
        ]}
      />
      <StatGrid>
        <Stat label="Buildings" value={buildings.length} />
      </StatGrid>

      <Section title="Buildings">
        {buildings.length === 0 ? (
          <Note>No buildings are saved for this campus yet.</Note>
        ) : (
          <ul className="artifact-card-list">
            {buildings.map((building, index) => {
              const category = asString(building.category);
              const description = asString(building.description);
              const tips = asStringArray(building.tips);
              const lat = asNumber(building.lat, 0);
              const lng = asNumber(building.lng, 0);
              return (
                <li key={index} className="artifact-card">
                  <div className="artifact-card-head">
                    <h3 className="artifact-card-title">
                      {asString(building.name, "Building")}
                    </h3>
                    {category ? <Pill>{category}</Pill> : null}
                  </div>
                  {description ? (
                    <p className="artifact-text">{description}</p>
                  ) : null}
                  {tips.length > 0 ? <BulletList items={tips} /> : null}
                  <ArtifactMeta
                    items={[
                      lat || lng ? `${lat.toFixed(4)}, ${lng.toFixed(4)}` : null,
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <Note>
        Open the Campus Around page in Campus Gear for the interactive campus map.
      </Note>
    </RendererShell>
  );
};
