"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asFlexibleList,
  asNumber,
  asRecordArray,
  asString,
  fmtDate,
  fmtNum,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  ExternalLink,
  FallbackCard,
  Note,
  Pill,
  RendererShell,
} from "./ShareParts";

interface OppListRendererProps {
  share: ShareResponse;
}

export const OppListRenderer: FC<OppListRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="Opportunities" />;

  const opportunities = asRecordArray(payload.opportunities);

  return (
    <RendererShell kind="opp-list">
      <h2>Opportunities</h2>
      <ArtifactMeta
        items={[
          `${opportunities.length} opportunit${opportunities.length === 1 ? "y" : "ies"} listed`,
        ]}
      />
      {opportunities.length === 0 ? (
        <Note>No opportunities are listed on this share yet.</Note>
      ) : (
        <ul className="artifact-card-list">
          {opportunities.map((opp, index) => {
            const title = asString(opp.title, "Opportunity");
            const type = asString(opp.opportunity_type);
            const description = asString(opp.description);
            const deadline = fmtDate(opp.deadline);
            const minCgpa = asNumber(opp.min_cgpa, 0);
            const branches = asFlexibleList(opp.eligible_branches);
            const years = asFlexibleList(opp.eligible_years);
            const match = asNumber(opp.match_score, 0);
            return (
              <li key={index} className="artifact-card">
                <div className="artifact-card-head">
                  <h3 className="artifact-card-title">{title}</h3>
                  {type ? <Pill>{type}</Pill> : null}
                </div>
                {description ? <p className="artifact-text">{description}</p> : null}
                <ArtifactMeta
                  items={[
                    deadline ? `Apply by ${deadline}` : null,
                    minCgpa ? `Min CGPA ${fmtNum(minCgpa, 1)}` : null,
                    branches.length ? `Branches: ${branches.join(", ")}` : null,
                    years.length ? `Years: ${years.join(", ")}` : null,
                    match ? `Match ${fmtNum(match, 0)}%` : null,
                  ]}
                />
                <ExternalLink href={opp.source_url}>View opportunity</ExternalLink>
              </li>
            );
          })}
        </ul>
      )}
    </RendererShell>
  );
};
