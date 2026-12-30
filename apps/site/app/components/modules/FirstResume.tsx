"use client";

// FirstResume — generate an ATS-friendly resume from your profile in one click.

import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import {
  generateResume,
  getProfile,
  getResume,
  getResumeAutofill,
  listResumes,
  type ResumeAutofill,
  type ResumeContent,
  type ResumeCustomTemplate,
  type ResumeDto,
  type ResumeSummary,
  type StudentProfile,
} from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatDate, lines, messageFrom, type ModuleViewProps } from "./_ui";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resumeMeta(content: ResumeContent): string {
  return [content.branch, content.year ? `Year ${content.year}` : "", content.cgpa ? `CGPA ${content.cgpa}` : ""]
    .filter(Boolean)
    .join(" · ");
}

function resumeFileBase(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "resume";
}

/** Plain-text version — paste into any job portal or email body. */
function buildResumeText(content: ResumeContent): string {
  const out: string[] = [];
  const name = content.name.trim();
  if (name) out.push(name);
  if (content.email) out.push(content.email);
  const meta = resumeMeta(content);
  if (meta) out.push(meta);
  if (content.summary) out.push("", "SUMMARY", content.summary);
  if (content.education.length > 0) out.push("", "EDUCATION", ...content.education.map((item) => `- ${item}`));
  if (content.skills.length > 0) out.push("", "SKILLS", content.skills.join(", "));
  if (content.projects.length > 0) out.push("", "PROJECTS", ...content.projects.map((item) => `- ${item}`));
  if (content.experience.length > 0) out.push("", "EXPERIENCE", ...content.experience.map((item) => `- ${item}`));
  if (content.links.length > 0) out.push("", "LINKS", ...content.links.map((item) => `- ${item}`));
  return `${out.join("\n").trim()}\n`;
}

/** Self-contained A4 HTML used for the print view and the Word-compatible .doc download. */
function buildResumeHtml(
  content: ResumeContent,
  title: string,
  template: string = "classic",
  customTemplate?: ResumeCustomTemplate,
): string {
  const list = (items: string[]) =>
    items.length > 0 ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "";
  const section = (heading: string, body: string) =>
    body ? `<section><h2>${escapeHtml(heading)}</h2>${body}</section>` : "";
  const meta = resumeMeta(content);
  const ct = customTemplate ?? content.custom_template;
  const sectionsByKey: Record<string, string> = {
    summary: content.summary ? section("Summary", `<p>${escapeHtml(content.summary)}</p>`) : "",
    education: section("Education", list(content.education)),
    skills:
      content.skills.length > 0
        ? section("Skills", `<p>${content.skills.map((skill) => escapeHtml(skill)).join(" · ")}</p>`)
        : "",
    projects: section("Projects", list(content.projects)),
    experience: section("Experience", list(content.experience)),
    links: content.links.length > 0 ? section("Links", list(content.links)) : "",
  };
  const order =
    template === "custom" && ct?.section_order?.length
      ? ct.section_order
      : ["summary", "education", "skills", "projects", "experience", "links"];
  const body = [
    `<h1>${escapeHtml(content.name || title || "Resume")}</h1>`,
    content.email ? `<p class="contact">${escapeHtml(content.email)}</p>` : "",
    meta ? `<p class="contact">${escapeHtml(meta)}</p>` : "",
    template === "custom" && ct?.header_note
      ? `<p class="contact">${escapeHtml(ct.header_note)}</p>`
      : "",
    ...order.map((k) => sectionsByKey[k] ?? ""),
  ]
    .filter(Boolean)
    .join("\n");

  const safeAccent =
    ct && /^#[0-9a-fA-F]{6}$/.test(ct.accent_color) ? ct.accent_color : "#1d4ed8";
  const fontCss =
    ct?.font_family === "serif"
      ? `Georgia, "Times New Roman", serif`
      : ct?.font_family === "mono"
        ? `ui-monospace, SFMono-Regular, Menlo, monospace`
        : `system-ui, -apple-system, sans-serif`;

  const tplStyles: Record<string, string> = {
    classic: `body { font-family: Georgia, "Times New Roman", serif; color: #111; } h2 { border-bottom: 1px solid #999; }`,
    modern: `body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; } h1 { color: #1d4ed8; } h2 { color: #1d4ed8; border-bottom: 2px solid #bfdbfe; }`,
    minimal: `body { font-family: "Helvetica Neue", Arial, sans-serif; color: #222; letter-spacing: 0.1px; } h1 { font-weight: 500; } h2 { border-bottom: 0; color: #555; }`,
    tech: `body { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #111827; font-size: 10.5pt; } h1 { border-left: 4px solid #059669; padding-left: 10px; } h2 { border-bottom: 1px dashed #6b7280; color: #065f46; }`,
    custom: `body { font-family: ${fontCss}; color: #111827; } h1 { color: ${safeAccent}; } h2 { color: ${safeAccent}; border-bottom: 2px solid ${safeAccent}; }`,
  };
  const extraStyle = tplStyles[template] ?? tplStyles.classic;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title || "Resume")}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { font-size: 11.5pt; line-height: 1.45; margin: 0; padding: 24px; }
  h1 { font-size: 20pt; margin: 0 0 2pt; letter-spacing: 0.4pt; }
  .contact { font-size: 10pt; color: #333; margin: 0 0 2pt; }
  h2 { font-size: 11pt; text-transform: uppercase; letter-spacing: 1pt; padding-bottom: 2pt; margin: 14pt 0 5pt; }
  p { margin: 0 0 4pt; }
  ul { margin: 0; padding-left: 16pt; }
  li { margin: 0 0 2pt; }
  section { page-break-inside: avoid; }
  ${extraStyle}
  @media print { body { padding: 0; } }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function downloadBlob(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Compute a live ATS-readiness score (0–100) from resume form fields. */
function liveAtsScore({
  title,
  skills,
  education,
  projects,
  experience,
}: {
  title: string;
  skills: string;
  education: string;
  projects: string;
  experience: string;
}): { score: number; tips: string[] } {
  const tips: string[] = [];
  let score = 0;

  if (title.trim()) score += 15; else tips.push("Add a resume title (e.g. target role).");
  if (skills.split(",").filter((s) => s.trim()).length >= 3) score += 20;
  else tips.push("List at least 3 skills separated by commas.");
  if (education.trim()) score += 20; else tips.push("Add your education details.");
  if (projects.trim()) score += 15; else tips.push("Add at least one project.");
  if (experience.trim()) score += 15; else tips.push("Add experience or internships.");
  if (skills.split(",").some((s) => s.trim().toLowerCase().includes("sql") || s.trim().toLowerCase().includes("python") || s.trim().toLowerCase().includes("react")))
    score += 10;
  else tips.push("Mention a core stack skill (SQL, Python, React, etc.).");
  if (title.trim().length >= 10) score += 5; else tips.push("Make your title more specific (10+ chars).");

  return { score: Math.min(100, score), tips };
}

export default function FirstResume({ token, user }: ModuleViewProps) {
  const [resumes, setResumes] = useState<ResumeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [template, setTemplate] = useState<"classic" | "modern" | "minimal" | "tech" | "custom">("classic");
  const [customTemplate, setCustomTemplate] = useState<ResumeCustomTemplate | null>(null);
  const [skills, setSkills] = useState("");
  const [education, setEducation] = useState("");
  const [projects, setProjects] = useState("");
  const [experience, setExperience] = useState("");
  const [generating, setGenerating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [resume, setResume] = useState<ResumeDto | null>(null);
  const [resumeLoadingId, setResumeLoadingId] = useState<string | null>(null);
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [autofill, setAutofill] = useState<ResumeAutofill | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listResumes(token);
      setResumes(res.resumes);
      try {
        const [p, af] = await Promise.all([
          getProfile(token),
          getResumeAutofill(token).catch(() => null),
        ]);
        setProfile(p.profile);
        setAutofill(af);
      } catch {
        // Profile prefill is best-effort — the form still works without it.
      }
    } catch (err) {
      setError(messageFrom(err, "Couldn't load your resumes."));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (autofill) {
      if (autofill.education_lines.length > 0) {
        setEducation((prev) => (prev.trim() ? prev : autofill.education_lines.join("\n")));
      }
      if (autofill.skills) setSkills((prev) => (prev.trim() ? prev : autofill.skills));
      return;
    }
    if (!profile) return;
    const eduLine = [profile.branch, profile.year ? `Year ${profile.year}` : "", profile.semester ? `Semester ${profile.semester}` : "", profile.cgpa ? `CGPA ${profile.cgpa}` : ""]
      .filter(Boolean)
      .join(" · ");
    if (eduLine) setEducation((prev) => (prev.trim() ? prev : eduLine));
    if (profile.skills) setSkills((prev) => (prev.trim() ? prev : profile.skills));
  }, [autofill, profile]);

  const handleAutofill = useCallback(() => {
    if (autofill) {
      if (autofill.education_lines.length > 0) setEducation(autofill.education_lines.join("\n"));
      if (autofill.skills) setSkills(autofill.skills);
      setNotice("Filled education, CGPA, and qualifications from your profile & CUIMS snapshot.");
      return;
    }
    if (!profile) return;
    const eduLine = [profile.branch, profile.year ? `Year ${profile.year}` : "", profile.semester ? `Semester ${profile.semester}` : "", profile.cgpa ? `CGPA ${profile.cgpa}` : ""]
      .filter(Boolean)
      .join(" · ");
    if (eduLine) setEducation(eduLine);
    if (profile.skills) setSkills(profile.skills);
  }, [autofill, profile]);

  const handleTemplateUpload = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 32 * 1024) {
      setFormError("Template file must be 32 KB or smaller.");
      return;
    }
    try {
      const raw = await file.text();
      let parsed: Partial<ResumeCustomTemplate>;
      if (file.name.toLowerCase().endsWith(".json")) {
        parsed = JSON.parse(raw) as Partial<ResumeCustomTemplate>;
      } else {
        // Plain-text / Markdown key: value format (accent, font, order, note)
        const map: Record<string, string> = {};
        for (const line of raw.split(/\r?\n/)) {
          const idx = line.indexOf(":");
          if (idx > 0) map[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
        }
        parsed = {
          name: map.name || file.name.replace(/\.[^.]+$/, ""),
          accent_color: map.accent || map.accent_color,
          font_family: map.font || map.font_family,
          section_order: map.order ? map.order.split(",").map((s) => s.trim().toLowerCase()) : [],
          header_note: map.note || map.header_note || "",
        };
      }
      const next: ResumeCustomTemplate = {
        name: (parsed.name || file.name.replace(/\.[^.]+$/, "")).slice(0, 48),
        accent_color: /^#[0-9a-fA-F]{6}$/.test(parsed.accent_color || "") ? (parsed.accent_color as string) : "#1d4ed8",
        font_family: parsed.font_family === "serif" || parsed.font_family === "mono" ? parsed.font_family : "sans",
        section_order: Array.isArray(parsed.section_order) && parsed.section_order.length > 0
          ? parsed.section_order.map((s) => String(s).trim().toLowerCase())
          : ["summary", "education", "skills", "projects", "experience", "links"],
        header_note: typeof parsed.header_note === "string" ? parsed.header_note.slice(0, 120) : "",
      };
      setCustomTemplate(next);
      setTemplate("custom");
      setFormError(null);
      setNotice(`Custom template "${next.name}" loaded.`);
    } catch {
      setFormError("Couldn't read template — upload a .json or key:value .txt/.md template.");
    }
  }, []);

  const handlePrint = useCallback(() => {
    if (!resume) return;
    const win = window.open("", "_blank", "width=900,height=1100");
    if (!win) {
      setExportNotice("Pop-up blocked — allow pop-ups for this site to open the print view.");
      return;
    }
    const activeTpl = resume.content.template ?? resume.template ?? template;
    win.document.open();
    win.document.write(buildResumeHtml(resume.content, resume.title, activeTpl, resume.content.custom_template ?? customTemplate ?? undefined));
    win.document.close();
    win.focus();
    win.setTimeout(() => win.print(), 300);
    setExportNotice("Print view opened — pick “Save as PDF” as the destination to download it.");
  }, [customTemplate, resume, template]);

  const handleDownloadDoc = useCallback(() => {
    if (!resume) return;
    const activeTpl = resume.content.template ?? resume.template ?? template;
    downloadBlob(
      `${resumeFileBase(resume.title)}.doc`,
      buildResumeHtml(resume.content, resume.title, activeTpl, resume.content.custom_template ?? customTemplate ?? undefined),
      "application/msword",
    );
    setExportNotice("Downloaded a Word-compatible .doc file.");
  }, [customTemplate, resume, template]);

  const handleDownloadTxt = useCallback(() => {
    if (!resume) return;
    downloadBlob(`${resumeFileBase(resume.title)}.txt`, buildResumeText(resume.content), "text/plain;charset=utf-8");
    setExportNotice("Downloaded a plain-text version — paste it into any job portal.");
  }, [resume]);

  const handleCopyText = useCallback(async () => {
    if (!resume) return;
    try {
      await navigator.clipboard.writeText(buildResumeText(resume.content));
      setExportNotice("Resume text copied to clipboard.");
    } catch {
      setExportNotice("Couldn't copy — your browser blocked clipboard access.");
    }
  }, [resume]);

  const openResume = useCallback(
    async (resumeId: string) => {
      if (resumeLoadingId) return;
      setResumeLoadingId(resumeId);
      setFormError(null);
      try {
        const res = await getResume(token, resumeId);
        setResume(res.resume);
        setExportNotice(null);
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't open that resume."));
      } finally {
        setResumeLoadingId(null);
      }
    },
    [resumeLoadingId, token],
  );

  const handleGenerate = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (generating) return;
      setGenerating(true);
      setFormError(null);
      setNotice(null);
      try {
        const skillList = skills
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
        const res = await generateResume(token, {
          title: title.trim() || undefined,
          education: education.trim() || undefined,
          skills: skillList.join(", ") || undefined,
          projects: lines(projects),
          experience: lines(experience),
          template,
          custom_template: template === "custom" && customTemplate ? customTemplate : undefined,
        });
        setResume(res.resume);
        setExportNotice(null);
        setResumes((prev) => [
          {
            id: res.resume.id,
            title: res.resume.title,
            version: res.resume.version,
            ats_score: res.resume.content.ats_score,
            created_at: res.resume.created_at,
          },
          ...prev,
        ]);
        setNotice(`Resume "${res.resume.title}" is ready — ATS score ${res.resume.content.ats_score}.`);
        setTitle("");
        setSkills("");
        setEducation("");
        setProjects("");
        setExperience("");
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't generate your resume. Try again."));
      } finally {
        setGenerating(false);
      }
    },
    [customTemplate, education, experience, generating, projects, skills, template, title, token],
  );

  if (loading) return <Loading label="Loading your resumes…" />;

  if (error) {
    return (
      <Panel title="FirstResume">
        <ErrorNote message={error} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  const content = resume?.content ?? null;

  return (
    <div className="mod-stack">
      <Panel title="Build a resume" subtitle="Everything is optional — we fill the gaps from your profile.">
        <form onSubmit={handleGenerate} noValidate>
          <div className="field">
            <label className="field-label" htmlFor="resume-title">
              Resume title
            </label>
            <input
              id="resume-title"
              className="input"
              type="text"
              placeholder="Resume title (optional) — e.g. SDE internship resume"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="resume-template">
              Template
            </label>
            <div className="chip-toggle-row" role="group" aria-label="Resume template" id="resume-template">
              {(["classic", "modern", "minimal", "tech"] as const).map((tpl) => (
                <button
                  key={tpl}
                  type="button"
                  className={`chip-toggle${template === tpl ? " chip-toggle--active" : ""}`}
                  aria-pressed={template === tpl}
                  onClick={() => setTemplate(tpl)}
                >
                  {tpl.charAt(0).toUpperCase() + tpl.slice(1)}
                </button>
              ))}
              {customTemplate ? (
                <button
                  type="button"
                  className={`chip-toggle${template === "custom" ? " chip-toggle--active" : ""}`}
                  aria-pressed={template === "custom"}
                  onClick={() => setTemplate("custom")}
                >
                  {customTemplate.name}
                </button>
              ) : null}
            </div>
            <label className="btn-outline" style={{ marginTop: "0.5rem", display: "inline-flex", cursor: "pointer" }}>
              Upload custom template (.json / .txt / .md)
              <input
                type="file"
                accept=".json,.txt,.md"
                onChange={(e) => void handleTemplateUpload(e)}
                style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 }}
              />
            </label>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="resume-skills">
              Skills
            </label>
            <input
              id="resume-skills"
              className="input"
              type="text"
              placeholder="Skills, comma-separated — e.g. Python, React, SQL"
              value={skills}
              onChange={(e) => setSkills(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="resume-education">
              Education
            </label>
            <textarea
              id="resume-education"
              className="input"
              rows={2}
              placeholder="Education — one line per entry (school, degree, year, score)"
              value={education}
              onChange={(e) => setEducation(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="resume-projects">
              Projects
            </label>
            <textarea
              id="resume-projects"
              className="input"
              rows={3}
              placeholder="Projects — one per line"
              value={projects}
              onChange={(e) => setProjects(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="resume-experience">
              Experience
            </label>
            <textarea
              id="resume-experience"
              className="input"
              rows={2}
              placeholder="Experience / internships — one per line (optional)"
              value={experience}
              onChange={(e) => setExperience(e.target.value)}
            />
          </div>

          <div aria-live="polite">
            <ErrorNote message={formError} />
          </div>

          {/* Live ATS score estimator */}
          <Panel title="Live ATS score" subtitle="Updates as you type — estimated before generation.">
            <div className="mod-stat-grid" style={{ gap: "0.75rem" }}>
              <div className="mod-stat">
                <span className="mod-stat-value">{liveAtsScore({ title, skills, education, projects, experience }).score}</span>
                <span className="mod-stat-label">ATS score</span>
              </div>
            </div>
            {liveAtsScore({ title, skills, education, projects, experience }).tips.length > 0 ? (
              <ul className="artifact-bullets" style={{ fontSize: "0.9rem" }}>
                {liveAtsScore({ title, skills, education, projects, experience }).tips.map((tip, i) => (
                  <li key={i}>{tip}</li>
                ))}
              </ul>
            ) : (
              <p className="mod-panel-sub">Your resume looks ATS-ready — generate it to lock in the score.</p>
            )}
          </Panel>

          <div className="mod-actions">
            <button type="button" className="btn-outline" onClick={handleAutofill} disabled={!profile && !autofill}>
              Autofill from profile &amp; CUIMS
            </button>
            <button type="submit" className="btn-primary" disabled={generating}>
              {generating ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Generating…
                </>
              ) : (
                "Generate resume"
              )}
            </button>
          </div>
          <SuccessNote message={notice} />
        </form>
      </Panel>

      {resumes.length > 0 ? (
        <Panel title="Your resumes">
          <ul className="mod-list">
            {resumes.map((item) => (
              <li key={item.id} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">
                      {item.title} <span className="muted">v{item.version}</span>
                    </h3>
                    <p className="mod-panel-sub">
                      {formatDate(item.created_at)} · ATS score {item.ats_score}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() => void openResume(item.id)}
                    disabled={resumeLoadingId === item.id}
                  >
                    {resumeLoadingId === item.id ? (
                      <>
                        <span className="spinner" aria-hidden="true" /> Loading…
                      </>
                    ) : (
                      "Open"
                    )}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      ) : (
        <Panel>
          <EmptyBlock icon="📄" title="No resumes yet">
            <p>Generate your first resume above — it takes one click and comes with an ATS score.</p>
          </EmptyBlock>
        </Panel>
      )}

      {resume && content ? (
        <Panel title={resume.title} subtitle={`v${resume.version} · ${resume.template ?? content.template ?? template} template · ${formatDate(resume.created_at)}`}>
          <dl className="account-grid">
            <div className="account-row">
              <dt>Name</dt>
              <dd>{content.name || "—"}</dd>
            </div>
            <div className="account-row">
              <dt>Email</dt>
              <dd>{content.email || "—"}</dd>
            </div>
            <div className="account-row">
              <dt>Branch / Year</dt>
              <dd>
                {content.branch || "—"} · Year {content.year || "—"}
              </dd>
            </div>
            <div className="account-row">
              <dt>CGPA</dt>
              <dd>{content.cgpa}</dd>
            </div>
          </dl>

          <h3 className="mod-subhead">ATS score</h3>
          <p className="mod-score-line">{content.ats_score}</p>
          {content.ats_tips.length > 0 ? (
            <ul className="artifact-bullets">
              {content.ats_tips.map((tip, index) => (
                <li key={index}>{tip}</li>
              ))}
            </ul>
          ) : null}

          {content.summary ? (
            <>
              <h3 className="mod-subhead">Summary</h3>
              <p className="mod-item-text">{content.summary}</p>
            </>
          ) : null}

          {content.education.length > 0 ? (
            <>
              <h3 className="mod-subhead">Education</h3>
              <ul className="artifact-bullets">
                {content.education.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}

          {content.skills.length > 0 ? (
            <>
              <h3 className="mod-subhead">Skills</h3>
              <div className="chip-row">
                {content.skills.map((skill) => (
                  <span key={skill} className="badge">
                    {skill}
                  </span>
                ))}
              </div>
            </>
          ) : null}

          {content.projects.length > 0 ? (
            <>
              <h3 className="mod-subhead">Projects</h3>
              <ul className="artifact-bullets">
                {content.projects.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}

          {content.experience.length > 0 ? (
            <>
              <h3 className="mod-subhead">Experience</h3>
              <ul className="artifact-bullets">
                {content.experience.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </>
          ) : null}

          {content.links.length > 0 ? (
            <>
              <h3 className="mod-subhead">Links</h3>
              <ul className="artifact-bullets">
                {content.links.map((link, index) => (
                  <li key={index}>
                    <a className="artifact-link" href={link} target="_blank" rel="noopener noreferrer">
                      {link}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          ) : null}

          <div className="resume-actions">
            <button type="button" className="btn-primary" onClick={handlePrint}>
              Print / Save as PDF
            </button>
            <button type="button" className="btn-outline" onClick={handleDownloadDoc}>
              Download .doc
            </button>
            <button type="button" className="btn-outline" onClick={handleDownloadTxt}>
              Download .txt
            </button>
            <button type="button" className="btn-outline" onClick={() => void handleCopyText()}>
              Copy text
            </button>
          </div>
          <SuccessNote message={exportNotice} />

          <ShareBlock shareType="resume" refId={resume.id} ownerId={user.id} label="Share resume" />
        </Panel>
      ) : null}
    </div>
  );
}
