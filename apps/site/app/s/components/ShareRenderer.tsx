"use strict";

import Link from "next/link";
import { FC, memo } from "react";
import { ShareResponse, shareTypeLabel } from "@/lib/share";
import { MockPaperRenderer } from "./renderers/MockPaperRenderer";
import { GapReportRenderer } from "./renderers/GapReportRenderer";
import { StreakCardRenderer } from "./renderers/StreakCardRenderer";
import { ResumeRenderer } from "./renderers/ResumeRenderer";
import { PortfolioRenderer } from "./renderers/PortfolioRenderer";
import { OppListRenderer } from "./renderers/OppListRenderer";
import { CampusMapRenderer } from "./renderers/CampusMapRenderer";
import { GuessrChallengeRenderer } from "./renderers/GuessrChallengeRenderer";
import { SprintCardRenderer } from "./renderers/SprintCardRenderer";
import { VivaCardRenderer } from "./renderers/VivaCardRenderer";
import { ToastCardRenderer } from "./renderers/ToastCardRenderer";
import { QuestCardRenderer } from "./renderers/QuestCardRenderer";
import { PassCardRenderer } from "./renderers/PassCardRenderer";
import { GigCardRenderer } from "./renderers/GigCardRenderer";
import { CalCardRenderer } from "./renderers/CalCardRenderer";
import { PortalCardRenderer } from "./renderers/PortalCardRenderer";

type RendererMap = Record<string, FC<{ share: ShareResponse }>>;

const RENDERERS: RendererMap = {
  mock_paper: MockPaperRenderer,
  gap_report: GapReportRenderer,
  streak_card: StreakCardRenderer,
  resume: ResumeRenderer,
  portfolio: PortfolioRenderer,
  opp_list: OppListRenderer,
  campus_map: CampusMapRenderer,
  guessr_challenge: GuessrChallengeRenderer,
  sprint_card: SprintCardRenderer,
  viva_card: VivaCardRenderer,
  toast_card: ToastCardRenderer,
  quest_card: QuestCardRenderer,
  pass_card: PassCardRenderer,
  gig_card: GigCardRenderer,
  cal_card: CalCardRenderer,
  portal_card: PortalCardRenderer,
};

interface ShareRendererProps {
  share: ShareResponse;
}

export const ShareRenderer: FC<ShareRendererProps> = memo(({ share }) => {
  const Renderer = RENDERERS[share.share_type];

  if (!Renderer) {
    return (
      <div className="renderer unknown">
        <div className="renderer-card">
          <h2>{shareTypeLabel(share.share_type)}</h2>
          <p className="artifact-note">
            This share link uses an item type we don&apos;t have a preview for yet.
          </p>
          <p className="artifact-meta">
            Type: <code>{share.share_type}</code> · Slug: <code>{share.slug}</code>
          </p>
          <p className="artifact-actions">
            <Link href="/modules" className="artifact-link">
              Explore all 15 modules →
            </Link>
          </p>
        </div>
      </div>
    );
  }

  return <Renderer share={share} />;
});
