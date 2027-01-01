// apps/app/app/modules/buildsprint.tsx — BuildSprint: 30-day project challenges with daily logs.
import { useEffect, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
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
  getSprints,
  joinSprint,
  logSprintDay,
  createShare,
  shareUrl,
  type SprintDto,
  type SprintChallenge,
} from "../../lib/api";

type Draft = { note: string; url: string };

export default function BuildSprintScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [sprints, setSprints] = useState<SprintDto[]>([]);
  const [challenges, setChallenges] = useState<SprintChallenge[]>([]);
  const [loading, setLoading] = useState(true);

  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [joiningName, setJoiningName] = useState<string | null>(null);
  const [loggingId, setLoggingId] = useState<string | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [shareForId, setShareForId] = useState<string | null>(null);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [logNotice, setLogNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getSprints(token);
        if (!cancelled) {
          setSprints(res.sprints);
          setChallenges(res.challenges);
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load sprints.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const draftFor = (id: string): Draft => drafts[id] ?? { note: "", url: "" };

  const updateDraft = (id: string, patch: Partial<Draft>) => {
    setDrafts((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? { note: "", url: "" }), ...patch },
    }));
  };

  const join = async (challenge: SprintChallenge) => {
    if (!token) return;
    setError(null);
    setJoiningName(challenge.name);
    setShareSlug(null);
    try {
      const res = await joinSprint(token, {
        challenge_name: challenge.name,
        total_days: challenge.total_days,
      });
      setSprints((prev) => [res.sprint, ...prev]);
    } catch (e: any) {
      setError(e?.message ?? "Could not join challenge.");
    } finally {
      setJoiningName(null);
    }
  };

  const logDay = async (sprint: SprintDto) => {
    if (!token) return;
    setError(null);
    setLoggingId(sprint.id);
    const draft = draftFor(sprint.id);
    try {
      const res = await logSprintDay(token, {
        sprint_id: sprint.id,
        note: draft.note.trim() || undefined,
        project_url: draft.url.trim() || undefined,
      });
      setSprints((prev) => prev.map((s) => (s.id === sprint.id ? res.sprint : s)));
      setDrafts((prev) => ({ ...prev, [sprint.id]: { note: "", url: "" } }));
      const parts = [`Logged Day ${res.day_logged}.`];
      if (res.proof_hash) parts.push(`#${res.proof_hash.slice(0, 8)}`);
      if (res.feedback) parts.push(res.feedback);
      setLogNotice(parts.join(" "));
    } catch (e: any) {
      setError(e?.message ?? "Could not log today's progress.");
    } finally {
      setLoggingId(null);
    }
  };

  const shareSprint = async (sprintId: string) => {
    if (!token || !user) return;
    setError(null);
    setSharingId(sprintId);
    setShareForId(sprintId);
    try {
      const res = await createShare(token, {
        share_type: "sprint_card",
        ref_id: sprintId,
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
              title="BuildSprint"
              subtitle="Sign in to join a 30-day build challenge and log your daily progress."
              icon="🏃‍♂️"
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
          BuildSprint
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Join a 30-day challenge, log one day at a time, and finish with a shipped project.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {logNotice && (
          <CampusGearCard style={{ marginBottom: 12 }}>
            <CampusGearText size={14} style={{ color: theme.success }}>{logNotice}</CampusGearText>
          </CampusGearCard>
        )}

        {loading ? (
          <CampusGearLoadingState message="Loading sprints…" />
        ) : (
          <>
            {/* ── Active sprints ── */}
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              Your sprints
            </CampusGearText>
            {sprints.length === 0 ? (
              <CampusGearCard style={{ marginBottom: 16 }}>
                <CampusGearText size={14} color="muted">
                  No sprints yet — join a challenge below to start day 1.
                </CampusGearText>
              </CampusGearCard>
            ) : (
              sprints.map((s) => {
                const draft = draftFor(s.id);
                return (
                  <CampusGearCard key={s.id} style={{ marginBottom: 12 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <CampusGearText size={16} weight="600" style={{ flex: 1, paddingRight: 8 }}>
                        {s.challenge_name}
                      </CampusGearText>
                      <CampusGearText
                        size={14}
                        weight="600"
                        style={{ color: s.is_completed ? theme.success : theme.accent }}
                      >
                        {s.is_completed ? "Completed ✓" : `${s.day_completed}/${s.total_days} days`}
                      </CampusGearText>
                    </View>
                    <View style={{ marginTop: 6 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
                        <CampusGearText size={14} color="muted">Progress</CampusGearText>
                        <CampusGearText size={14} weight="600">
                          Day {s.day_completed} of {s.total_days}
                        </CampusGearText>
                      </View>
                      {s.project_url ? (
                        <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                          <CampusGearText size={14} color="muted">Project</CampusGearText>
                          <CampusGearText size={14} weight="600" style={{ flex: 1, textAlign: "right" }}>
                            {s.project_url}
                          </CampusGearText>
                        </View>
                      ) : null}
                      {s.completed_at ? (
                        <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                          <CampusGearText size={14} color="muted">Finished</CampusGearText>
                          <CampusGearText size={14} weight="600">{s.completed_at}</CampusGearText>
                        </View>
                      ) : null}
                    </View>

                    {!s.is_completed && (
                      <>
                        <CampusGearInput
                          value={draft.note}
                          onChangeText={(text) => updateDraft(s.id, { note: text })}
                          placeholder="What did you do today?"
                          style={{ marginTop: 8 }}
                        />
                        <CampusGearInput
                          value={draft.url}
                          onChangeText={(text) => updateDraft(s.id, { url: text })}
                          placeholder="Project / proof URL (optional)"
                          style={{ marginTop: 8 }}
                        />
                        <CampusGearButton
                          title={loggingId === s.id ? "Logging…" : `Log day ${s.day_completed + 1}`}
                          onPress={() => logDay(s)}
                          disabled={loggingId === s.id}
                          style={{ marginTop: 10 }}
                        />
                      </>
                    )}

                    {s.logs.length > 0 && (
                      <View style={{ marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                        <CampusGearText size={14} weight="600" style={{ marginBottom: 4 }}>Daily log</CampusGearText>
                        {s.logs.map((l) => (
                          <CampusGearText key={l.id} size={14} color="muted" style={{ marginBottom: 3 }}>
                            Day {l.day} — {l.note || "Logged"}
                            {l.project_url ? ` · ${l.project_url}` : ""}
                            {l.proof_hash ? ` · #${l.proof_hash.slice(0, 8)}` : ""}
                          </CampusGearText>
                        ))}
                      </View>
                    )}

                    <CampusGearButton
                      title={sharingId === s.id ? "Creating link…" : "Share progress card"}
                      variant="outline"
                      onPress={() => shareSprint(s.id)}
                      disabled={sharingId === s.id}
                      style={{ marginTop: 10 }}
                    />
                    {shareSlug && shareForId === s.id && (
                      <CampusGearCard style={{ marginTop: 10 }}>
                        <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                          Share link ready:
                        </CampusGearText>
                        <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
                      </CampusGearCard>
                    )}
                  </CampusGearCard>
                );
              })
            )}

            {/* ── Challenge catalog ── */}
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8, marginTop: 8 }}>
              Challenges
            </CampusGearText>
            {challenges.map((c) => (
              <CampusGearCard key={c.name} style={{ marginBottom: 12 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <CampusGearText size={16} weight="600" style={{ flex: 1, paddingRight: 8 }}>{c.name}</CampusGearText>
                  <CampusGearText size={14} color="muted">{c.total_days} days</CampusGearText>
                </View>
                <CampusGearText size={14} color="muted" style={{ marginTop: 4 }}>{c.description}</CampusGearText>
                {c.resource_url ? (
                  <CampusGearButton
                    title="Curated guide ↗"
                    variant="ghost"
                    onPress={() => Linking.openURL(c.resource_url!)}
                    style={{ alignSelf: "flex-start", marginTop: 6 }}
                  />
                ) : null}
                <CampusGearButton
                  title={joiningName === c.name ? "Joining…" : "Join challenge"}
                  variant="outline"
                  onPress={() => join(c)}
                  disabled={joiningName !== null}
                  style={{ marginTop: 10 }}
                />
              </CampusGearCard>
            ))}
          </>
        )}

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}



