// apps/app/app/modules/vivabot.tsx — VivaBot: oral exam simulator with answer grading.
import { useEffect, useState } from "react";
import { ScrollView, TouchableOpacity, View } from "react-native";
import { useRouter } from "expo-router";
import * as Speech from "expo-speech";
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
  listPyqCourses,
  startVivaSession,
  gradeViva,
  listVivaSessions,
  createShare,
  shareUrl,
  type PyqCourseSummary,
  type VivaStartResult,
  type VivaGradeResult,
  type VivaSessionSummary,
} from "../../lib/api";

const QUESTION_COUNT = 3;

export default function VivaBotScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [history, setHistory] = useState<VivaSessionSummary[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [topic, setTopic] = useState("");
  const [difficulty, setDifficulty] = useState<"easy" | "moderate" | "hard">("moderate");

  const [session, setSession] = useState<VivaStartResult | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [grade, setGrade] = useState<VivaGradeResult | null>(null);

  const [starting, setStarting] = useState(false);
  const [grading, setGrading] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshHistory = async (t: string) => {
    try {
      const res = await listVivaSessions(t);
      setHistory(res.sessions);
    } catch {
      // history is non-critical
    }
  };

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await listPyqCourses(token);
        if (!cancelled) setCourses(res.courses);
      } catch {
        // courses are optional — the user can still type a topic
      }
      await refreshHistory(token);
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const begin = async () => {
    if (!token) return;
    const trimmed = topic.trim();
    if (!selectedCourseId && !trimmed) {
      setError("Enter a topic or pick one of your PYQ courses first.");
      return;
    }
    setError(null);
    setStarting(true);
    try {
      const res = await startVivaSession(token, {
        ...(selectedCourseId ? { course_id: selectedCourseId } : { topic_name: trimmed }),
        mode: "text",
        count: QUESTION_COUNT,
        difficulty,
      });
      setSession(res);
      setAnswers(res.questions.map(() => ""));
      setGrade(null);
      setShareSlug(null);
    } catch (e: any) {
      setError(e?.message ?? "Could not start the viva session.");
    } finally {
      setStarting(false);
    }
  };

  const submitAnswers = async () => {
    if (!token || !session) return;
    setError(null);
    setGrading(true);
    try {
      const res = await gradeViva(token, session.session_id, answers);
      setGrade(res);
      setShareSlug(null);
      await refreshHistory(token);
    } catch (e: any) {
      setError(e?.message ?? "Grading failed.");
    } finally {
      setGrading(false);
    }
  };

  const newSession = () => {
    setSession(null);
    setAnswers([]);
    setGrade(null);
    setShareSlug(null);
    setError(null);
  };

  const shareViva = async () => {
    if (!token || !user || !grade) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "viva_card",
        ref_id: grade.session_id,
        owner_id: user.id,
      });
      setShareSlug(res.slug);
    } catch (e: any) {
      setError(e?.message ?? "Failed to create share link.");
    } finally {
      setSharing(false);
    }
  };

  const readAloud = (text: string) => {
    try {
      Speech.stop();
      Speech.speak(text, { language: "en-US" });
    } catch {
      // speech is best-effort
    }
  };

  const setAnswerAt = (index: number, value: string) => {
    setAnswers((prev) => prev.map((a, i) => (i === index ? value : a)));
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
              title="VivaBot"
              subtitle="Sign in to practise oral exams and get instant answer feedback."
              icon="🎤"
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
          VivaBot
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Answer {QUESTION_COUNT} viva questions and get them graded on relevance, depth and clarity.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {/* ── Setup: pick a topic or course ── */}
        {!session && !grade && (
          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              What do you want to be quizzed on?
            </CampusGearText>
            <CampusGearInput
              value={topic}
              onChangeText={(t) => {
                setTopic(t);
                if (t.trim()) setSelectedCourseId(null);
              }}
              placeholder="e.g. Operating Systems, DBMS, Data Structures…"
            />
            {courses.length > 0 && (
              <>
                <CampusGearText size={14} color="muted" style={{ marginTop: 12, marginBottom: 8 }}>
                  Or use questions from one of your PYQ courses:
                </CampusGearText>
                <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                  {courses.map((c) => {
                    const active = selectedCourseId === c.id;
                    return (
                      <TouchableOpacity
                        key={c.id}
                        onPress={() => {
                          setSelectedCourseId(active ? null : c.id);
                          setTopic("");
                        }}
                        style={{
                          paddingVertical: 6,
                          paddingHorizontal: 12,
                          borderRadius: 16,
                          borderWidth: 1,
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? theme.accent : "transparent",
                          marginRight: 8,
                          marginBottom: 8,
                        }}
                      >
                        <CampusGearText size={14} style={{ color: active ? theme.onAccent : theme.text }}>
                          {c.name}
                        </CampusGearText>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </>
            )}
            <CampusGearText size={14} color="muted" style={{ marginTop: 12, marginBottom: 8 }}>
              Difficulty
            </CampusGearText>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {(["easy", "moderate", "hard"] as const).map((level) => {
                const active = difficulty === level;
                return (
                  <CampusGearButton
                    key={level}
                    title={level[0].toUpperCase() + level.slice(1)}
                    variant={active ? "primary" : "outline"}
                    onPress={() => setDifficulty(level)}
                  />
                );
              })}
            </View>
            <CampusGearButton
              title={starting ? "Preparing questions…" : "Start viva"}
              onPress={begin}
              disabled={starting}
              style={{ marginTop: 12 }}
            />
          </CampusGearCard>
        )}

        {/* ── Questions ── */}
        {session && !grade && (
          <>
            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600">{session.topic_name}</CampusGearText>
              <CampusGearText size={14} color="muted">
                {session.difficulty ?? difficulty} · {session.questions.length} question{session.questions.length === 1 ? "" : "s"} · answer each in your own words
              </CampusGearText>
            </CampusGearCard>
            {session.questions.map((q, i) => (
              <CampusGearCard key={i} style={{ marginBottom: 12 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                  <CampusGearText size={14} weight="600" style={{ color: theme.accent }}>
                    Q{i + 1}
                  </CampusGearText>
                  <CampusGearText size={14} color="muted">
                    {q.source === "pyq" ? "PYQ bank" : q.source === "llm" ? "AI generated" : "Generated"} · {q.marks} marks
                  </CampusGearText>
                </View>
                <CampusGearText size={16} style={{ marginBottom: 8 }}>{q.question_text}</CampusGearText>
                <CampusGearButton
                  title="🔊 Read aloud"
                  variant="ghost"
                  onPress={() => readAloud(q.question_text)}
                  style={{ alignSelf: "flex-start", paddingVertical: 6, paddingHorizontal: 10 }}
                />
                <CampusGearInput
                  value={answers[i] ?? ""}
                  onChangeText={(t) => setAnswerAt(i, t)}
                  placeholder="Type your answer…"
                  multiline
                  style={{ minHeight: 96, marginTop: 8 }}
                />
              </CampusGearCard>
            ))}
            <CampusGearButton
              title={grading ? "Grading your answers…" : "Submit answers"}
              onPress={submitAnswers}
              disabled={grading}
            />
            <CampusGearButton title="Cancel session" variant="ghost" onPress={newSession} style={{ marginTop: 8 }} />
          </>
        )}

        {/* ── Results ── */}
        {grade && (
          <>
            <CampusGearCard style={{ padding: 24, alignItems: "center", marginBottom: 16 }}>
              <CampusGearText size={14} color="muted">Overall score</CampusGearText>
              <CampusGearText size={28} weight="700">
                {grade.overall.percentage.toFixed(1)}% · {grade.overall.letter_grade}
              </CampusGearText>
              <CampusGearText size={14} color="muted" style={{ textAlign: "center", marginTop: 6 }}>
                {grade.topic_name} · {grade.overall.overall_feedback}
                {grade.next_difficulty ? ` · Recommended next difficulty: ${grade.next_difficulty}` : ""}
              </CampusGearText>
            </CampusGearCard>

            {grade.answers.map((a, i) => (
              <CampusGearCard key={i} style={{ marginBottom: 12 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                  <CampusGearText size={14} weight="600" style={{ color: theme.accent }}>Q{i + 1}</CampusGearText>
                  <CampusGearText size={14} weight="600">
                    {a.result.percentage.toFixed(0)}% · {a.result.letter_grade}
                  </CampusGearText>
                </View>
                <CampusGearText size={14} style={{ marginBottom: 6 }}>{a.question_text}</CampusGearText>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 8 }}>
                  {a.answer_text.trim() ? `Your answer: ${a.answer_text}` : "You left this blank."}
                </CampusGearText>
                {a.result.criterion_scores.map((c, ci) => (
                  <View key={ci} style={{ marginBottom: 6 }}>
                    <CampusGearText size={14} weight="600">
                      {c.name}: {c.points_awarded.toFixed(1)}/{c.max_points}
                    </CampusGearText>
                    <CampusGearText size={14} color="muted">{c.feedback}</CampusGearText>
                  </View>
                ))}
                {a.key_terms.length > 0 && (
                  <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                    Key terms: {a.key_terms.join(", ")}
                    {a.matched_terms.length > 0 ? ` · Matched: ${a.matched_terms.join(", ")}` : ""}
                  </CampusGearText>
                )}
                {a.result.overall_feedback ? (
                  <CampusGearText size={14} color="muted" style={{ marginTop: 6 }}>{a.result.overall_feedback}</CampusGearText>
                ) : null}
                {a.follow_up_prompt ? (
                  <CampusGearText size={14} style={{ marginTop: 6, color: theme.accent }}>{a.follow_up_prompt}</CampusGearText>
                ) : null}
              </CampusGearCard>
            ))}

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share viva card"}
              variant="outline"
              onPress={shareViva}
              disabled={sharing}
              style={{ marginTop: 4 }}
            />
            <CampusGearButton
              title={grade.next_difficulty ? `New ${grade.next_difficulty} viva` : "New viva session"}
              variant="ghost"
              onPress={() => {
                if (grade.next_difficulty) setDifficulty(grade.next_difficulty);
                newSession();
              }}
              style={{ marginTop: 8 }}
            />
            {shareSlug && (
              <CampusGearCard style={{ marginTop: 12 }}>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Share link ready:</CampusGearText>
                <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
              </CampusGearCard>
            )}
          </>
        )}

        {/* ── History ── */}
        {history.length > 0 && (
          <CampusGearCard style={{ marginTop: 20 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Past sessions</CampusGearText>
            {history.map((s) => (
              <View
                key={s.id}
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  paddingVertical: 6,
                  borderTopWidth: 1,
                  borderTopColor: theme.border,
                }}
              >
                <View style={{ flex: 1, marginRight: 8 }}>
                  <CampusGearText size={14} weight="600">{s.topic_name}</CampusGearText>
                  <CampusGearText size={14} color="muted">{s.created_at.slice(0, 10)} · {s.mode}</CampusGearText>
                </View>
                <CampusGearText size={14} weight="600">
                  {s.score.toFixed(0)}% · {s.letter_grade}
                </CampusGearText>
              </View>
            ))}
          </CampusGearCard>
        )}

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}


