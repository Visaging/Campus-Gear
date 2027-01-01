// apps/app/app/modules/opportunity-radar.tsx — Opportunity Radar: matched hackathons, internships & scholarships.
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import {
  CampusGearScreen,
  CampusGearCard,
  CampusGearText,
  CampusGearButton,
  CampusGearEmptyState,
  CampusGearLoadingState,
  useTheme,
} from "../components/design-system";
import { useAuth } from "../../lib/auth";
import {
  getOpportunities,
  applyOpportunity,
  createShare,
  shareUrl,
  type OpportunitiesResponse,
  type OpportunityDto,
} from "../../lib/api";

const TYPE_FILTERS = [
  { id: "all", label: "All" },
  { id: "internship", label: "Internships" },
  { id: "scholarship", label: "Scholarships" },
  { id: "hackathon", label: "Hackathons" },
] as const;

export default function OpportunityRadarScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [data, setData] = useState<OpportunitiesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOpps = async (nextType = typeFilter, refresh = false) => {
    if (!token) return;
    if (refresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await getOpportunities(token, { type: nextType, refresh });
      setData(res);
    } catch (e: any) {
      setError(e?.message ?? "Failed to load opportunities.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getOpportunities(token, { type: typeFilter });
        if (!cancelled) setData(res);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load opportunities.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token, typeFilter]);

  const save = async (opp: OpportunityDto) => {
    if (!token) return;
    setError(null);
    setSavingId(opp.id);
    try {
      await applyOpportunity(token, opp.id);
      setData((prev) =>
        prev
          ? {
              ...prev,
              opportunities: prev.opportunities.map((o) =>
                o.id === opp.id ? { ...o, saved: true } : o
              ),
            }
          : prev
      );
    } catch (e: any) {
      setError(e?.message ?? "Could not save opportunity.");
    } finally {
      setSavingId(null);
    }
  };

  const shareList = async () => {
    if (!token || !user) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "opp_list",
        ref_id: user.id,
        owner_id: user.id,
      });
      setShareSlug(res.slug);
    } catch (e: any) {
      setError(e?.message ?? "Failed to create share link.");
    } finally {
      setSharing(false);
    }
  };

  // ── Auth gate ──────────────────────────────────────────────────────────────
  if (!ready) {
    return (
      <CampusGearScreen>
        <CampusGearLoadingState message="Checking account…" />
      </CampusGearScreen>
    );
  }

  if (!token || !user) {
    return (
      <CampusGearScreen>
        <View style={{ flex: 1, padding: 20, justifyContent: "center" }}>
          <CampusGearCard style={{ padding: 24, alignItems: "center" }}>
            <CampusGearEmptyState
              title="Opportunity Radar"
              subtitle="Sign in to see hackathons, internships and scholarships matched to your profile."
              icon="🎯"
            />
            <CampusGearButton title="Sign in" onPress={() => router.push("/account")} />
            <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" />
          </CampusGearCard>
        </View>
      </CampusGearScreen>
    );
  }

  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
          Opportunity Radar
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Hackathons, internships and scholarships matched to your branch, year and CGPA.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
          {TYPE_FILTERS.map((f) => (
            <CampusGearButton
              key={f.id}
              title={f.label}
              variant={typeFilter === f.id ? "primary" : "outline"}
              onPress={() => setTypeFilter(f.id)}
              style={{ marginRight: 8 }}
            />
          ))}
          <CampusGearButton
            title={refreshing ? "Refreshing…" : "Refresh"}
            variant="ghost"
            onPress={() => loadOpps(typeFilter, true)}
            disabled={refreshing || loading}
          />
        </ScrollView>

        {loading ? (
          <CampusGearLoadingState message="Scanning opportunities…" />
        ) : !data || data.opportunities.length === 0 ? (
          <CampusGearCard style={{ padding: 24, alignItems: "center" }}>
            <CampusGearEmptyState
              title="No opportunities yet"
              subtitle="The opportunity catalog will show up here once it is seeded."
              icon="🎯"
            />
          </CampusGearCard>
        ) : (
          <>
            {/* ── Match profile ── */}
            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Your match profile</CampusGearText>
              <View style={{ flexDirection: "row" }}>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">Branch</CampusGearText>
                  <CampusGearText size={16} weight="600">{data.profile.branch || "—"}</CampusGearText>
                </View>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">Year</CampusGearText>
                  <CampusGearText size={16} weight="600">
                    {data.profile.year > 0 ? `Year ${data.profile.year}` : "—"}
                  </CampusGearText>
                </View>
              </View>
              <View style={{ flexDirection: "row", marginTop: 8 }}>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">CGPA</CampusGearText>
                  <CampusGearText size={16} weight="600">
                    {data.profile.cgpa > 0 ? data.profile.cgpa.toFixed(2) : "—"}
                  </CampusGearText>
                </View>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">Opportunities</CampusGearText>
                  <CampusGearText size={16} weight="600">{data.opportunities.length}</CampusGearText>
                </View>
              </View>
            </CampusGearCard>

            {/* ── Opportunities ── */}
            {data.opportunities.map((opp) => (
              <CampusGearCard key={opp.id} style={{ marginBottom: 12 }}>
                <CampusGearText size={16} weight="600">{opp.title}</CampusGearText>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6 }}>
                  <CampusGearText size={14} color="muted">{opp.opportunity_type}</CampusGearText>
                  <CampusGearText size={14} weight="600" style={{ color: theme.accent }}>
                    {Math.round(opp.match_score)}% match
                  </CampusGearText>
                </View>
                <CampusGearText size={14} style={{ marginTop: 8 }}>{opp.description}</CampusGearText>
                <View style={{ marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
                    <CampusGearText size={14} color="muted">Deadline</CampusGearText>
                    <CampusGearText size={14} weight="600">{opp.deadline}</CampusGearText>
                  </View>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                    <CampusGearText size={14} color="muted">Time left</CampusGearText>
                    <CampusGearText size={14} weight="600">
                      {opp.days_left < 0
                        ? "Deadline passed"
                        : opp.days_left === 0
                        ? "Due today"
                        : `${opp.days_left} days left`}
                    </CampusGearText>
                  </View>
                  {opp.min_cgpa > 0 && (
                    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                      <CampusGearText size={14} color="muted">Min CGPA</CampusGearText>
                      <CampusGearText size={14} weight="600">{opp.min_cgpa.toFixed(2)}</CampusGearText>
                    </View>
                  )}
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                    <CampusGearText size={14} color="muted">Eligibility</CampusGearText>
                    <CampusGearText size={14} weight="600" style={{ color: opp.eligible ? theme.success : theme.error }}>
                      {opp.eligible ? "Eligible ✓" : "Not eligible"}
                    </CampusGearText>
                  </View>
                </View>
                {opp.source_url ? (
                  <CampusGearText size={14} color="muted" style={{ marginTop: 8 }}>{opp.source_url}</CampusGearText>
                ) : null}
                <CampusGearButton
                  title={opp.saved ? "Saved ✓" : savingId === opp.id ? "Saving…" : "Save opportunity"}
                  variant="outline"
                  onPress={() => save(opp)}
                  disabled={opp.saved || savingId === opp.id}
                  style={{ marginTop: 10 }}
                />
              </CampusGearCard>
            ))}

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share opportunity list"}
              variant="outline"
              onPress={shareList}
              disabled={sharing}
            />
            {shareSlug && (
              <CampusGearCard style={{ marginTop: 12 }}>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Share link ready:</CampusGearText>
                <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
              </CampusGearCard>
            )}
          </>
        )}

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}



