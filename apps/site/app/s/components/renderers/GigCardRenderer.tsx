"use strict";

import { FC } from "react";
import { ShareResponse } from "@/lib/share";
import {
  asFlexibleList,
  asRecord,
  asString,
  fmtDate,
  payloadOf,
} from "@/lib/shareFormat";
import {
  ArtifactMeta,
  BulletList,
  FallbackCard,
  Note,
  RendererShell,
  Section,
} from "./ShareParts";

interface GigCardRendererProps {
  share: ShareResponse;
}

function pricingLines(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return pricingLines(parsed);
      } catch {
        return [trimmed];
      }
    }
    return [trimmed];
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0);
  }
  const record = asRecord(value);
  if (record) {
    return Object.entries(record).map(([key, val]) => {
      const display =
        typeof val === "number" ? String(val) : asString(val, "");
      return display ? `${key}: ${display}` : key;
    });
  }
  return [];
}

export const GigCardRenderer: FC<GigCardRendererProps> = ({ share }) => {
  const payload = payloadOf(share);
  if (!payload) return <FallbackCard share={share} heading="GigStart Card" />;

  const skill = asString(payload.skill, "Gig Card");
  const packages = asFlexibleList(payload.packages);
  const pricing = pricingLines(payload.pricing);

  return (
    <RendererShell kind="gig-card">
      <h2>{skill}</h2>
      <ArtifactMeta items={["Gig card", fmtDate(payload.created_at)]} />

      <Section title="Packages">
        {packages.length === 0 ? (
          <Note>No packages listed yet.</Note>
        ) : (
          <BulletList items={packages} />
        )}
      </Section>

      {pricing.length > 0 ? (
        <Section title="Pricing">
          <BulletList items={pricing} />
        </Section>
      ) : null}

      <Note>Book this gig through Campus Gear.</Note>
    </RendererShell>
  );
};
