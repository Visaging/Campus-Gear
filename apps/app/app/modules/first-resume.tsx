// apps/app/app/modules/first-resume.tsx — FirstResume: ATS-safe resume builder with scoring.
import { useEffect, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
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
  generateResume,
  listResumes,
  getResume,
  getProfile,
  getResumeAutofill,
  createShare,
  shareUrl,
  type ResumeDto,
  type ResumeSummary,
  type ResumeGenerateInput,
  type ResumeCustomTemplate,
  type ResumeAutofill,
  type StudentProfile,
} from "../../lib/api";

const DEFAULT_SECTION_ORDER = ["summary", "education", "skills", "projects", "experience", "links"];

function normalizeCustomTemplate(
  parsed: Partial<ResumeCustomTemplate>,
  fallbackName: string,
): ResumeCustomTemplate {
  return {
    name: (parsed.name || fallbackName).slice(0, 48),
    accent_color: /^#[0-9a-fA-F]{6}$/.test(parsed.accent_color || "")
      ? (parsed.accent_color as string)
      : "#1d4ed8",
    font_family: parsed.font_family === "serif" || parsed.font_family === "mono" ? parsed.font_family : "sans",
    section_order:
      Array.isArray(parsed.section_order) && parsed.section_order.length > 0
        ? parsed.section_order.map((s) => String(s).trim().toLowerCase())
        : [...DEFAULT_SECTION_ORDER],
    header_note: typeof parsed.header_note === "string" ? parsed.header_note.slice(0, 120) : "",
  };
}

function parseCustomTemplateText(raw: string, fileName: string): ResumeCustomTemplate {
  const baseName = fileName.replace(/\.[^.]+$/, "");
  let parsed: Partial<ResumeCustomTemplate>;
  if (fileName.toLowerCase().endsWith(".json")) {
    parsed = JSON.parse(raw) as Partial<ResumeCustomTemplate>;
  } else {
    const map: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx > 0) map[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    parsed = {
      name: map.name || baseName,
      accent_color: map.accent || map.accent_color,
      font_family: map.font || map.font_family,
      section_order: map.order ? map.order.split(",").map((s) => s.trim().toLowerCase()) : [],
      header_note: map.note || map.header_note || "",
    };
  }
  return normalizeCustomTemplate(parsed, baseName);
}

function splitLines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function ResumeList({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <View style={{ marginTop: 10 }}>
      <CampusGearText size={14} weight="600">{label}</CampusGearText>
      {items.map((item, i) => (
        <CampusGearText key={i} size={14} color="muted" style={{ marginTop: 2 }}>• {item}</CampusGearText>
      ))}
    </View>
  );
}

const RESUME_TEMPLATES = ["classic", "modern", "minimal", "tech"] as const;
type ResumeTemplate = (typeof RESUME_TEMPLATES)[number] | "custom";

export default function FirstResumeScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<ResumeTemplate>("classic");
  const [customTemplate, setCustomTemplate] = useState<ResumeCustomTemplate | null>(null);
  const [templatePaste, setTemplatePaste] = useState("");
  const [skills, setSkills] = useState("");
  const [education, setEducation] = useState("");
  const [projects, setProjects] = useState("");
  const [experience, setExperience] = useState("");

  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [autofill, setAutofill] = useState<ResumeAutofill | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [resume, setResume] = useState<ResumeDto | null>(null);
  const [history, setHistory] = useState<ResumeSummary[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoadingHistory(true);
      try {
        const res = await listResumes(token);
        if (!cancelled) setHistory(res.resumes);
      } catch {
        // history is non-critical on first load
      } finally {
        if (!cancelled) setLoadingHistory(false);
      }
      try {
        const [p, af] = await Promise.all([
          getProfile(token),
          getResumeAutofill(token).catch(() => null),
        ]);
        if (!cancelled) {
          setProfile(p.profile);
          setAutofill(af);
        }
      } catch {
        // Profile prefill is best-effort — the form still works without it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  useEffect(() => {
    if (autofill) {
      if (autofill.education_lines.length > 0) {
        setEducation((prev) => (prev.trim() ? prev : autofill.education_lines.join("\n")));
      }
      if (autofill.skills) setSkills((prev) => (prev.trim() ? prev : autofill.skills));
      return;
    }
    if (!profile) return;
    const eduLine = [
      profile.branch,
      profile.year ? `Year ${profile.year}` : "",
      profile.semester ? `Semester ${profile.semester}` : "",
      profile.cgpa ? `CGPA ${profile.cgpa}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    if (eduLine) setEducation((prev) => (prev.trim() ? prev : eduLine));
    if (profile.skills) setSkills((prev) => (prev.trim() ? prev : profile.skills));
  }, [autofill, profile]);

  const refreshHistory = async () => {
    if (!token) return;
    try {
      const res = await listResumes(token);
      setHistory(res.resumes);
    } catch {
      // history refresh is non-critical
    }
  };

  const handleAutofill = () => {
    if (autofill) {
      if (autofill.education_lines.length > 0) setEducation(autofill.education_lines.join("\n"));
      if (autofill.skills) setSkills(autofill.skills);
      setNotice("Filled education, CGPA, and qualifications from your profile & CUIMS snapshot.");
      return;
    }
    if (!profile) return;
    const eduLine = [
      profile.branch,
      profile.year ? `Year ${profile.year}` : "",
      profile.semester ? `Semester ${profile.semester}` : "",
      profile.cgpa ? `CGPA ${profile.cgpa}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    if (eduLine) setEducation(eduLine);
    if (profile.skills) setSkills(profile.skills);
  };

  const applyCustomTemplate = (next: ResumeCustomTemplate) => {
    setCustomTemplate(next);
    setTemplate("custom");
    setError(null);
    setNotice(`Custom template "${next.name}" loaded.`);
  };

  const handleTemplateUpload = () => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.txt,.md";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > 32 * 1024) {
        setError("Template file must be 32 KB or smaller.");
        return;
      }
      file
        .text()
        .then((raw) => applyCustomTemplate(parseCustomTemplateText(raw, file.name)))
        .catch(() => setError("Couldn't read template — upload a .json or key:value .txt/.md template."));
    };
    input.click();
  };

  const applyPastedTemplate = () => {
    const raw = templatePaste.trim();
    if (!raw) {
      setError("Paste a template JSON or key:value text first.");
      return;
    }
    if (raw.length > 32 * 1024) {
      setError("Template file must be 32 KB or smaller.");
      return;
    }
    try {
      if (raw.startsWith("{")) {
        const parsed = JSON.parse(raw) as Partial<ResumeCustomTemplate>;
        applyCustomTemplate(normalizeCustomTemplate(parsed, "Custom template"));
      } else {
        applyCustomTemplate(parseCustomTemplateText(raw, "pasted-template.txt"));
      }
    } catch {
      setError("Couldn't read template — upload a .json or key:value .txt/.md template.");
    }
  };

  const generate = async () => {
    if (!token) return;
    setError(null);
    setNotice(null);
    setGenerating(true);
    setShareSlug(null);
    try {
      const skillList = skills
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      const input: ResumeGenerateInput = {
        template,
        custom_template: template === "custom" && customTemplate ? customTemplate : undefined,
      };
      if (title.trim()) input.title = title.trim();
      if (skillList.length) input.skills = skillList.join(", ");
      if (education.trim()) input.education = education.trim();
      const projectList = splitLines(projects);
      if (projectList.length) input.projects = projectList;
      const expList = splitLines(experience);
      if (expList.length) input.experience = expList;
      const res = await generateResume(token, input);
      setResume(res.resume);
      setNotice(`Resume "${res.resume.title}" is ready — ATS score ${res.resume.content.ats_score}.`);
      setTitle("");
      setSkills("");
      setEducation("");
      setProjects("");
      setExperience("");
      await refreshHistory();
    } catch (e: any) {
      setError(e?.message ?? "Resume generation failed.");
    } finally {
      setGenerating(false);
    }
  };

  const openResume = async (id: string) => {
    if (!token) return;
    setError(null);
    setNotice(null);
    setOpeningId(id);
    setShareSlug(null);
    try {
      const res = await getResume(token, id);
      setResume(res.resume);
    } catch (e: any) {
      setError(e?.message ?? "Could not open resume.");
    } finally {
      setOpeningId(null);
    }
  };

  const shareResume = async () => {
    if (!token || !user || !resume) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "resume",
        ref_id: resume.id,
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
              title="FirstResume"
              subtitle="Sign in to build your ATS-safe resume."
              icon="📄"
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
          FirstResume
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Generate an ATS-friendly resume from your profile — add your own projects and experience for a higher score.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {/* ── Form ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Build a new version</CampusGearText>
          <CampusGearInput
            value={title}
            onChangeText={setTitle}
            placeholder="Resume title (optional) — e.g. SDE internship resume"
          />
          <CampusGearText size={14} color="muted" style={{ marginTop: 10, marginBottom: 6 }}>
            Template
          </CampusGearText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }}>
            {RESUME_TEMPLATES.map((tpl) => (
              <CampusGearButton
                key={tpl}
                title={tpl[0].toUpperCase() + tpl.slice(1)}
                variant={template === tpl ? "primary" : "outline"}
                onPress={() => setTemplate(tpl)}
                style={{ marginRight: 8 }}
              />
            ))}
            {customTemplate ? (
              <CampusGearButton
                title={customTemplate.name}
                variant={template === "custom" ? "primary" : "outline"}
                onPress={() => setTemplate("custom")}
                style={{ marginRight: 8 }}
              />
            ) : null}
          </ScrollView>
          {Platform.OS === "web" ? (
            <CampusGearButton
              title="Upload custom template (.json / .txt / .md)"
              variant="outline"
              onPress={handleTemplateUpload}
              style={{ marginBottom: 8 }}
            />
          ) : (
            <View style={{ marginBottom: 8 }}>
              <CampusGearInput
                value={templatePaste}
                onChangeText={setTemplatePaste}
                placeholder="Paste custom template (.json or key:value text)"
                multiline
                style={{ minHeight: 70 }}
              />
              <CampusGearButton
                title="Apply pasted template"
                variant="outline"
                onPress={applyPastedTemplate}
              />
            </View>
          )}

          <CampusGearInput
            value={skills}
            onChangeText={setSkills}
            placeholder="Skills, comma-separated — e.g. Python, React, SQL"
            style={{ marginTop: 8 }}
          />
          <CampusGearInput
            value={education}
            onChangeText={setEducation}
            placeholder="Education — one line per entry (school, degree, year, score)"
            multiline
            style={{ minHeight: 80, marginTop: 8 }}
          />
          <CampusGearInput
            value={projects}
            onChangeText={setProjects}
            placeholder="Projects — one per line"
            multiline
            style={{ minHeight: 100, marginTop: 8 }}
          />
          <CampusGearInput
            value={experience}
            onChangeText={setExperience}
            placeholder="Experience / internships — one per line (optional)"
            multiline
            style={{ minHeight: 80, marginTop: 8 }}
          />

          <CampusGearButton
            title="Autofill from profile & CUIMS"
            variant="outline"
            onPress={handleAutofill}
            disabled={!profile && !autofill}
            style={{ marginTop: 12 }}
          />
          <CampusGearButton
            title={generating ? "Generating…" : "Generate resume"}
            onPress={generate}
            disabled={generating}
            style={{ marginTop: 8 }}
          />
          {notice && (
            <CampusGearText size={14} style={{ color: theme.success, marginTop: 10 }}>{notice}</CampusGearText>
          )}
        </CampusGearCard>

        {/* ── Current resume ── */}
        {resume && (
          <>
            <CampusGearCard style={{ padding: 24, alignItems: "center", marginBottom: 16 }}>
              <CampusGearText size={14} color="muted">ATS score</CampusGearText>
              <CampusGearText size={28} weight="700">{resume.content.ats_score} / 100</CampusGearText>
              <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                {resume.title} · v{resume.version} · {resume.template ?? template} template
              </CampusGearText>
            </CampusGearCard>

            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 4 }}>{resume.content.name}</CampusGearText>
              <CampusGearText size={14} color="muted">{resume.content.email}</CampusGearText>
              <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                {resume.content.branch || "—"} · Year {resume.content.year > 0 ? resume.content.year : "—"} · CGPA{" "}
                {resume.content.cgpa > 0 ? resume.content.cgpa.toFixed(2) : "—"}
              </CampusGearText>
              {resume.content.summary ? (
                <CampusGearText size={14} style={{ marginTop: 10 }}>{resume.content.summary}</CampusGearText>
              ) : null}
              {resume.content.skills.length > 0 && (
                <View style={{ marginTop: 10 }}>
                  <CampusGearText size={14} weight="600">Skills</CampusGearText>
                  <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                    {resume.content.skills.join(", ")}
                  </CampusGearText>
                </View>
              )}
              <ResumeList label="Education" items={resume.content.education} />
              <ResumeList label="Projects" items={resume.content.projects} />
              <ResumeList label="Experience" items={resume.content.experience} />
              {resume.content.links.length > 0 && (
                <View style={{ marginTop: 10 }}>
                  <CampusGearText size={14} weight="600">Links</CampusGearText>
                  <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>
                    {resume.content.links.join(" · ")}
                  </CampusGearText>
                </View>
              )}
            </CampusGearCard>

            {resume.content.ats_tips.length > 0 && (
              <CampusGearCard style={{ marginBottom: 16 }}>
                <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>ATS tips</CampusGearText>
                {resume.content.ats_tips.map((tip, i) => (
                  <CampusGearText key={i} size={14} style={{ marginBottom: 4 }}>• {tip}</CampusGearText>
                ))}
              </CampusGearCard>
            )}

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share resume"}
              variant="outline"
              onPress={shareResume}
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

        {/* ── Saved resumes ── */}
        <CampusGearCard style={{ marginTop: 20 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Saved resumes</CampusGearText>
          {loadingHistory ? (
            <CampusGearLoadingState message="Loading resumes…" />
          ) : history.length === 0 ? (
            <CampusGearText size={14} color="muted">
              No resumes yet — generate your first one above.
            </CampusGearText>
          ) : (
            history.map((r, idx) => (
              <View
                key={r.id}
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  paddingVertical: 8,
                  borderTopWidth: idx === 0 ? 0 : 1,
                  borderTopColor: theme.border,
                }}
              >
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <CampusGearText size={14} weight="600">{r.title}</CampusGearText>
                  <CampusGearText size={14} color="muted">v{r.version} · ATS {r.ats_score}/100</CampusGearText>
                </View>
                <CampusGearButton
                  title={openingId === r.id ? "Opening…" : "Open"}
                  variant="outline"
                  onPress={() => openResume(r.id)}
                  disabled={openingId === r.id}
                />
              </View>
            ))
          )}
        </CampusGearCard>

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}



