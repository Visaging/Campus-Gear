// apps/app/app/modules/gigstart.tsx — GigStart: micro-gig profile builder & earning ideas catalog.
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import {
  CampusGearScreen,
  CampusGearCard,
  CampusGearText,
  CampusGearButton,
  CampusGearInput,
  CampusGearEmptyState,
  CampusGearLoadingState,
  useTheme,
} from "../components/design-system";
import { useAuth } from "../../lib/auth";
import {
  getGigs,
  createGigProfile,
  estimateGigRate,
  toggleGigBookmark,
  createShare,
  shareUrl,
  type GigProfile,
  type GigIdea,
  type GigEstimateResult,
} from "../../lib/api";

const GIG_CATEGORIES = ["all", "design", "tech", "writing", "media", "tutoring", "events", "social"] as const;

function splitLines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export default function GigStartScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [profiles, setProfiles] = useState<GigProfile[]>([]);
  const [ideas, setIdeas] = useState<GigIdea[]>([]);
  const [loading, setLoading] = useState(true);

  const [skill, setSkill] = useState("");
  const [packagesText, setPackagesText] = useState("");
  const [pricing, setPricing] = useState("");

  const [creating, setCreating] = useState(false);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [shareForId, setShareForId] = useState<string | null>(null);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [bookmarkingId, setBookmarkingId] = useState<string | null>(null);
  const [estCategory, setEstCategory] = useState("tech");
  const [estHours, setEstHours] = useState("4");
  const [estExp, setEstExp] = useState<"beginner" | "intermediate" | "experienced">("beginner");
  const [estimating, setEstimating] = useState(false);
  const [estimate, setEstimate] = useState<GigEstimateResult | null>(null);

  const refreshIdeas = async (opts?: { category?: string; q?: string; shuffle?: boolean }) => {
    if (!token) return;
    setError(null);
    try {
      const res = await getGigs(token, {
        category: opts?.category ?? categoryFilter,
        q: opts?.q ?? searchQuery,
        shuffle: opts?.shuffle,
      });
      setProfiles(res.profiles);
      setIdeas(res.ideas);
    } catch (e: any) {
      setError(e?.message ?? "Failed to refresh gigs.");
    }
  };

  const toggleBookmark = async (profileId: string) => {
    if (!token) return;
    setBookmarkingId(profileId);
    setError(null);
    try {
      const res = await toggleGigBookmark(token, profileId);
      setProfiles((prev) =>
        prev.map((p) => (p.id === profileId ? { ...p, is_bookmarked: res.is_bookmarked } : p))
      );
    } catch (e: any) {
      setError(e?.message ?? "Could not update bookmark.");
    } finally {
      setBookmarkingId(null);
    }
  };

  const runEstimate = async () => {
    if (!token) return;
    const hours = parseFloat(estHours);
    if (!isFinite(hours) || hours <= 0) {
      setError("Enter valid estimated hours (> 0).");
      return;
    }
    setEstimating(true);
    setError(null);
    try {
      const res = await estimateGigRate(token, {
        category: estCategory,
        hours,
        experience: estExp,
      });
      setEstimate(res);
    } catch (e: any) {
      setError(e?.message ?? "Rate estimation failed.");
    } finally {
      setEstimating(false);
    }
  };

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getGigs(token);
        if (!cancelled) {
          setProfiles(res.profiles);
          setIdeas(res.ideas);
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load gigs.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const create = async () => {
    if (!token) return;
    if (!skill.trim()) {
      setError("Enter the skill you want to sell first.");
      return;
    }
    setError(null);
    setCreating(true);
    setShareSlug(null);
    try {
      const pkgs = splitLines(packagesText);
      const res = await createGigProfile(token, {
        skill: skill.trim(),
        packages: pkgs.length ? pkgs : undefined,
        pricing: pricing.trim() || undefined,
      });
      setProfiles((prev) => [res.profile, ...prev]);
      setSkill("");
      setPackagesText("");
      setPricing("");
    } catch (e: any) {
      setError(e?.message ?? "Could not save gig profile.");
    } finally {
      setCreating(false);
    }
  };

  const shareProfile = async (profileId: string) => {
    if (!token || !user) return;
    setError(null);
    setSharingId(profileId);
    setShareForId(profileId);
    try {
      const res = await createShare(token, {
        share_type: "gig_card",
        ref_id: profileId,
        owner_id: user.id,
      });
      setShareSlug(res.slug);
    } catch (e: any) {
      setError(e?.message ?? "Failed to create share link.");
    } finally {
      setSharingId(null);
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
              title="GigStart"
              subtitle="Sign in to build your micro-gig profile and earn your first ₹ in college."
              icon="💰"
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
          GigStart
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Turn a skill into a paid micro-gig — package it, price it, and start with one of the ideas below.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {loading ? (
          <CampusGearLoadingState message="Loading gigs…" />
        ) : (
          <>
            {/* ── New gig profile ── */}
            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Create a gig profile</CampusGearText>
              <CampusGearInput
                value={skill}
                onChangeText={setSkill}
                placeholder="Skill — e.g. Poster design, Python tutoring"
              />
              <CampusGearInput
                value={packagesText}
                onChangeText={setPackagesText}
                placeholder="Packages — one per line (e.g. 1 poster: ₹200)"
                multiline
                style={{ minHeight: 90, marginTop: 8 }}
              />
              <CampusGearInput
                value={pricing}
                onChangeText={setPricing}
                placeholder="Pricing note (optional) — e.g. ₹200–500 per task"
                style={{ marginTop: 8 }}
              />
              <CampusGearButton
                title={creating ? "Saving…" : "Add gig profile"}
                onPress={create}
                disabled={creating}
                style={{ marginTop: 12 }}
              />
            </CampusGearCard>

            {/* ── Your profiles ── */}
            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Your gig profiles</CampusGearText>
              {profiles.length === 0 ? (
                <CampusGearText size={14} color="muted">
                  No gig profiles yet — create one above.
                </CampusGearText>
              ) : (
                profiles.map((p, idx) => (
                  <View
                    key={p.id}
                    style={{
                      paddingVertical: 10,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: theme.border,
                    }}
                  >
                    <CampusGearText size={16} weight="600">{p.skill}</CampusGearText>
                    {p.pricing ? (
                      <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                        Pricing: {p.pricing}
                      </CampusGearText>
                    ) : null}
                    {p.packages.length > 0 &&
                      p.packages.map((pkg, i) => (
                        <CampusGearText key={i} size={14} style={{ marginTop: 4 }}>• {pkg}</CampusGearText>
                      ))}
                    <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
                      <CampusGearButton
                        title={
                          bookmarkingId === p.id
                            ? "Saving…"
                            : p.is_bookmarked
                            ? "Saved ★"
                            : "Save ☆"
                        }
                        variant="outline"
                        onPress={() => toggleBookmark(p.id)}
                        disabled={bookmarkingId === p.id}
                      />
                      <CampusGearButton
                        title={sharingId === p.id ? "Creating link…" : "Share gig card"}
                        variant="outline"
                        onPress={() => shareProfile(p.id)}
                        disabled={sharingId === p.id}
                        style={{ flex: 1 }}
                      />
                    </View>
                    {shareSlug && shareForId === p.id && (
                      <CampusGearCard style={{ marginTop: 10 }}>
                        <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                          Share link ready:
                        </CampusGearText>
                        <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
                      </CampusGearCard>
                    )}
                  </View>
                ))
              )}
            </CampusGearCard>

            {/* ── Rate estimator ── */}
            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Rate estimator</CampusGearText>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }}>
                {GIG_CATEGORIES.filter((c) => c !== "all").map((c) => (
                  <CampusGearButton
                    key={c}
                    title={c[0].toUpperCase() + c.slice(1)}
                    variant={estCategory === c ? "primary" : "outline"}
                    onPress={() => setEstCategory(c)}
                    style={{ marginRight: 8 }}
                  />
                ))}
              </ScrollView>
              <CampusGearInput
                value={estHours}
                onChangeText={setEstHours}
                placeholder="Estimated hours — e.g. 4"
                keyboardType="numeric"
                style={{ marginBottom: 8 }}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                {(["beginner", "intermediate", "experienced"] as const).map((lvl) => (
                  <CampusGearButton
                    key={lvl}
                    title={lvl[0].toUpperCase() + lvl.slice(1)}
                    variant={estExp === lvl ? "primary" : "outline"}
                    onPress={() => setEstExp(lvl)}
                  />
                ))}
              </View>
              <CampusGearButton
                title={estimating ? "Estimating…" : "Estimate rate"}
                onPress={runEstimate}
                disabled={estimating}
              />
              {estimate && (
                <View style={{ marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <CampusGearText size={16} weight="700" style={{ color: theme.accent }}>
                    ₹{estimate.suggested_low} – ₹{estimate.suggested_high} (₹{estimate.hourly_rate}/hr)
                  </CampusGearText>
                  <CampusGearText size={13} color="muted" style={{ marginTop: 4 }}>{estimate.note}</CampusGearText>
                </View>
              )}
            </CampusGearCard>

            {/* ── Ideas catalog ── */}
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <CampusGearText size={16} weight="600">
                Ideas that pay on campus ({ideas.length})
              </CampusGearText>
              <CampusGearButton
                title="Shuffle"
                variant="outline"
                onPress={() => refreshIdeas({ shuffle: true })}
              />
            </View>
            <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
              <CampusGearInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search gig ideas…"
                style={{ flex: 1 }}
              />
              <CampusGearButton
                title="Search"
                variant="outline"
                onPress={() => refreshIdeas({ q: searchQuery })}
              />
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
              {GIG_CATEGORIES.map((c) => (
                <CampusGearButton
                  key={c}
                  title={c === "all" ? "All" : c[0].toUpperCase() + c.slice(1)}
                  variant={categoryFilter === c ? "primary" : "outline"}
                  onPress={() => {
                    setCategoryFilter(c);
                    refreshIdeas({ category: c });
                  }}
                  style={{ marginRight: 8 }}
                />
              ))}
            </ScrollView>
            {ideas.map((idea) => (
              <CampusGearCard key={idea.title} style={{ marginBottom: 12 }}>
                <CampusGearText size={16} weight="600">{idea.title}</CampusGearText>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
                  <CampusGearText size={14} color="muted">{idea.category}</CampusGearText>
                  <CampusGearText size={14} weight="600" style={{ color: theme.accent }}>
                    {idea.price_range}
                  </CampusGearText>
                </View>
                <View style={{ marginTop: 8 }}>
                  {idea.first_steps.map((step, i) => (
                    <CampusGearText key={i} size={14} style={{ marginBottom: 3 }}>
                      {i + 1}. {step}
                    </CampusGearText>
                  ))}
                </View>
                {idea.platforms.length > 0 && (
                  <CampusGearText size={14} color="muted" style={{ marginTop: 6 }}>
                    Where to find clients: {idea.platforms.join(" · ")}
                  </CampusGearText>
                )}
              </CampusGearCard>
            ))}
          </>
        )}

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}



