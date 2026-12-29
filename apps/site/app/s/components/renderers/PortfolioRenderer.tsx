"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asString,
  asStringArray,
  fmtNum,
  payloadOf,
  safeHttpUrl,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  BulletList,
  ChipList,
  ExternalLink,
  FallbackCard,
  Note,
  ProgressBar,
  RendererShell,
  Section,
  Stat,
  StatGrid,
} from "./ShareParts";

interface PortfolioRendererProps {
  share: ShareResponse;
}

export const PortfolioRenderer: FC<PortfolioRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="Portfolio" />;

  const source = asString(payload.source);
  const name = asString(payload.name, "Portfolio");
  const branch = asString(payload.branch);
  const year = asNumber(payload.year, 0);
  const skills = asStringArray(payload.skills);
  const projects = asStringArray(payload.projects);
  const links = asStringArray(payload.links);
  const hasAts = payload.ats_score !== undefined && payload.ats_score !== null;
  const atsScore = asNumber(payload.ats_score, 0);

  return (
    <RendererShell kind="portfolio">
      <h2>{name}</h2>
      <ArtifactMeta
        items={[
          branch,
          year ? `Year ${year}` : null,
          source === "resume"
            ? "Built from resume"
            : source === "profile"
              ? "Built from profile"
              : null,
        ]}
      />

      {hasAts ? (
        <>
          <StatGrid>
            <Stat label="ATS score" value={`${fmtNum(atsScore, 0)}/100`} />
          </StatGrid>
          <ProgressBar value={atsScore} max={100} label="ATS score" />
        </>
      ) : null}

      <Section title="Skills">
        {skills.length === 0 ? (
          <Note>No skills listed yet.</Note>
        ) : (
          <ChipList items={skills} label="Skills" />
        )}
      </Section>

      <Section title="Projects">
        {projects.length === 0 ? (
          <Note>No projects listed yet.</Note>
        ) : (
          <BulletList items={projects} />
        )}
      </Section>

      <Section title="Links">
        {links.length === 0 ? (
          <Note>No links listed yet.</Note>
        ) : (
          <ul className="artifact-list">
            {links.map((link, index) => (
              <li key={index}>
                {safeHttpUrl(link) ? (
                  <ExternalLink href={link}>{link}</ExternalLink>
                ) : (
                  <span>{link}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {source === "profile" ? (
        <Note>This preview uses the Campus Gear profile — skills and links only.</Note>
      ) : null}
    </RendererShell>
  );
};
