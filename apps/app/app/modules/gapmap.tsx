// apps/app/app/modules/gapmap.tsx — GapMap: internal marks → weak topics + fix plan.
import { useEffect, useState } from "react";
import { ScrollView, TouchableOpacity, View } from "react-native";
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
import { useRouter } from "expo-router";
import { useAuth } from "../../lib/auth";
import {
  listPyqCourses,
  getPyqCourse,
  submitGapMarks,
  getGapReport,
  gapFromPortal,
  createShare,
  shareUrl,
  ApiError,
  type PyqCourseSummary,
  type GapReport,
  type GapTopicMark,
} from "../../lib/api";

type MarkDraft = { topic_name: string; marks: string; max_marks: string };

function emptyDraft(): MarkDraft {
  return { topic_name: "", marks: "", max_marks: "20" };
}

function priorityColor(p: string, theme: ReturnType<typeof useTheme>): string {
  switch (p.toLowerCase()) {
    case "critical":
      return theme.error;
    case "high":
      return theme.warning;
    case "medium":
      return theme.accent2;
    default:
      return theme.muted;
  }
}

export default function GapMapScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [coursesLoading, setCoursesLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<MarkDraft[]>([emptyDraft()]);

  const [report, setReport] = useState<GapReport | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [loadingReport, setLoadingReport] = useState(false);
  const [autoAnalyzing, setAutoAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  // Initial load: courses + latest report (404 = no report yet, fine).
  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setCoursesLoading(true);
      try {
        const res = await listPyqCourses(token);
        if (!cancelled) setCourses(res.courses);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load courses.");
      } finally {
        if (!cancelled) setCoursesLoading(false);
      }
      try {
        const latest = await getGapReport(token);
        if (!cancelled) setReport(latest);
      } catch {
        // No saved report yet — stay on the input view.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const selectCourse = async (c: PyqCourseSummary) => {
    if (!token) return;
    setSelectedId(c.id);
    setError(null);
    setShareSlug(null);
    try {
      const detail = await getPyqCourse(token, c.id);
      const names = Array.from(new Set(detail.topics.map((t) => t.topic_name)));
      if (names.length > 0) {
        setDrafts(names.map((n) => ({ topic_name: n, marks: "", max_marks: "20" })));
      } else {
        setDrafts([emptyDraft()]);
      }
    } catch {
      setDrafts([emptyDraft()]);
    }
  };

  const updateDraft = (index: number, patch: Partial<MarkDraft>) => {
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  };

  const submit = async () => {
    if (!token) return;
    setError(null);
    if (!selectedId) {
      setError("Pick a course first.");
      return;
    }
    const rows = drafts.filter((d) => d.topic_name.trim().length > 0);
    if (rows.length === 0) {
      setError("Add at least one topic with marks.");
      return;
    }
    const topics: GapTopicMark[] = [];
    for (let i = 0; i < rows.length; i++) {
      const d = rows[i];
      const name = d.topic_name.trim();
      const marks = parseFloat(d.marks);
      const max = parseFloat(d.max_marks);
      if (isNaN(marks) || isNaN(max) || max <= 0) {
        setError(`"${name}": enter valid marks and max marks.`);
        return;
      }
      if (marks < 0 || marks > max) {
        setError(`"${name}": marks must be between 0 and max marks.`);
        return;
      }
      topics.push({ topic_name: name, marks, max_marks: max });
    }
    setSubmitting(true);
    try {
      const res = await submitGapMarks(token, selectedId, topics);
      setReport(res);
      setShareSlug(null);
    } catch (e: any) {
      setError(e?.message ?? "Failed to analyze gaps.");
    } finally {
      setSubmitting(false);
    }
  };

  const loadLatest = async () => {
    if (!token) return;
    setError(null);
    setLoadingReport(true);
    try {
      const latest = await getGapReport(token);
      setReport(latest);
      setShareSlug(null);
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 404) {
        setError("No saved report yet — submit internal marks first.");
      } else {
        setError(e?.message ?? "Failed to load report.");
      }
    } finally {
      setLoadingReport(false);
    }
  };

  const analyzeFromPortal = async () => {
    if (!token) return;
    setError(null);
    setAutoAnalyzing(true);
    try {
      const res = await gapFromPortal(token);
      setReport(res);
      setShareSlug(null);
    } catch (e: any) {
      setError(e?.message ?? "No CUIMS marks snapshot found yet — sync marks in Portal Feeder first.");
    } finally {
      setAutoAnalyzing(false);
    }
  };

  const shareReport = async () => {
    if (!token || !report || !user) return;
    setSharing(true);
    setError(null);
    try {
      const res = await createShare(token, {
        share_type: "gap_report",
        ref_id: report.report_id,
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
              title="GapMap"
              subtitle="Sign in to track internal marks and find your weak topics."
              icon="🗺️"
            />
            <CampusGearButton title="Sign in" onPress={() => router.push("/account")} />
            <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" />
          </CampusGearCard>
        </View>
      </CampusGearScreen>
    );
  }

  // ── Report view ────────────────────────────────────────────────────────────
  if (report) {
    return (
      <CampusGearScreen>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          <CampusGearButton title="← Edit marks" variant="ghost" onPress={() => setReport(null)} />
          <CampusGearText size={20} weight="700" style={{ marginTop: 8 }}>
            {report.course_name}
          </CampusGearText>
          <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
            Overall coverage: {Math.round(report.overall_coverage_pct)}%
          </CampusGearText>

          {error && (
            <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
          )}

          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              Weak topics
            </CampusGearText>
            {report.weak_topics.length === 0 ? (
              <CampusGearText size={14} color="muted">No weak topics — nice work!</CampusGearText>
            ) : (
              report.weak_topics.map((t) => (
                <View key={t.topic_id} style={{ marginBottom: 10 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <CampusGearText size={14} weight="600" style={{ flex: 1 }}>{t.topic_name}</CampusGearText>
                    <CampusGearText size={14} weight="600" style={{ color: priorityColor(t.priority, theme) }}>
                      {t.priority}
                    </CampusGearText>
                  </View>
                  <CampusGearText size={14} color="muted">
                    {Math.round(t.marks_pct)}% scored · weightage {Math.round(t.weightage_score)} ·{" "}
                    {t.pyq_count} PYQ{t.pyq_count === 1 ? "" : "s"}
                  </CampusGearText>
                </View>
              ))
            )}
          </CampusGearCard>

          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              Strong topics
            </CampusGearText>
            {report.strong_topics.length === 0 ? (
              <CampusGearText size={14} color="muted">No strong topics yet.</CampusGearText>
            ) : (
              report.strong_topics.map((t) => (
                <View key={t.topic_id} style={{ marginBottom: 8 }}>
                  <CampusGearText size={14} weight="600">{t.topic_name}</CampusGearText>
                  <CampusGearText size={14} color="muted">
                    {Math.round(t.marks_pct)}% scored · weightage {Math.round(t.weightage_score)}
                  </CampusGearText>
                </View>
              ))
            )}
          </CampusGearCard>

          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              Fix plan
            </CampusGearText>
            {report.fix_plan.length === 0 ? (
              <CampusGearText size={14} color="muted">Nothing to fix — keep it up!</CampusGearText>
            ) : (
              report.fix_plan.map((s) => (
                <View key={`${s.topic_id}-${s.order}`} style={{ marginBottom: 10 }}>
                  <CampusGearText size={14} weight="600">
                    {s.order}. {s.action}
                  </CampusGearText>
                  <CampusGearText size={14} color="muted">
                    {s.topic_name} · ~{s.estimated_hours}h
                  </CampusGearText>
                </View>
              ))
            )}
          </CampusGearCard>

          <CampusGearButton
            title={sharing ? "Creating link…" : "Share gap report"}
            onPress={shareReport}
            disabled={sharing}
          />
          {shareSlug && (
            <CampusGearCard style={{ marginTop: 12 }}>
              <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                Share link ready:
              </CampusGearText>
              <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
            </CampusGearCard>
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

  // ── Input view ─────────────────────────────────────────────────────────────
  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
          GapMap
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Enter your internal marks per topic; GapMap finds weak spots and builds a fix plan.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        <CampusGearButton
          title={autoAnalyzing ? "Analyzing CUIMS marks…" : "Auto-analyze from CUIMS"}
          onPress={analyzeFromPortal}
          disabled={autoAnalyzing}
          style={{ marginBottom: 8 }}
        />

        <CampusGearButton
          title={loadingReport ? "Loading…" : "Load latest report"}
          variant="outline"
          onPress={loadLatest}
          disabled={loadingReport}
          style={{ marginBottom: 16 }}
        />

        <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
          1. Pick a course
        </CampusGearText>
        {coursesLoading ? (
          <CampusGearLoadingState message="Loading courses…" />
        ) : courses.length === 0 ? (
          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={14} color="muted">
              No courses yet — add a PYQ paper in PYQ Oracle first, then come back to enter marks.
            </CampusGearText>
          </CampusGearCard>
        ) : (
          courses.map((c) => {
            const selected = selectedId === c.id;
            return (
              <TouchableOpacity
                key={c.id}
                onPress={() => selectCourse(c)}
                activeOpacity={0.8}
                style={{
                  borderWidth: selected ? 2 : 1,
                  borderColor: selected ? theme.accent : theme.border,
                  backgroundColor: theme.card,
                  borderRadius: 12,
                  padding: 12,
                  marginBottom: 8,
                }}
              >
                <CampusGearText size={16} weight="600">{c.name}</CampusGearText>
                <CampusGearText size={14} color="muted">
                  {c.code ? `${c.code} · ` : ""}
                  {c.papers} paper{c.papers === 1 ? "" : "s"} · {c.questions} question
                  {c.questions === 1 ? "" : "s"}
                </CampusGearText>
              </TouchableOpacity>
            );
          })
        )}

        <CampusGearText size={16} weight="600" style={{ marginTop: 8, marginBottom: 8 }}>
          2. Internal marks
        </CampusGearText>
        {drafts.map((d, i) => (
          <View
            key={i}
            style={{
              borderWidth: 1,
              borderColor: theme.border,
              borderRadius: 10,
              padding: 10,
              marginBottom: 10,
            }}
          >
            <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Topic</CampusGearText>
            <CampusGearInput
              value={d.topic_name}
              onChangeText={(topic_name) => updateDraft(i, { topic_name })}
              placeholder="e.g. Scheduling"
              style={{ marginBottom: 8 }}
            />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 1 }}>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Marks scored</CampusGearText>
                <CampusGearInput
                  value={d.marks}
                  onChangeText={(marks) => updateDraft(i, { marks })}
                  placeholder="12"
                  keyboardType="numeric"
                />
              </View>
              <View style={{ flex: 1 }}>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Out of</CampusGearText>
                <CampusGearInput
                  value={d.max_marks}
                  onChangeText={(max_marks) => updateDraft(i, { max_marks })}
                  placeholder="20"
                  keyboardType="numeric"
                />
              </View>
            </View>
            {drafts.length > 1 && (
              <CampusGearButton
                title="Remove"
                variant="ghost"
                onPress={() => setDrafts((prev) => prev.filter((_, j) => j !== i))}
                style={{ marginTop: 6 }}
              />
            )}
          </View>
        ))}

        <CampusGearButton
          title="+ Add topic"
          variant="outline"
          onPress={() => setDrafts((prev) => [...prev, emptyDraft()])}
          style={{ marginBottom: 10 }}
        />
        <CampusGearButton
          title={submitting ? "Analyzing…" : "Analyze my gaps"}
          onPress={submit}
          disabled={submitting}
        />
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


