"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asRecordArray,
  asString,
  fmtDate,
  fmtNum,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  FallbackCard,
  Note,
  RendererShell,
  Row,
  Section,
  Stat,
  StatGrid,
} from "./ShareParts";

interface GapReportRendererProps {
  share: ShareResponse;
}

export const GapReportRenderer: FC<GapReportRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="Gap Report" />;

  const courseName = asString(payload.course_name, "Course");
  const coverage = asNumber(payload.overall_coverage_pct, 0);
  const weak = asRecordArray(payload.weak_topics);
  const strong = asRecordArray(payload.strong_topics);
  const fixPlan = asRecordArray(payload.fix_plan);

  return (
    <RendererShell kind="gap-report">
      <h2>Gap Report</h2>
      <ArtifactMeta items={[courseName, fmtDate(payload.created_at)]} />
      <StatGrid>
        <Stat label="Coverage" value={`${fmtNum(coverage, 0)}%`} />
        <Stat label="Weak topics" value={weak.length} />
        <Stat label="Strong topics" value={strong.length} />
      </StatGrid>

      <Section title="Weak topics">
        {weak.length === 0 ? (
          <Note>No weak topics were flagged.</Note>
        ) : (
          <ul className="artifact-row-list">
            {weak.map((topic, index) => (
              <Row
                key={index}
                name={asString(topic.topic_name, "Topic")}
                meta={[
                  `Marks ${fmtNum(asNumber(topic.marks_pct, 0), 0)}%`,
                  asString(topic.priority) ? `Priority ${asString(topic.priority)}` : null,
                  asNumber(topic.pyq_count, 0)
                    ? `${asNumber(topic.pyq_count, 0)} PYQs`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Strong topics">
        {strong.length === 0 ? (
          <Note>No strong topics recorded yet.</Note>
        ) : (
          <ul className="artifact-row-list">
            {strong.map((topic, index) => (
              <Row
                key={index}
                name={asString(topic.topic_name, "Topic")}
                meta={`Marks ${fmtNum(asNumber(topic.marks_pct, 0), 0)}%`}
              />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Fix plan">
        {fixPlan.length === 0 ? (
          <Note>No fix plan steps were generated yet.</Note>
        ) : (
          <ol className="artifact-step-list">
            {fixPlan.map((step, index) => (
              <li key={index}>
                <span className="artifact-step-title">
                  {asString(step.topic_name, "Topic")}
                </span>
                <p className="artifact-step-body">{asString(step.action)}</p>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </RendererShell>
  );
};
