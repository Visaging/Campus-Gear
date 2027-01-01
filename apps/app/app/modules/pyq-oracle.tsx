// apps/app/app/modules/pyq-oracle.tsx — PYQ Oracle: past exam papers + topic likelihood.
import { useCallback, useEffect, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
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
  uploadPyq,
  uploadPyqFile,
  uploadSyllabus,
  uploadPyqSyllabusFile,
  getPyqTopics,
  createShare,
  shareUrl,
  type PyqCourseSummary,
  type PyqCourseDetail,
} from "../../lib/api";

const MAX_CLIENT_UPLOAD_BYTES = 7 * 1024 * 1024;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function stripBase64Prefix(value: string): string {
  const trimmed = value.trim();
  const comma = trimmed.indexOf(",");
  return trimmed.startsWith("data:") && comma >= 0 ? trimmed.slice(comma + 1) : trimmed;
}

/**
 * Downscale an image file to a max dimension (default 1600px) before OCR.
 * OCR accuracy is barely affected at this size, but processing time drops
 * significantly (especially on Render's free tier). Returns a base64 string
 * without the data: prefix.
 */
function downscaleImage(file: File, maxDimension = 1600): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      const scale = Math.min(1, maxDimension / Math.max(width, height));
      if (scale < 1) {
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas context unavailable"));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL(file.type || "image/jpeg", 0.85);
      const comma = dataUrl.indexOf(",");
      resolve(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to load image for downscaling"));
    };
    img.src = url;
  });
}

function guessContentType(fileName: string): string | undefined {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".txt") || lower.endsWith(".csv")) return "text/plain";
  return undefined;
}

type DraftQuestion = { text: string; marks: string; topic: string };

function emptyDraft(): DraftQuestion {
  return { text: "", marks: "10", topic: "" };
}

export default function PyqOracleScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [courses, setCourses] = useState<PyqCourseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Upload form.
  const [showForm, setShowForm] = useState(false);
  const [courseName, setCourseName] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [examType, setExamType] = useState("final");
  const [drafts, setDrafts] = useState<DraftQuestion[]>([emptyDraft()]);
  const [saving, setSaving] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [paperFileName, setPaperFileName] = useState("");
  const [paperContentType, setPaperContentType] = useState("");
  const [paperBase64, setPaperBase64] = useState("");

  // Course detail.
  const [detail, setDetail] = useState<PyqCourseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Share link.
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  // Syllabus upload form.
  const [showSyllabusForm, setShowSyllabusForm] = useState(false);
  const [syllabusCourseName, setSyllabusCourseName] = useState("");
  const [syllabusCourseCode, setSyllabusCourseCode] = useState("");
  const [syllabusText, setSyllabusText] = useState("");
  const [syllabusSaving, setSyllabusSaving] = useState(false);
  const [syllabusFileName, setSyllabusFileName] = useState("");
  const [syllabusContentType, setSyllabusContentType] = useState("");
  const [syllabusBase64, setSyllabusBase64] = useState("");

  const loadCourses = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await listPyqCourses(token);
      setCourses(res.courses);
    } catch (e: any) {
      setError(e?.message ?? "Failed to load courses.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (ready && token) loadCourses();
  }, [ready, token, loadCourses]);

  const openCourse = async (courseId: string) => {
    if (!token) return;
    setDetailLoading(true);
    setError(null);
    setShareSlug(null);
    try {
      const res = await getPyqCourse(token, courseId);
      setDetail(res);
    } catch (e: any) {
      setError(e?.message ?? "Failed to load course.");
    } finally {
      setDetailLoading(false);
    }
  };

  const resetPaperForm = () => {
    setCourseName("");
    setCourseCode("");
    setYear(String(new Date().getFullYear()));
    setExamType("final");
    setDrafts([emptyDraft()]);
    setPaperFileName("");
    setPaperContentType("");
    setPaperBase64("");
  };

  const validateYear = (): number | null => {
    const text = year.trim();
    if (!text) return 0;
    const value = Number(text);
    if (/^\d+$/.test(text) && (value === 0 || (value >= 1950 && value <= 2100))) return value;
    setError("Enter a year from 1950 to 2100, enter 0 or leave it blank.");
    return null;
  };

  const submitUpload = async () => {
    if (!token) return;
    setError(null);
    setNotice(null);
    const name = courseName.trim();
    if (!name) {
      setError("Enter the course name.");
      return;
    }
    const yearNumber = validateYear();
    if (yearNumber === null) return;
    const filled = drafts.filter((d) => d.text.trim().length > 0);
    if (filled.length === 0) {
      setError("Add at least one question.");
      return;
    }
    const questions: { question_text: string; marks: number; topic_name: string }[] = [];
    for (const draft of filled) {
      const marks = parseInt(draft.marks.trim(), 10);
      if (!Number.isFinite(marks) || marks <= 0) {
        setError("Each question needs positive marks.");
        return;
      }
      const topicName = draft.topic.trim();
      if (!topicName) {
        setError("Give every question a topic name.");
        return;
      }
      questions.push({ question_text: draft.text.trim(), marks, topic_name: topicName });
    }
    setSaving(true);
    try {
      const res = await uploadPyq(token, {
        course_name: name,
        course_code: courseCode.trim() || undefined,
        title: `${name} ${examType.trim() || "final"} ${yearNumber}`,
        year: yearNumber,
        exam_type: examType.trim() || "final",
        questions,
      });
      setShowForm(false);
      resetPaperForm();
      setNotice(
        `Paper saved — ${res.questions_added} question${res.questions_added === 1 ? "" : "s"} added` +
          (res.topics_created > 0 ? `, ${res.topics_created} new topic${res.topics_created === 1 ? "" : "s"} created.` : "."),
      );
      await loadCourses();
      setDetail(null);
      await openCourse(res.course_id);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't save that paper. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const importPaperFile = async (fileName: string, contentType: string | undefined, dataBase64: string) => {
    if (!token) return;
    setError(null);
    setNotice(null);
    const name = courseName.trim();
    if (!name) {
      setError("Enter the course name before uploading a paper file.");
      return;
    }
    const yearNumber = validateYear();
    if (yearNumber === null) return;
    const base64 = stripBase64Prefix(dataBase64);
    if (!base64) {
      setError("Couldn't extract questions from that file.");
      return;
    }
    setUploadingFile(true);
    try {
      const res = await uploadPyqFile(token, {
        course_name: name,
        course_code: courseCode.trim() || undefined,
        title: fileName,
        year: yearNumber,
        exam_type: examType.trim() || "final",
        file_name: fileName,
        content_type: contentType || undefined,
        data_base64: base64,
      });
      setShowForm(false);
      resetPaperForm();
      setNotice(
        `Extracted ${res.questions_added} question${res.questions_added === 1 ? "" : "s"} from ${fileName}` +
          (res.topics_created > 0 ? `, ${res.topics_created} new topic${res.topics_created === 1 ? "" : "s"} created.` : "."),
      );
      await loadCourses();
      setDetail(null);
      await openCourse(res.course_id);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't extract questions from that file.");
    } finally {
      setUploadingFile(false);
    }
  };

  const pickPaperFile = () => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const name = courseName.trim();
    if (!name) {
      setError("Enter the course name before uploading a paper file.");
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*,text/plain";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
        setError("File exceeds the 7 MB limit.");
        return;
      }
      const isImage = /^image\/(png|jpeg|jpg|webp)$/i.test(file.type || guessContentType(file.name) || "");
      const promise = isImage ? downscaleImage(file, 1600).catch((err) => {
        console.warn("Downscaling failed, falling back to original:", err.message);
        return fileToBase64(file);
      }) : fileToBase64(file);
      promise
        .then((data_base64) => importPaperFile(file.name, file.type || guessContentType(file.name), data_base64))
        .catch(() => setError("Couldn't extract questions from that file."));
    };
    input.click();
  };

  const importPastedPaperFile = () => {
    const fileName = paperFileName.trim();
    if (!fileName) {
      setError("Enter the file name before importing a paper file.");
      return;
    }
    const base64 = stripBase64Prefix(paperBase64);
    if (!base64) {
      setError("Paste the file contents as base64 first.");
      return;
    }
    if (Math.floor((base64.length * 3) / 4) > MAX_CLIENT_UPLOAD_BYTES) {
      setError("File exceeds the 7 MB limit.");
      return;
    }
    importPaperFile(fileName, paperContentType.trim() || guessContentType(fileName), base64);
  };

  const submitSyllabus = async () => {
    if (!token) return;
    setError(null);
    setNotice(null);
    const name = syllabusCourseName.trim();
    if (!name) {
      setError("Enter the course name.");
      return;
    }
    const topics = syllabusText
      .split(/[\n,;•|]+/)
      .map((t) => t.replace(/^[-*\s]+/, "").trim())
      .filter((t) => t.length >= 2)
      .map((topicName, i) => ({ name: topicName, unit_order: i + 1 }));
    if (topics.length === 0) {
      setError("Add at least one syllabus topic or upload a syllabus file.");
      return;
    }
    setSyllabusSaving(true);
    try {
      const res = await uploadSyllabus(token, {
        course_name: name,
        course_code: syllabusCourseCode.trim() || undefined,
        topics,
      });
      setShowSyllabusForm(false);
      setSyllabusText("");
      setSyllabusFileName("");
      setSyllabusContentType("");
      setSyllabusBase64("");
      setNotice(`Syllabus saved — ${res.topics_created} topic${res.topics_created === 1 ? "" : "s"} mapped.`);
      await loadCourses();
      await openCourse(res.course_id);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't save that syllabus.");
    } finally {
      setSyllabusSaving(false);
    }
  };

  const importSyllabusFile = async (fileName: string, contentType: string | undefined, dataBase64: string) => {
    if (!token) return;
    setError(null);
    setNotice(null);
    const name = syllabusCourseName.trim();
    if (!name) {
      setError("Enter the course name before uploading a syllabus file.");
      return;
    }
    const base64 = stripBase64Prefix(dataBase64);
    if (!base64) {
      setError("Couldn't parse that syllabus file.");
      return;
    }
    setSyllabusSaving(true);
    try {
      const res = await uploadPyqSyllabusFile(token, {
        course_name: name,
        course_code: syllabusCourseCode.trim() || undefined,
        file_name: fileName,
        content_type: contentType || undefined,
        data_base64: base64,
      });
      setShowSyllabusForm(false);
      setSyllabusText("");
      setSyllabusFileName("");
      setSyllabusContentType("");
      setSyllabusBase64("");
      setNotice(
        `Syllabus parsed from ${fileName} — ${res.topics_created} topic${res.topics_created === 1 ? "" : "s"} added.`,
      );
      await loadCourses();
      await openCourse(res.course_id);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't parse that syllabus file.");
    } finally {
      setSyllabusSaving(false);
    }
  };

  const pickSyllabusFile = () => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const name = syllabusCourseName.trim();
    if (!name) {
      setError("Enter the course name before uploading a syllabus file.");
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*,text/plain";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
        setError("File exceeds the 7 MB limit.");
        return;
      }
      const isImage = /^image\/(png|jpeg|jpg|webp)$/i.test(file.type || guessContentType(file.name) || "");
      const promise = isImage ? downscaleImage(file, 1600).catch((err) => {
        console.warn("Downscaling failed, falling back to original:", err.message);
        return fileToBase64(file);
      }) : fileToBase64(file);
      promise
        .then((data_base64) => importSyllabusFile(file.name, file.type || guessContentType(file.name), data_base64))
        .catch(() => setError("Couldn't parse that syllabus file."));
    };
    input.click();
  };

  const importPastedSyllabusFile = () => {
    const fileName = syllabusFileName.trim();
    if (!fileName) {
      setError("Enter the file name before uploading a syllabus file.");
      return;
    }
    const base64 = stripBase64Prefix(syllabusBase64);
    if (!base64) {
      setError("Paste the file contents as base64 first.");
      return;
    }
    if (Math.floor((base64.length * 3) / 4) > MAX_CLIENT_UPLOAD_BYTES) {
      setError("File exceeds the 7 MB limit.");
      return;
    }
    importSyllabusFile(fileName, syllabusContentType.trim() || guessContentType(fileName), base64);
  };

  const openTopics = async (courseId: string) => {
    if (!token) return;
    setDetailLoading(true);
    setError(null);
    setShareSlug(null);
    try {
      const res = await getPyqTopics(token, courseId);
      setDetail({
        course: { id: res.course_id, name: res.course_name, code: "" },
        papers: [],
        questions: [],
        topics: res.topics.map((t) => ({
          topic_id: t.topic_id ?? null,
          topic_name: t.topic_name,
          question_count: t.pyq_count,
          total_marks: 0,
          year_weights: t.year_weights as [number, number][],
          likelihood: t.likelihood,
          syllabus_covered: t.syllabus_covered,
        })),
      } as PyqCourseDetail);
    } catch (e: any) {
      setError(e?.message ?? "Failed to load topics.");
    } finally {
      setDetailLoading(false);
    }
  };

  const paperId = detail?.papers[0]?.id?.trim();
  const shareDetail = async () => {
    if (!token || !paperId || !user) return;
    setSharing(true);
    setError(null);
    try {
      const res = await createShare(token, {
        share_type: "mock_paper",
        ref_id: paperId,
        owner_id: user.id,
      });
      setShareSlug(res.slug);
    } catch (e: any) {
      setError(e?.message ?? "Failed to create share link.");
    } finally {
      setSharing(false);
    }
  };

  const updateDraft = (index: number, patch: Partial<DraftQuestion>) => {
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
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
              title="PYQ Oracle"
              subtitle="Sign in to save past papers and see topic likelihood."
              icon="📄"
            />
            <CampusGearButton title="Sign in" onPress={() => router.push("/account")} />
            <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" />
          </CampusGearCard>
        </View>
      </CampusGearScreen>
    );
  }

  // ── Course detail view ─────────────────────────────────────────────────────
  if (detail) {
    return (
      <CampusGearScreen>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          <CampusGearButton
            title="← Back to courses"
            variant="ghost"
            onPress={() => {
              setDetail(null);
              setNotice(null);
            }}
          />
          <CampusGearText size={20} weight="700" style={{ marginTop: 8 }}>
            {detail.course.name}
          </CampusGearText>
          <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
            {detail.course.code ? `${detail.course.code} · ` : ""}
            {detail.papers.length} paper{detail.papers.length === 1 ? "" : "s"} ·{" "}
            {detail.questions.length} question{detail.questions.length === 1 ? "" : "s"}
          </CampusGearText>

          {notice && (
            <CampusGearText size={14} style={{ color: theme.success, marginBottom: 12 }}>{notice}</CampusGearText>
          )}
          {error && (
            <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
          )}

          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              Topic likelihood
            </CampusGearText>
            {detail.topics.length === 0 ? (
              <CampusGearText size={14} color="muted">No topics tagged yet.</CampusGearText>
            ) : (
              detail.topics
                .filter((t) => t.question_count > 0)
                .map((t, i) => (
                  <View
                    key={`${t.topic_id ?? t.topic_name}-${i}`}
                    style={{ marginBottom: 10 }}
                  >
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <CampusGearText size={14} weight="600" style={{ flex: 1 }}>
                        {t.topic_name}
                        {t.syllabus_covered ? " · on syllabus" : ""}
                      </CampusGearText>
                      <CampusGearText size={14} weight="600" style={{ color: theme.accent2 }}>
                        {Math.round(t.likelihood * 100)}%
                      </CampusGearText>
                    </View>
                    <CampusGearText size={14} color="muted">
                      {t.question_count} Qs · {t.total_marks} marks ·{" "}
                      {t.year_weights.map(([y, c]) => `${y}×${c}`).join(", ")}
                    </CampusGearText>
                  </View>
                ))
            )}
          </CampusGearCard>

          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              Papers
            </CampusGearText>
            {detail.papers.map((p) => (
              <CampusGearText key={p.id} size={14} style={{ marginBottom: 6 }}>
                {p.title} ({p.year}) · {p.question_count} Qs · {p.total_marks} marks
                {p.exam_type ? ` · ${p.exam_type}` : ""}
              </CampusGearText>
            ))}
          </CampusGearCard>

          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
              Questions
            </CampusGearText>
            {detail.questions.slice(0, 20).map((q) => (
              <View key={q.id} style={{ marginBottom: 10 }}>
                <CampusGearText size={14}>{q.question_text}</CampusGearText>
                <CampusGearText size={14} color="muted">
                  {q.year_seen} · {q.marks} marks{q.topic_name ? ` · ${q.topic_name}` : ""}
                </CampusGearText>
              </View>
            ))}
            {detail.questions.length > 20 && (
              <CampusGearText size={14} color="muted">
                …and {detail.questions.length - 20} more
              </CampusGearText>
            )}
          </CampusGearCard>

          {paperId ? (
            <CampusGearButton
              title={sharing ? "Creating link…" : "Share mock paper"}
              onPress={shareDetail}
              disabled={sharing}
            />
          ) : null}
          {paperId && shareSlug ? (
            <CampusGearCard style={{ marginTop: 12 }}>
              <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                Share link ready:
              </CampusGearText>
              <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
            </CampusGearCard>
          ) : null}
        </ScrollView>
      </CampusGearScreen>
    );
  }

  // ── Course list + upload form ──────────────────────────────────────────────
  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
          PYQ Oracle
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Add past exam papers; topic likelihood is computed from repeats and recency.
        </CampusGearText>
        {notice && (
          <CampusGearText size={14} style={{ color: theme.success, marginBottom: 12 }}>{notice}</CampusGearText>
        )}
        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {detailLoading ? (
          <CampusGearLoadingState message="Loading course…" />
        ) : (
          <>
            {!showForm && (
              <>
                <CampusGearButton
                  title="+ Add PYQ paper"
                  onPress={() => {
                    setShowForm(true);
                    setError(null);
                  }}
                  style={{ marginBottom: 8 }}
                />
                <CampusGearButton
                  title="+ Upload syllabus topics"
                  variant="outline"
                  onPress={() => {
                    setShowSyllabusForm(true);
                    setError(null);
                  }}
                  style={{ marginBottom: 16 }}
                />
              </>
            )}

            {showForm && (
              <CampusGearCard style={{ marginBottom: 16 }}>
                <CampusGearText size={16} weight="600" style={{ marginBottom: 4 }}>
                  New PYQ paper
                </CampusGearText>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 10 }}>
                  Upload a PDF, image, or text paper to auto-extract questions — or paste them manually below.
                </CampusGearText>

                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Course name</CampusGearText>
                <CampusGearInput
                  value={courseName}
                  onChangeText={setCourseName}
                  placeholder="e.g. Operating Systems"
                  style={{ marginBottom: 10 }}
                />

                <View style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Course code</CampusGearText>
                    <CampusGearInput
                      value={courseCode}
                      onChangeText={setCourseCode}
                      placeholder="CSE301"
                      style={{ marginBottom: 10 }}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Year</CampusGearText>
                    <CampusGearInput
                      value={year}
                      onChangeText={setYear}
                      placeholder="2024"
                      keyboardType="numeric"
                      style={{ marginBottom: 10 }}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Exam type</CampusGearText>
                    <CampusGearInput
                      value={examType}
                      onChangeText={setExamType}
                      placeholder="final"
                      style={{ marginBottom: 10 }}
                    />
                  </View>
                </View>

                <CampusGearText size={14} weight="600" style={{ marginBottom: 4 }}>
                  Quick import from file
                </CampusGearText>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 8 }}>
                  PDF, PNG, JPEG, WebP, TXT, MD — max 7 MB. Fills in course name first.
                </CampusGearText>
                {Platform.OS === "web" ? (
                  <CampusGearButton
                    title={uploadingFile ? "Extracting questions from file…" : "Choose paper file"}
                    variant="outline"
                    onPress={pickPaperFile}
                    disabled={uploadingFile || saving}
                    style={{ marginBottom: 10 }}
                  />
                ) : (
                  <View style={{ marginBottom: 10 }}>
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>File name</CampusGearText>
                    <CampusGearInput
                      value={paperFileName}
                      onChangeText={setPaperFileName}
                      placeholder="paper.pdf"
                      style={{ marginBottom: 8 }}
                    />
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Content type (optional)</CampusGearText>
                    <CampusGearInput
                      value={paperContentType}
                      onChangeText={setPaperContentType}
                      placeholder="application/pdf"
                      style={{ marginBottom: 8 }}
                    />
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>File contents (base64 or data URL)</CampusGearText>
                    <CampusGearInput
                      value={paperBase64}
                      onChangeText={setPaperBase64}
                      placeholder="Paste base64 here"
                      multiline
                      style={{ marginBottom: 8 }}
                    />
                    <CampusGearButton
                      title={uploadingFile ? "Extracting questions from file…" : "Import pasted paper file"}
                      variant="outline"
                      onPress={importPastedPaperFile}
                      disabled={uploadingFile || saving}
                    />
                  </View>
                )}

                <CampusGearText size={14} color="muted" style={{ marginBottom: 6 }}>Questions</CampusGearText>
                {drafts.map((d, i) => (
                  <View
                    key={i}
                    style={{ borderWidth: 1, borderColor: theme.border, borderRadius: 10, padding: 10, marginBottom: 10 }}
                  >
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                      Question {i + 1}
                    </CampusGearText>
                    <CampusGearInput
                      value={d.text}
                      onChangeText={(text) => updateDraft(i, { text })}
                      placeholder="Question text"
                      multiline
                      style={{ marginBottom: 8 }}
                    />
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Marks</CampusGearText>
                        <CampusGearInput
                          value={d.marks}
                          onChangeText={(marks) => updateDraft(i, { marks })}
                          placeholder="10"
                          keyboardType="numeric"
                        />
                      </View>
                      <View style={{ flex: 2 }}>
                        <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Topic</CampusGearText>
                        <CampusGearInput
                          value={d.topic}
                          onChangeText={(topic) => updateDraft(i, { topic })}
                          placeholder="e.g. Scheduling"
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
                  title="+ Add another question"
                  variant="outline"
                  onPress={() => setDrafts((prev) => [...prev, emptyDraft()])}
                  style={{ marginBottom: 10 }}
                />
                <CampusGearButton
                  title={saving ? "Saving…" : "Upload paper"}
                  onPress={submitUpload}
                  disabled={saving || uploadingFile}
                />
                <CampusGearButton
                  title="Cancel"
                  variant="ghost"
                  onPress={() => setShowForm(false)}
                  style={{ marginTop: 6 }}
                />
              </CampusGearCard>
            )}

            {showSyllabusForm && (
              <CampusGearCard style={{ marginBottom: 16 }}>
                <CampusGearText size={16} weight="600" style={{ marginBottom: 4 }}>
                  Upload syllabus topics
                </CampusGearText>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 10 }}>
                  Upload a PDF, image, or text syllabus — or paste topics to tag PYQs against your syllabus.
                </CampusGearText>

                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Course name</CampusGearText>
                <CampusGearInput
                  value={syllabusCourseName}
                  onChangeText={setSyllabusCourseName}
                  placeholder="e.g. Operating Systems"
                  style={{ marginBottom: 10 }}
                />
                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Course code (optional)</CampusGearText>
                <CampusGearInput
                  value={syllabusCourseCode}
                  onChangeText={setSyllabusCourseCode}
                  placeholder="CSE301"
                  style={{ marginBottom: 10 }}
                />

                <CampusGearText size={14} weight="600" style={{ marginBottom: 4 }}>
                  Quick import from file
                </CampusGearText>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 8 }}>
                  PDF, PNG, JPEG, WebP, TXT, MD — max 7 MB. Fills in course name first.
                </CampusGearText>
                {Platform.OS === "web" ? (
                  <CampusGearButton
                    title={syllabusSaving ? "Parsing syllabus file…" : "Choose syllabus file"}
                    variant="outline"
                    onPress={pickSyllabusFile}
                    disabled={syllabusSaving}
                    style={{ marginBottom: 10 }}
                  />
                ) : (
                  <View style={{ marginBottom: 10 }}>
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>File name</CampusGearText>
                    <CampusGearInput
                      value={syllabusFileName}
                      onChangeText={setSyllabusFileName}
                      placeholder="syllabus.pdf"
                      style={{ marginBottom: 8 }}
                    />
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>Content type (optional)</CampusGearText>
                    <CampusGearInput
                      value={syllabusContentType}
                      onChangeText={setSyllabusContentType}
                      placeholder="application/pdf"
                      style={{ marginBottom: 8 }}
                    />
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>File contents (base64 or data URL)</CampusGearText>
                    <CampusGearInput
                      value={syllabusBase64}
                      onChangeText={setSyllabusBase64}
                      placeholder="Paste base64 here"
                      multiline
                      style={{ marginBottom: 8 }}
                    />
                    <CampusGearButton
                      title={syllabusSaving ? "Parsing syllabus file…" : "Import pasted syllabus file"}
                      variant="outline"
                      onPress={importPastedSyllabusFile}
                      disabled={syllabusSaving}
                    />
                  </View>
                )}

                <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                  Or paste topics (comma or newline separated)
                </CampusGearText>
                <CampusGearInput
                  value={syllabusText}
                  onChangeText={setSyllabusText}
                  placeholder={"CPU Scheduling, Deadlocks\nMemory Management, Paging"}
                  multiline
                  style={{ marginBottom: 10 }}
                />
                <CampusGearButton
                  title={syllabusSaving ? "Saving…" : "Save syllabus"}
                  onPress={submitSyllabus}
                  disabled={syllabusSaving}
                />
                <CampusGearButton
                  title="Cancel"
                  variant="ghost"
                  onPress={() => setShowSyllabusForm(false)}
                  style={{ marginTop: 6 }}
                />
              </CampusGearCard>
            )}

            {loading ? (
              <CampusGearLoadingState message="Loading courses…" />
            ) : courses.length === 0 && !showForm ? (
              <CampusGearCard style={{ padding: 24, alignItems: "center" }}>
                <CampusGearEmptyState
                  title="No papers yet"
                  subtitle="Add your first PYQ paper to unlock topic likelihood."
                  icon="📄"
                />
              </CampusGearCard>
            ) : (
              courses.map((c) => (
                <CampusGearCard key={c.id} style={{ marginBottom: 10 }}>
                  <CampusGearText size={16} weight="600">{c.name}</CampusGearText>
                  <CampusGearText size={14} color="muted" style={{ marginBottom: 8 }}>
                    {c.code ? `${c.code} · ` : ""}
                    {c.papers} paper{c.papers === 1 ? "" : "s"} · {c.questions} question
                    {c.questions === 1 ? "" : "s"}
                  </CampusGearText>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <CampusGearButton
                      title="Open"
                      variant="outline"
                      onPress={() => openCourse(c.id)}
                    />
                    <CampusGearButton
                      title="Topics"
                      variant="ghost"
                      onPress={() => openTopics(c.id)}
                    />
                  </View>
                </CampusGearCard>
              ))
            )}
          </>
        )}

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 8 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}


