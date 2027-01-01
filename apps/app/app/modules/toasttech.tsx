// apps/app/app/modules/toasttech.tsx — ToastTech: speaking coach with pace + filler analysis.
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
  recordToast,
  getToastMetrics,
  createShare,
  shareUrl,
  type ToastRecordResult,
  type ToastMetrics,
} from "../../lib/api";

const TOPIC_PROMPTS = [
  "Pitch your favorite side project in 60 seconds.",
  "Explain recursion to a first-year student without code.",
  "Why should a student join a campus club in year 1?",
  "Summarize the hardest bug you fixed this semester.",
  "Give a 45-second standup update on your current build.",
];

export default function ToastTechScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [title, setTitle] = useState("");
  const [durationText, setDurationText] = useState("");
  const [transcript, setTranscript] = useState("");

  const [result, setResult] = useState<ToastRecordResult | null>(null);
  const [metrics, setMetrics] = useState<ToastMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(true);

  const [analyzing, setAnalyzing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setMetricsLoading(true);
      try {
        const m = await getToastMetrics(token);
        if (!cancelled) setMetrics(m);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load speech metrics.");
      } finally {
        if (!cancelled) setMetricsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const analyze = async () => {
    if (!token) return;
    const duration = parseFloat(durationText.replace(",", "."));
    if (!isFinite(duration) || duration <= 0) {
      setError("Enter how long you spoke, in seconds (e.g. 45).");
      return;
    }
    if (!transcript.trim()) {
      setError("Paste or type what you said first.");
      return;
    }
    setError(null);
    setAnalyzing(true);
    setShareSlug(null);
    try {
      const res = await recordToast(token, {
        title: title.trim() || undefined,
        duration_seconds: duration,
        transcript,
      });
      setResult(res);
      try {
        const m = await getToastMetrics(token);
        setMetrics(m);
      } catch {
        // metrics refresh is non-critical
      }
    } catch (e: any) {
      setError(e?.message ?? "Analysis failed.");
    } finally {
      setAnalyzing(false);
    }
  };

  const shareToast = async () => {
    if (!token || !user || !result) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "toast_card",
        ref_id: result.session_id,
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
              title="ToastTech"
              subtitle="Sign in to analyse your pace and filler words."
              icon="🗣️"
            />
            <CampusGearButton title="Sign in" onPress={() => router.push("/account")} />
            <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" />
          </CampusGearCard>
        </View>
      </CampusGearScreen>
    );
  }

  const breakdown = result
    ? Object.entries(result.filler_breakdown ?? {}).sort((a, b) => b[1] - a[1])
    : [];

  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
          ToastTech
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Paste what you said and how long it took — get your pace, filler-word count and a toast score.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {/* ── Input form ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <CampusGearText size={16} weight="600">
              New speech
            </CampusGearText>
            <CampusGearButton
              title="Random topic"
              variant="outline"
              onPress={() => {
                const prompt = TOPIC_PROMPTS[Math.floor(Math.random() * TOPIC_PROMPTS.length)];
                setTitle(prompt);
              }}
            />
          </View>
          <CampusGearInput
            value={title}
            onChangeText={setTitle}
            placeholder="Title (optional) — e.g. Tech club intro"
          />
          <CampusGearInput
            value={durationText}
            onChangeText={setDurationText}
            placeholder="Duration in seconds — e.g. 45"
            keyboardType="numeric"
            style={{ marginTop: 8 }}
          />
          <CampusGearInput
            value={transcript}
            onChangeText={setTranscript}
            placeholder="Type or paste your speech transcript here…"
            multiline
            style={{ minHeight: 120, marginTop: 8 }}
          />
          <CampusGearButton
            title={analyzing ? "Analysing…" : "Analyse my speech"}
            onPress={analyze}
            disabled={analyzing}
            style={{ marginTop: 12 }}
          />
        </CampusGearCard>

        {/* ── Result ── */}
        {result && (
          <>
            <CampusGearCard style={{ padding: 24, alignItems: "center", marginBottom: 16 }}>
              <CampusGearText size={14} color="muted">Toast score</CampusGearText>
              <CampusGearText size={28} weight="700">{result.toast_score.toFixed(1)} / 100</CampusGearText>
              <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>{result.title}</CampusGearText>
            </CampusGearCard>

            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Speech breakdown</CampusGearText>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                <CampusGearText size={14} color="muted">Pace (target 120–160 wpm)</CampusGearText>
                <CampusGearText size={14} weight="600">{result.wpm.toFixed(0)} wpm</CampusGearText>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                <CampusGearText size={14} color="muted">Words</CampusGearText>
                <CampusGearText size={14} weight="600">{result.word_count}</CampusGearText>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                <CampusGearText size={14} color="muted">Duration</CampusGearText>
                <CampusGearText size={14} weight="600">{result.duration_seconds.toFixed(1)} s</CampusGearText>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                <CampusGearText size={14} color="muted">Filler words</CampusGearText>
                <CampusGearText size={14} weight="600">
                  {result.filler_word_count} ({result.filler_rate_pct.toFixed(1)}%)
                </CampusGearText>
              </View>
              {typeof result.pause_estimate_sec === "number" && (
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                  <CampusGearText size={14} color="muted">Est. pauses</CampusGearText>
                  <CampusGearText size={14} weight="600">
                    {result.pause_estimate_sec.toFixed(1)} s
                  </CampusGearText>
                </View>
              )}
              {breakdown.length > 0 ? (
                <CampusGearText size={14} color="muted" style={{ marginTop: 4 }}>
                  Fillers: {breakdown.map(([word, count]) => `"${word}" ×${count}`).join(" · ")}
                </CampusGearText>
              ) : (
                <CampusGearText size={14} weight="600" style={{ color: theme.success, marginTop: 4 }}>
                  No filler words detected — clean delivery!
                </CampusGearText>
              )}
            </CampusGearCard>

            {result.tips.length > 0 && (
              <CampusGearCard style={{ marginBottom: 16 }}>
                <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Coaching tips</CampusGearText>
                {result.tips.map((tip, i) => (
                  <CampusGearText key={i} size={14} style={{ marginBottom: 4 }}>• {tip}</CampusGearText>
                ))}
              </CampusGearCard>
            )}

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share toast card"}
              variant="outline"
              onPress={shareToast}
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

        {/* ── Metrics ── */}
        <CampusGearCard style={{ marginTop: 20 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Your progress</CampusGearText>
          {metricsLoading ? (
            <CampusGearLoadingState message="Loading metrics…" />
          ) : !metrics || metrics.sessions_count === 0 ? (
            <CampusGearText size={14} color="muted">
              No speeches analysed yet. Record your first one above!
            </CampusGearText>
          ) : (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 8 }}>
                <View style={{ width: "50%", marginBottom: 8 }}>
                  <CampusGearText size={14} color="muted">Speeches</CampusGearText>
                  <CampusGearText size={16} weight="600">{metrics.sessions_count}</CampusGearText>
                </View>
                <View style={{ width: "50%", marginBottom: 8 }}>
                  <CampusGearText size={14} color="muted">Average pace</CampusGearText>
                  <CampusGearText size={16} weight="600">{metrics.avg_wpm.toFixed(0)} wpm</CampusGearText>
                </View>
                <View style={{ width: "50%", marginBottom: 8 }}>
                  <CampusGearText size={14} color="muted">Average filler rate</CampusGearText>
                  <CampusGearText size={16} weight="600">{metrics.avg_filler_rate_pct.toFixed(1)}%</CampusGearText>
                </View>
                <View style={{ width: "50%", marginBottom: 8 }}>
                  <CampusGearText size={14} color="muted">Best toast score</CampusGearText>
                  <CampusGearText size={16} weight="600">{metrics.best_toast_score.toFixed(1)}</CampusGearText>
                </View>
              </View>
              {metrics.sessions.map((s) => (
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
                    <CampusGearText size={14} weight="600">{s.title}</CampusGearText>
                    <CampusGearText size={14} color="muted">
                      {s.created_at.slice(0, 10)} · {s.wpm.toFixed(0)} wpm · {s.filler_word_count} filler
                      {s.filler_word_count === 1 ? "" : "s"}
                    </CampusGearText>
                  </View>
                  <CampusGearText size={14} weight="600">{s.toast_score.toFixed(1)}</CampusGearText>
                </View>
              ))}
            </>
          )}
        </CampusGearCard>

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}


