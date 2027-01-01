// apps/app/app/modules/streak.tsx — Streak: daily check-in, XP and levels.
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import {
  CampusGearScreen,
  CampusGearCard,
  CampusGearText,
  CampusGearButton,
  CampusGearEmptyState,
  CampusGearLoadingState,
  useTheme,
} from "../components/design-system";
import { useRouter } from "expo-router";
import { useAuth } from "../../lib/auth";
import {
  getStreak,
  streakCheckin,
  claimPerk,
  buyStreakFreeze,
  createShare,
  shareUrl,
  type StreakStatus,
  type StreakCheckinResult,
  type ClaimPerkResult,
} from "../../lib/api";

export default function StreakScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [status, setStatus] = useState<StreakStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<StreakCheckinResult | null>(null);
  const [checkedInToday, setCheckedInToday] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [buyingFreeze, setBuyingFreeze] = useState(false);
  const [freezeMessage, setFreezeMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const s = await getStreak(token);
        if (!cancelled) setStatus(s);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load streak.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const checkin = async () => {
    if (!token) return;
    setError(null);
    setChecking(true);
    try {
      const res = await streakCheckin(token);
      setResult(res);
      setStatus(res.status);
      if (res.already_checked_in || res.xp_gained > 0) setCheckedInToday(true);
    } catch (e: any) {
      setError(e?.message ?? "Check-in failed.");
    } finally {
      setChecking(false);
    }
  };

  const claimPerkHandler = async (perkId: string) => {
    if (!token) return;
    setClaiming(perkId);
    setError(null);
    try {
      const res: ClaimPerkResult = await claimPerk(token, perkId);
      if (res.claimed) {
        setStatus(res.status);
      } else {
        setError("Perk not claimable yet — check your level.");
      }
    } catch (e: any) {
      setError(e?.message ?? "Failed to claim perk.");
    } finally {
      setClaiming(null);
    }
  };

  const buyFreezeHandler = async () => {
    if (!token) return;
    setBuyingFreeze(true);
    setError(null);
    setFreezeMessage(null);
    try {
      const res = await buyStreakFreeze(token);
      setStatus(res.status);
      setFreezeMessage(
        res.bought
          ? `Freeze token bought! You now have ${res.freeze_tokens} token${res.freeze_tokens === 1 ? "" : "s"}.`
          : "Need 100 XP to buy a streak freeze."
      );
    } catch (e: any) {
      setError(e?.message ?? "Could not buy streak freeze.");
    } finally {
      setBuyingFreeze(false);
    }
  };

  const shareCard = async () => {
    if (!token || !user) return;
    setSharing(true);
    setError(null);
    try {
      const res = await createShare(token, {
        share_type: "streak_card",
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
              title="Streak"
              subtitle="Sign in to build a daily study streak and earn XP."
              icon="🔥"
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
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
          Streak
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Check in every day to keep your streak alive and level up.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {loading || !status ? (
          <CampusGearLoadingState message="Loading streak…" />
        ) : (
          <>
            <CampusGearCard style={{ padding: 24, alignItems: "center", marginBottom: 16 }}>
              <CampusGearText style={{ fontSize: 48, lineHeight: 56 }}>🔥</CampusGearText>
              <CampusGearText size={28} weight="700">
                {status.current_streak} day{status.current_streak === 1 ? "" : "s"}
              </CampusGearText>
              <CampusGearText size={14} color="muted" style={{ marginBottom: 8 }}>
                Current streak
              </CampusGearText>
              <CampusGearText
                size={14}
                weight="600"
                style={{ color: status.active ? theme.success : theme.muted }}
              >
                {status.active ? "● Active" : "● Inactive"}
              </CampusGearText>
              <CampusGearText size={14} color="muted" style={{ marginTop: 8 }}>
                Best: {status.best_streak} day{status.best_streak === 1 ? "" : "s"}
                {status.last_activity_date ? ` · Last check-in: ${status.last_activity_date}` : ""}
              </CampusGearText>
            </CampusGearCard>

            <CampusGearCard style={{ marginBottom: 16 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <View>
                  <CampusGearText size={16} weight="600">Level {status.level}</CampusGearText>
                  <CampusGearText size={14} color="muted">{status.xp} XP total</CampusGearText>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <CampusGearText size={16} weight="600">{status.xp_to_next_level} XP</CampusGearText>
                  <CampusGearText size={14} color="muted">to next level</CampusGearText>
                </View>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.border }}>
                <View>
                  <CampusGearText size={14} weight="600">
                    {status.freeze_tokens ?? 0} freeze token{(status.freeze_tokens ?? 0) === 1 ? "" : "s"}
                  </CampusGearText>
                  <CampusGearText size={12} color="muted">Auto-protects one missed day</CampusGearText>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <CampusGearText size={14} weight="600" style={{ color: theme.accent }}>
                    {(status.xp_multiplier ?? 1).toFixed(2)}× XP
                  </CampusGearText>
                  <CampusGearText size={12} color="muted">Active multiplier</CampusGearText>
                </View>
              </View>
              <CampusGearButton
                title={buyingFreeze ? "Buying…" : "Buy freeze token (100 XP)"}
                variant="outline"
                onPress={buyFreezeHandler}
                disabled={buyingFreeze || status.xp < 100}
                style={{ marginTop: 10 }}
              />
              {freezeMessage && (
                <CampusGearText size={13} color="muted" style={{ marginTop: 6 }}>
                  {freezeMessage}
                </CampusGearText>
              )}
            </CampusGearCard>

            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
                XP Perks
              </CampusGearText>
              {status.perks.map((perk) => (
                <CampusGearCard
                  key={perk.id}
                  style={{ flexDirection: "row", padding: 12, marginBottom: 8 }}
                >
                  <View style={{ width: 40, justifyContent: "center", alignItems: "center" }}>
                    <CampusGearText size={20}>{perk.claimed ? "✅" : "🔒"}</CampusGearText>
                  </View>
                  <View style={{ flex: 1 }}>
                    <CampusGearText
                      size={14}
                      weight={perk.claimed ? "500" : "600"}
                      style={{ color: perk.claimed ? theme.muted : undefined }}
                    >
                      {perk.title}
                    </CampusGearText>
                    <CampusGearText size={12} color="muted" style={{ marginTop: 2 }}>
                      {perk.description}
                    </CampusGearText>
                    <CampusGearText size={12} color="muted">
                      Level {perk.level_required} · +{perk.xp_reward} XP
                    </CampusGearText>
                  </View>
                  <CampusGearButton
                    title={perk.claimed ? "Claimed" : "Claim"}
                    onPress={() => claimPerkHandler(perk.id)}
                    disabled={perk.claimed || claiming === perk.id}
                    variant={perk.claimed ? "ghost" : "outline"}
                  />
                </CampusGearCard>
              ))}
            </CampusGearCard>

            {result && (
              <CampusGearCard style={{ marginBottom: 16 }}>
                {result.already_checked_in ? (
                  <CampusGearText size={14} color="muted">
                    Already checked in today — come back tomorrow to keep the streak alive.
                  </CampusGearText>
                ) : (
                  <>
                    <CampusGearText size={16} weight="600" style={{ marginBottom: 4 }}>
                      +{result.xp_gained} XP · Streak {result.status.current_streak} day
                      {result.status.current_streak === 1 ? "" : "s"}!
                    </CampusGearText>
                    {result.streak_broken && (
                      <CampusGearText size={14} color="muted">
                        Your streak had lapsed — it restarted today.
                      </CampusGearText>
                    )}
                  </>
                )}
                {result.level_up && (
                  <CampusGearText size={14} weight="600" style={{ color: theme.success, marginTop: 4 }}>
                    🎉 Level up! You're now level {result.status.level}.
                  </CampusGearText>
                )}
                {result.boss_fight_due && (
                  <CampusGearText size={14} weight="600" style={{ color: theme.warning, marginTop: 4 }}>
                    ⚔️ Boss fight unlocked — a new challenge awaits!
                  </CampusGearText>
                )}
              </CampusGearCard>
            )}

            <CampusGearButton
              title={
                checking
                  ? "Checking in…"
                  : checkedInToday
                    ? "Checked in today ✓"
                    : "Check in today"
              }
              onPress={checkin}
              disabled={checking || checkedInToday}
            />

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share streak card"}
              variant="outline"
              onPress={shareCard}
              disabled={sharing}
              style={{ marginTop: 10 }}
            />
            {shareSlug && (
              <CampusGearCard style={{ marginTop: 12 }}>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                  Share link ready:
                </CampusGearText>
                <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
              </CampusGearCard>
            )}
          </>
        )}

        <CampusGearButton
          title="Go back to Hub"
          onPress={() => router.back()}
          variant="ghost"
          style={{ marginTop: 8 }}
        />
      </ScrollView>
    </CampusGearScreen>
  );
}


