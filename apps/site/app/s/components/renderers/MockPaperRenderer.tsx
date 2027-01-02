"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asRecordArray,
  asString,
  fmtNum,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  FallbackCard,
  Note,
  RendererShell,
  Section,
} from "./ShareParts";

interface MockPaperRendererProps {
  share: ShareResponse;
}

export const MockPaperRenderer: FC<MockPaperRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="PYQ Mock Paper" />;

  const title = asString(payload.title, "PYQ Mock Paper");
  const courseName = asString(payload.course_name);
  const courseCode = asString(payload.course_code);
  const year = asNumber(payload.year, 0);
  const examType = asString(payload.exam_type);
  const totalMarks = asNumber(payload.total_marks, 0);
  const questions = asRecordArray(payload.questions);

  return (
    <RendererShell kind="mock-paper">
      <h2>{title}</h2>
      <ArtifactMeta
        items={[
          courseName,
          courseCode,
          year ? String(year) : null,
          examType,
          totalMarks ? `${fmtNum(totalMarks)} marks` : null,
        ]}
      />
      <Section title={`Questions (${questions.length})`}>
        {questions.length === 0 ? (
          <Note>No questions are saved for this paper yet.</Note>
        ) : (
          <ol className="artifact-q-list">
            {questions.map((question, index) => {
              const marks = asNumber(question.marks, 0);
              const questionYear = asNumber(question.year_seen, 0);
              const topic = asString(question.topic_name);
              return (
                <li key={index} className="artifact-q">
                  <p className="artifact-q-text">
                    {asString(question.question_text, "Question")}
                  </p>
                  <ArtifactMeta
                    items={[
                      marks ? `${fmtNum(marks)} marks` : null,
                      topic,
                      questionYear && questionYear !== year ? `Exam year: ${questionYear}` : null,
                    ]}
                  />
                </li>
              );
            })}
          </ol>
        )}
      </Section>
      <Note>Open Campus Gear to practise this paper or download it as a PDF.</Note>
    </RendererShell>
  );
};
