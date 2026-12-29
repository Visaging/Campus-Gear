"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asRecord,
  asString,
  asStringArray,
  fmtDate,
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
  ProgressBar,
  RendererShell,
  Section,
} from "./ShareParts";

interface ResumeRendererProps {
  share: ShareResponse;
}

export const ResumeRenderer: FC<ResumeRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  const content = payload ? asRecord(payload.content) : null;
  if (!payload || !content) return <FallbackCard share={share} heading="Resume" />;

  const title = asString(payload.title, "Resume");
  const version = asNumber(payload.version, 0);
  const name = asString(content.name, "Resume");
  const email = asString(content.email);
  const branch = asString(content.branch);
  const year = asNumber(content.year, 0);
  const cgpa = asNumber(content.cgpa, 0);
  const summary = asString(content.summary);
  const skills = asStringArray(content.skills);
  const projects = asStringArray(content.projects);
  const experience = asStringArray(content.experience);
  const education = asStringArray(content.education);
  const links = asStringArray(content.links);
  const atsScore = asNumber(content.ats_score, 0);
  const atsTips = asStringArray(content.ats_tips);

  return (
    <RendererShell kind="resume">
      <h2>{title}</h2>
      <ArtifactMeta
        items={[version ? `Version ${version}` : null, fmtDate(payload.created_at)]}
      />

      <div className="artifact-identity">
        <p className="artifact-identity-name">{name}</p>
        <ArtifactMeta
          items={[
            branch,
            year ? `Year ${year}` : null,
            cgpa ? `CGPA ${fmtNum(cgpa, 2)}` : null,
            email,
          ]}
        />
      </div>

      <Section title="ATS score">
        <p className="artifact-score-line">
          <strong>{fmtNum(atsScore, 0)}/100</strong>
        </p>
        <ProgressBar value={atsScore} max={100} label="ATS score" />
        {atsTips.length > 0 ? (
          <div className="artifact-tips">
            <BulletList items={atsTips} />
          </div>
        ) : null}
      </Section>

      {summary ? (
        <Section title="Summary">
          <p className="artifact-text">{summary}</p>
        </Section>
      ) : null}

      {skills.length > 0 ? (
        <Section title="Skills">
          <ChipList items={skills} label="Skills" />
        </Section>
      ) : null}

      {projects.length > 0 ? (
        <Section title="Projects">
          <BulletList items={projects} />
        </Section>
      ) : null}

      {experience.length > 0 ? (
        <Section title="Experience">
          <BulletList items={experience} />
        </Section>
      ) : null}

      {education.length > 0 ? (
        <Section title="Education">
          <BulletList items={education} />
        </Section>
      ) : null}

      {links.length > 0 ? (
        <Section title="Links">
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
        </Section>
      ) : null}
    </RendererShell>
  );
};
