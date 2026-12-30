// apps/site/lib/share.ts — Share page API client

export interface ShareResponse {
  slug: string;
  share_type: string;
  ref_id: string;
  owner_id: string;
  views: number;
  /** Optional share title stored on the share row. */
  title?: string;
  /** Display name of the share owner. */
  owner_name?: string;
  /** Public-safe artifact resolved by the API, when available. */
  payload?: unknown;
}

function resolveApiBase(): string {
  const isDev = process.env.NODE_ENV === "development";
  const base =
    process.env.NEXT_PUBLIC_API_BASE || (isDev ? "http://localhost:8080" : undefined);
  if (!base) {
    throw new Error(
      "NEXT_PUBLIC_API_BASE must be set at build time (e.g. https://campusgear-api.onrender.com)",
    );
  }
  return base;
}

export async function fetchShare(slug: string): Promise<ShareResponse> {
  const res = await fetch(`${resolveApiBase()}/share/${slug}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Share API ${res.status}`);
  return res.json();
}

export const SHARE_TYPES: Record<string, string> = {
  mock_paper: "PYQ Mock Paper",
  gap_report: "Gap Report",
  streak_card: "Streak Card",
  resume: "Resume",
  portfolio: "Portfolio",
  opp_list: "Opportunities",
  campus_map: "Campus Map",
  guessr_challenge: "Guessr Challenge",
  sprint_card: "BuildSprint Card",
  viva_card: "VivaBot Card",
  toast_card: "ToastTech Card",
  quest_card: "ShellQuest Card",
  pass_card: "StudentPass Card",
  gig_card: "GigStart Card",
  cal_card: "CampusCal Card",
  portal_card: "Portal Card",
};

/** Friendly label for a share type, with a readable fallback. */
export function shareTypeLabel(shareType: string): string {
  return SHARE_TYPES[shareType] ?? shareType.replace(/_/g, " ");
}

/** Title shown on the share page: stored title, then type label. */
export function shareDisplayTitle(share: ShareResponse): string {
  const stored = share.title?.trim();
  if (stored) return stored;
  return SHARE_TYPES[share.share_type] ?? "Shared Content";
}
