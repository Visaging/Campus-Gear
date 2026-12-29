"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asNumber,
  asRecord,
  asString,
  fmtDateTime,
  fmtDuration,
  fmtNum,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  ChipList,
  FallbackCard,
  Note,
  RendererShell,
  Section,
  Stat,
  StatGrid,
} from "./ShareParts";

interface ToastCardRendererProps {
  share: ShareResponse;
}

function fillerChips(value: unknown): string[] {
  let record = asRecord(value);
  if (!record && typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      record = asRecord(parsed);
    } catch {
      record = null;
    }
  }
  if (!record) return [];
  return Object.entries(record).map(([word, count]) => {
    const display =
      typeof count === "number" ? String(count) : asString(count, "");
    return display ? `${word}: ${display}` : word;
  });
}

export const ToastCardRenderer: FC<ToastCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="ToastTech Card" />;

  const title = asString(payload.title, "ToastTech Report");
  const wordCount = asNumber(payload.word_count, 0);
  const wpm = asNumber(payload.wpm, 0);
  const duration = asNumber(payload.duration_seconds, 0);
  const toastScore = asNumber(payload.toast_score, 0);
  const fillerCount = asNumber(payload.filler_word_count, 0);
  const fillerEntries = fillerChips(payload.filler_breakdown);

  return (
    <RendererShell kind="toast-card">
      <h2>{title}</h2>
      <ArtifactMeta items={[fmtDateTime(payload.created_at)]} />
      <StatGrid>
        <Stat label="Toast score" value={fmtNum(toastScore, 0)} />
        <Stat label="Words per minute" value={fmtNum(wpm, 0)} />
        <Stat label="Words" value={wordCount} />
        <Stat label="Duration" value={fmtDuration(duration)} />
        <Stat label="Filler words" value={fillerCount} />
      </StatGrid>
      {fillerEntries.length > 0 ? (
        <Section title="Filler words used">
          <ChipList items={fillerEntries} label="Filler words used" />
        </Section>
      ) : null}
      <Note>
        Record a new speaking session in Campus Gear to track your progress.
      </Note>
    </RendererShell>
  );
};
