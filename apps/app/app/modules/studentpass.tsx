// apps/app/app/modules/studentpass.tsx — StudentPass: student discount packs & claimed perks tracker.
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
  getPass,
  generatePass,
  claimPass,
  createShare,
  shareUrl,
  type PassListResponse,
  type PassDto,
} from "../../lib/api";

export default function StudentPassScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [data, setData] = useState<PassListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [generating, setGenerating] = useState(false);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getPass(token);
        if (!cancelled) setData(res);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load your pass.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const generate = async () => {
    if (!token) return;
    setError(null);
    setGenerating(true);
    setShareSlug(null);
    try {
      const res = await generatePass(token);
      setData(res);
    } catch (e: any) {
      setError(e?.message ?? "Could not generate your pass.");
    } finally {
      setGenerating(false);
    }
  };

  const claim = async (p: PassDto) => {
    if (!token) return;
    setError(null);
    setClaimingId(p.id);
    try {
      const res = await claimPass(token, p.id);
      setData((prev) => {
        if (!prev) return prev;
        const passes = prev.passes.map((x) => (x.id === p.id ? res.pass : x));
        return {
          ...prev,
          passes,
          claimed_count: passes.filter((x) => x.is_claimed).length,
        };
      });
    } catch (e: any) {
      setError(e?.message ?? "Could not claim this benefit.");
    } finally {
      setClaimingId(null);
    }
  };

  const sharePass = async () => {
    if (!token || !user) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "pass_card",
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
              title="StudentPass"
              subtitle="Sign in to generate your student benefits pass."
              icon="🎫"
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
          StudentPass
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Free student packs — GitHub, JetBrains, Figma, Azure and more. Track what you have claimed.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {loading ? (
          <CampusGearLoadingState message="Loading your pass…" />
        ) : !data || data.passes.length === 0 ? (
          <CampusGearCard style={{ padding: 24, alignItems: "center" }}>
            <CampusGearEmptyState
              title="Your pass is empty"
              subtitle="Generate your StudentPass to unlock 7 free student benefit packs."
              icon="🎫"
            />
            <CampusGearButton
              title={generating ? "Generating…" : "Generate my pass"}
              onPress={generate}
              disabled={generating}
            />
          </CampusGearCard>
        ) : (
          <>
            {/* ── Summary ── */}
            <CampusGearCard style={{ marginBottom: 16 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <CampusGearText size={16} weight="600">Your pass</CampusGearText>
                <CampusGearText size={13} weight="600" style={{ color: theme.success }}>
                  Portal Verified ✓
                </CampusGearText>
              </View>
              <View style={{ flexDirection: "row" }}>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">Benefits available</CampusGearText>
                  <CampusGearText size={16} weight="600">{data.total}</CampusGearText>
                </View>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">Claimed</CampusGearText>
                  <CampusGearText size={16} weight="600">{data.claimed_count}</CampusGearText>
                </View>
              </View>
              <CampusGearText size={12} color="muted" style={{ marginTop: 8 }}>
                Pass code: CG-{user.id.slice(0, 8).toUpperCase()}
              </CampusGearText>
            </CampusGearCard>

            {/* ── Category filter ── */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
              {Array.from(new Set(["all", ...data.passes.map((p) => p.category ?? "general")])).map((cat) => (
                <CampusGearButton
                  key={cat}
                  title={cat === "all" ? "All" : cat[0].toUpperCase() + cat.slice(1)}
                  variant={categoryFilter === cat ? "primary" : "outline"}
                  onPress={() => setCategoryFilter(cat)}
                  style={{ marginRight: 8 }}
                />
              ))}
            </ScrollView>

            {/* ── Benefits ── */}
            {data.passes
              .filter((p) => categoryFilter === "all" || (p.category ?? "general") === categoryFilter)
              .map((p) => (
              <CampusGearCard key={p.id} style={{ marginBottom: 12 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <CampusGearText size={16} weight="600" style={{ flex: 1, paddingRight: 8 }}>
                    {p.benefit_name}
                  </CampusGearText>
                  {p.verified !== false && (
                    <CampusGearText size={12} weight="600" style={{ color: theme.success }}>
                      Verified ✓
                    </CampusGearText>
                  )}
                </View>
                <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                  {p.provider}
                  {p.category ? ` · ${p.category}` : ""}
                  {typeof p.valid_months === "number" ? ` · ${p.valid_months} mo validity` : ""}
                </CampusGearText>
                <CampusGearText size={14} style={{ marginTop: 8 }}>{p.description}</CampusGearText>
                <View style={{ marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
                    <CampusGearText size={14} color="muted">Claim at</CampusGearText>
                    <CampusGearText size={14} weight="600" style={{ flex: 1, textAlign: "right" }}>{p.claim_url}</CampusGearText>
                  </View>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                    <CampusGearText size={14} color="muted">Status</CampusGearText>
                    <CampusGearText size={14} weight="600" style={{ color: p.is_claimed ? theme.success : undefined }}>
                      {p.is_claimed ? "Claimed ✓" : "Not claimed"}
                    </CampusGearText>
                  </View>
                  {p.claimed_at && (
                    <CampusGearText size={14} color="muted" style={{ marginTop: 4 }}>
                      Claimed on {p.claimed_at}
                    </CampusGearText>
                  )}
                </View>
                {!p.is_claimed && (
                  <CampusGearButton
                    title={claimingId === p.id ? "Marking…" : "Mark as claimed"}
                    variant="outline"
                    onPress={() => claim(p)}
                    disabled={claimingId === p.id}
                    style={{ marginTop: 10 }}
                  />
                )}
              </CampusGearCard>
            ))}

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share pass card"}
              variant="outline"
              onPress={sharePass}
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



