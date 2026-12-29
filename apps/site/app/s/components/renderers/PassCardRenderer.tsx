"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asBool,
  asNumber,
  asRecordArray,
  asString,
  fmtDate,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  ExternalLink,
  FallbackCard,
  Note,
  Pill,
  RendererShell,
  Section,
  Stat,
  StatGrid,
} from "./ShareParts";

interface PassCardRendererProps {
  share: ShareResponse;
}

export const PassCardRenderer: FC<PassCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="StudentPass Card" />;

  const passes = asRecordArray(payload.passes);
  const total = asNumber(payload.total, passes.length);
  const claimed = asNumber(payload.claimed_count, 0);

  return (
    <RendererShell kind="pass-card">
      <h2>StudentPass Card</h2>
      <StatGrid>
        <Stat label="Passes" value={total} />
        <Stat label="Claimed" value={claimed} />
      </StatGrid>

      <Section title="Student passes">
        {passes.length === 0 ? (
          <Note>No student passes saved yet.</Note>
        ) : (
          <ul className="artifact-card-list">
            {passes.map((pass, index) => {
              const name = asString(pass.benefit_name, "Pass");
              const provider = asString(pass.provider);
              const description = asString(pass.description);
              const isClaimed = asBool(pass.is_claimed);
              const claimedAt = fmtDate(pass.claimed_at);
              return (
                <li key={index} className="artifact-card">
                  <div className="artifact-card-head">
                    <h3 className="artifact-card-title">{name}</h3>
                    {isClaimed ? <Pill tone="ok">Claimed</Pill> : null}
                  </div>
                  <ArtifactMeta
                    items={[
                      provider,
                      isClaimed && claimedAt ? `Claimed ${claimedAt}` : null,
                    ]}
                  />
                  {description ? (
                    <p className="artifact-text">{description}</p>
                  ) : null}
                  <ExternalLink href={pass.claim_url}>
                    Claim or view offer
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
