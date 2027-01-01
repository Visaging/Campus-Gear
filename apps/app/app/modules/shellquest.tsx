// apps/app/app/modules/shellquest.tsx — ShellQuest: command-line quests with XP and levels.
import { useEffect, useState } from "react";
import { ScrollView, TouchableOpacity, View } from "react-native";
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
  listQuests,
  completeQuest,
  createShare,
  shareUrl,
  type QuestsOverview,
} from "../../lib/api";

type QuestFeedback = {
  correct: boolean;
  message: string;
  hint: string | null;
  levelUp: boolean;
};

export default function ShellQuestScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [overview, setOverview] = useState<QuestsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTrack, setActiveTrack] = useState<string | null>(null);
  const [activeQuestId, setActiveQuestId] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [hintShown, setHintShown] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<QuestFeedback | null>(null);

  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await listQuests(token);
        if (!cancelled) setOverview(res);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load quests.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const openQuest = (trackName: string, questId: string) => {
    if (activeTrack === trackName && activeQuestId === questId) return;
    setActiveTrack(trackName);
    setActiveQuestId(questId);
    setAnswer("");
    setHintShown(false);
    setFeedback(null);
    setError(null);
  };

  const closeQuest = () => {
    setActiveTrack(null);
    setActiveQuestId(null);
    setAnswer("");
    setHintShown(false);
    setFeedback(null);
  };

  const submitAnswer = async () => {
    if (!token || !activeQuestId) return;
    if (!answer.trim()) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await completeQuest(token, activeQuestId, answer.trim());
      setFeedback({
        correct: res.correct,
        message: res.message,
        hint: res.hint,
        levelUp: res.level_up,
      });
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              tracks: prev.tracks.map((t) =>
                t.track_name === res.track.track_name ? res.track : t
              ),
              total_xp: prev.tracks.reduce(
                (sum, t) => sum + (t.track_name === res.track.track_name ? res.track.xp : t.xp),
                0
              ),
              completed_total: prev.tracks.reduce(
                (sum, t) =>
                  sum +
                  (t.track_name === res.track.track_name ? res.track.completed_count : t.completed_count),
                0
              ),
            }
          : prev
      );
      if (res.correct) {
        setAnswer("");
        setHintShown(true);
      }
    } catch (e: any) {
      setError(e?.message ?? "Could not check your answer.");
    } finally {
      setSubmitting(false);
    }
  };

  const shareQuest = async () => {
    if (!token || !user) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "quest_card",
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
              title="ShellQuest"
              subtitle="Sign in to take on Git and terminal quests for XP."
              icon="🐚"
            />
            <CampusGearButton title="Sign in" onPress={() => router.push("/account")} />
            <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" />
          </CampusGearCard>
        </View>
      </CampusGearScreen>
    );
  }

  const activeQuest = overview?.tracks
    .find((t) => t.track_name === activeTrack)
    ?.quests.find((q) => q.id === activeQuestId) ?? null;

  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
          ShellQuest
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Answer real terminal questions, earn XP and level up each track.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {loading || !overview ? (
          <CampusGearLoadingState message="Loading quests…" />
        ) : (
          <>
            <CampusGearCard style={{ padding: 24, alignItems: "center", marginBottom: 16 }}>
              <CampusGearText size={14} color="muted">Total XP</CampusGearText>
              <CampusGearText size={28} weight="700">{overview.total_xp} XP</CampusGearText>
              <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                {overview.completed_total} / {overview.quests_total} quests completed
              </CampusGearText>
            </CampusGearCard>

            {overview.tracks.map((t) => {
              const pct = t.total_count > 0 ? Math.round((t.completed_count / t.total_count) * 100) : 0;
              return (
                <CampusGearCard key={t.track_name} style={{ marginBottom: 12 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 2 }}>
                    <CampusGearText size={16} weight="600">{t.title}</CampusGearText>
                    <CampusGearText size={14} weight="600" style={{ color: theme.accent }}>
                      Level {t.current_level}
                    </CampusGearText>
                  </View>
                  <CampusGearText size={14} color="muted">{t.description}</CampusGearText>
                  <View
                    style={{
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: theme.border,
                      overflow: "hidden",
                      marginTop: 8,
                    }}
                  >
                    <View style={{ height: 6, width: `${pct}%`, backgroundColor: theme.accent }} />
                  </View>
                  <CampusGearText size={14} color="muted" style={{ marginTop: 6, marginBottom: 4 }}>
                    {t.xp} XP · {t.completed_count}/{t.total_count} done · {t.xp_to_next_level} XP to level{" "}
                    {t.current_level + 1}
                  </CampusGearText>

                  {t.quests.map((q, qi) => {
                    const isActive = activeTrack === t.track_name && activeQuestId === q.id;
                    return (
                      <View key={q.id}>
                        <TouchableOpacity
                          disabled={q.completed}
                          activeOpacity={0.7}
                          onPress={() => openQuest(t.track_name, q.id)}
                          style={{
                            flexDirection: "row",
                            justifyContent: "space-between",
                            alignItems: "center",
                            paddingVertical: 8,
                            borderTopWidth: 1,
                            borderTopColor: theme.border,
                            opacity: q.completed ? 0.6 : 1,
                          }}
                        >
                          <View style={{ flex: 1, marginRight: 8 }}>
                            <CampusGearText size={14} weight="600">
                              {q.completed ? "✓ " : `${qi + 1}. `}
                              {q.title}
                            </CampusGearText>
                            <CampusGearText size={14} color="muted">{q.description}</CampusGearText>
                          </View>
                          <CampusGearText size={14} weight="600" style={{ color: q.completed ? theme.success : theme.accent }}>
                            {q.completed ? "Done" : `+${q.xp_reward} XP`}
                          </CampusGearText>
                        </TouchableOpacity>

                        {isActive && activeQuest && (
                          <View
                            style={{
                              borderTopWidth: 1,
                              borderTopColor: theme.border,
                              paddingTop: 10,
                              paddingBottom: 6,
                            }}
                          >
                            <CampusGearText size={16} weight="600" style={{ marginBottom: 4 }}>
                              {activeQuest.prompt}
                            </CampusGearText>

                            {feedback && (
                              <View style={{ marginBottom: 8 }}>
                                <CampusGearText
                                  size={14}
                                  weight="600"
                                  style={{ color: feedback.correct ? theme.success : theme.warning }}
                                >
                                  {feedback.message}
                                </CampusGearText>
                                {!feedback.correct && feedback.hint && (
                                  <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                                    Hint: {feedback.hint}
                                  </CampusGearText>
                                )}
                                {feedback.correct && feedback.levelUp && (
                                  <CampusGearText size={14} weight="600" style={{ color: theme.success, marginTop: 2 }}>
                                    🎉 Level up!
                                  </CampusGearText>
                                )}
                              </View>
                            )}

                            {!activeQuest.completed ? (
                              <>
                                <CampusGearInput
                                  value={answer}
                                  onChangeText={setAnswer}
                                  placeholder="Type the exact command or answer…"
                                  autoCapitalize="none"
                                  autoCorrect={false}
                                />
                                {!hintShown ? (
                                  <CampusGearButton
                                    title="Show hint"
                                    variant="ghost"
                                    onPress={() => setHintShown(true)}
                                    style={{ alignSelf: "flex-start", paddingVertical: 6, paddingHorizontal: 10 }}
                                  />
                                ) : (
                                  <CampusGearText size={14} color="muted" style={{ marginTop: 6 }}>
                                    Hint: {activeQuest.hint}
                                  </CampusGearText>
                                )}
                                <View style={{ flexDirection: "row", marginTop: 10 }}>
                                  <CampusGearButton
                                    title={submitting ? "Checking…" : "Submit answer"}
                                    onPress={submitAnswer}
                                    disabled={submitting || !answer.trim()}
                                    style={{ flex: 1 }}
                                  />
                                  <CampusGearButton
                                    title="Close"
                                    variant="ghost"
                                    onPress={closeQuest}
                                    style={{ marginLeft: 8 }}
                                  />
                                </View>
                              </>
                            ) : (
                              <CampusGearButton
                                title="Close"
                                variant="ghost"
                                onPress={closeQuest}
                                style={{ alignSelf: "flex-start", marginTop: 4 }}
                              />
                            )}
                          </View>
                        )}
                      </View>
                    );
                  })}
                </CampusGearCard>
              );
            })}

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share quest card"}
              variant="outline"
              onPress={shareQuest}
              disabled={sharing}
              style={{ marginTop: 4 }}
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


