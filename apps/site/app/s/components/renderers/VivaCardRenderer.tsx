"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asBool,
  asNumber,
  asRecordArray,
  asString,
  fmtDateTime,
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

interface VivaCardRendererProps {
  share: ShareResponse;
}

export const VivaCardRenderer: FC<VivaCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="VivaBot Card" />;

  const topic = asString(payload.topic_name, "Mock Viva");
  const mode = asString(payload.mode);
  const score = asNumber(payload.score, 0);
  const letter = asString(payload.letter_grade);
  const graded = asBool(payload.graded);
  const results = asRecordArray(payload.results);

  return (
    <RendererShell kind="viva-card">
      <h2>{topic}</h2>
      <ArtifactMeta
        items={[mode ? `${mode} mode` : null, fmtDateTime(payload.created_at)]}
      />
      <StatGrid>
        <Stat label="Score" value={`${fmtNum(score, 0)}%`} />
        <Stat label="Grade" value={letter || "—"} />
      </StatGrid>
      {!graded ? <Note>This viva session hasn&apos;t been graded yet.</Note> : null}

      <Section title={`Answers (${results.length})`}>
        {results.length === 0 ? (
          <Note>No answers were recorded yet.</Note>
        ) : (
          <ul className="artifact-row-list">
            {results.map((result, index) => {
              const resultScore = asNumber(result.score, 0);
              const resultGrade = asString(result.letter_grade);
              return (
                <Row
                  key={index}
                  name={asString(result.question_text, "Question")}
                  meta={`${fmtNum(resultScore, 0)}% · ${resultGrade || "—"}`}
                />
              );
            })}
          </ul>
        )}
      </Section>
    </RendererShell>
  );
};
