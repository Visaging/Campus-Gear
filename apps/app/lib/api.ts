// apps/app/lib/api.ts — typed client for the Campus Gear REST API (services/api).
// Base URL: EXPO_PUBLIC_API_URL if set, else localhost (10.0.2.2 on Android emulator).
import { Platform } from "react-native";

const ENV_URL = (process.env as any)?.EXPO_PUBLIC_API_URL as string | undefined;
const ENV_SITE_URL = (process.env as any)?.EXPO_PUBLIC_SITE_URL as string | undefined;

if (!ENV_URL) {
  throw new Error(
    "EXPO_PUBLIC_API_URL must be set (e.g. https://campusgear-api.onrender.com)",
  );
}
if (!ENV_SITE_URL) {
  throw new Error(
    "EXPO_PUBLIC_SITE_URL must be set (e.g. https://campus-gear.pages.dev)",
  );
}

export const API_BASE = ENV_URL;

export const SITE_BASE = ENV_SITE_URL;

export function shareUrl(slug: string) {
  return `${SITE_BASE}/s/${slug}`;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

type RequestOptions = {
  method?: "GET" | "POST";
  body?: unknown;
  token?: string | null;
  timeoutMs?: number;
};

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, token, timeoutMs } = opts;
  const controller = timeoutMs ? new AbortController() : undefined;
  const timer = controller && setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller?.signal,
    });
    text = await res.text();
  } catch {
    if (controller?.signal.aborted) {
      throw new ApiError(0, "Upload timed out. Check the course before retrying.");
    }
    throw new ApiError(0, `Cannot reach the API at ${API_BASE}. Is the server running?`);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message =
      (typeof data?.error === "string" && data.error) ||
      (typeof data?.detail === "string" && data.detail) ||
      `Request failed (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

// ── Auth (unified portal sign-in) ────────────────────────────────────────────

export type User = { id: string; portal_user_id: string };

export type PortalConnectInput = {
  portal_user_id: string;
  password: string;
  stay_logged_in: boolean;
  consent: boolean;
};

export type PortalConnectResult = {
  access_token: string;
  refresh_token: string;
  user: User;
};

function requirePortalConsent(consent: boolean) {
  if (consent !== true) throw new ApiError(403, "Portal consent is required.");
}

function linkBody(input: PortalConnectInput): PortalConnectInput {
  requirePortalConsent(input.consent);
  return {
    portal_user_id: input.portal_user_id.trim(),
    password: input.password,
    stay_logged_in: input.stay_logged_in === true,
    consent: input.consent,
  };
}

function sessionToken(result: Partial<PortalConnectResult>): string {
  if (typeof result?.access_token !== "string" || !result.access_token.trim()) {
    throw new ApiError(502, "Sign-in did not return a session.");
  }
  return result.access_token;
}

function sessionResult(result: Partial<PortalConnectResult>, id: string, portalId: string): PortalConnectResult {
  if (typeof id !== "string" || !id.trim() || id.includes("@") || typeof portalId !== "string" || !portalId.trim()) {
    throw new ApiError(502, "Sign-in did not return a valid account ID.");
  }
  return {
    access_token: sessionToken(result),
    refresh_token: result.refresh_token ?? "",
    user: { id, portal_user_id: portalId.trim() },
  };
}

export async function portalConnect(input: PortalConnectInput): Promise<PortalConnectResult> {
  const body = linkBody(input);
  try {
    const result = await api<PortalConnectResult>("/portal/connect", { method: "POST", body });
    return sessionResult(result, result?.user?.id, result?.user?.portal_user_id);
  } catch (err) {
    // Only older deployments require an existing app session for this route.
    if (!(err instanceof ApiError && err.status === 401 && /^Missing or invalid Authorization token\.?$/i.test(err.message))) {
      throw err;
    }
  }

  const credentials = {
    email: `${body.portal_user_id.toLowerCase()}@cuims.campusgear.local`,
    password: body.password,
  };
  const auth = await api<Partial<PortalConnectResult>>("/auth/login", { method: "POST", body: credentials });
  const token = sessionToken(auth);
  await portalConnectLegacy(token, body);
  const profile = await api<{ id: string }>("/auth/me", { token });
  return sessionResult(auth, profile?.id, body.portal_user_id);
}

// ── PYQ Oracle ───────────────────────────────────────────────────────────────

export type PyqCourseSummary = {
  id: string;
  name: string;
  code: string;
  papers: number;
  questions: number;
};

export type PyqPaper = {
  id: string;
  title: string;
  year: number;
  exam_type: string;
  total_marks: number;
  question_count: number;
};

export type PyqQuestion = {
  id: string;
  question_text: string;
  marks: number;
  year_seen: number;
  topic_name: string;
  out_of_syllabus?: boolean;
};

export type PyqTopicInsight = {
  topic_id: string | null;
  topic_name: string;
  question_count: number;
  total_marks: number;
  year_weights: [number, number][];
  likelihood: number;
  syllabus_covered?: boolean;
};

export type PyqCourseDetail = {
  course: { id: string; name: string; code: string };
  papers: PyqPaper[];
  questions: PyqQuestion[];
  topics: PyqTopicInsight[];
};

export type PyqUploadInput = {
  course_name: string;
  course_code?: string;
  title?: string;
  year: number;
  exam_type?: string;
  questions: { question_text: string; marks: number; topic_name: string }[];
};

export function listPyqCourses(token: string) {
  return api<{ courses: PyqCourseSummary[] }>("/pyq", { token });
}

export function getPyqCourse(token: string, courseId: string) {
  return api<PyqCourseDetail>(`/pyq/${courseId}`, { token });
}

export function uploadPyq(token: string, input: PyqUploadInput) {
  return api<{
    course_id: string;
    paper_id: string;
    questions_added: number;
    topics_created: number;
  }>("/pyq/upload", { method: "POST", body: input, token });
}

// Extraction alone can take 52 seconds, before database writes and transfer time.
const PYQ_FILE_TIMEOUT_MS = 120_000;

export function uploadPyqFile(
  token: string,
  input: {
    course_name: string;
    course_code?: string;
    title?: string;
    year?: number;
    exam_type?: string;
    file_name: string;
    content_type?: string;
    data_base64: string;
  },
) {
  return api<{
    course_id: string;
    paper_id: string;
    questions_added: number;
    topics_created: number;
    failures?: { index: number; file_name: string; reason: string }[];
  }>("/pyq/upload-file", { method: "POST", body: input, token, timeoutMs: PYQ_FILE_TIMEOUT_MS });
}

export type SyllabusTopicInput = {
  name: string;
  unit_order?: number;
};

export type UploadSyllabusInput = {
  course_name: string;
  course_code?: string;
  topics: SyllabusTopicInput[];
};

export function uploadSyllabus(token: string, input: UploadSyllabusInput) {
  return api<{
    course_id: string;
    syllabus_id: string;
    topics_created: number;
  }>("/pyq/syllabus", { method: "POST", body: input, token });
}

export function uploadPyqSyllabusFile(
  token: string,
  input: {
    course_name: string;
    course_code?: string;
    file_name: string;
    content_type?: string;
    data_base64: string;
  },
) {
  return api<{
    course_id: string;
    syllabus_id: string;
    topics_created: number;
  }>("/pyq/syllabus-file", { method: "POST", body: input, token, timeoutMs: PYQ_FILE_TIMEOUT_MS });
}

export type PyqTopicLikelihood = {
  topic_id: string | null;
  topic_name: string;
  syllabus_covered: boolean;
  pyq_count: number;
  year_weights: [number, number][];
  likelihood: number;
};

export function getPyqTopics(token: string, courseId: string) {
  return api<{
    course_id: string;
    course_name: string;
    current_year: number;
    topics: PyqTopicLikelihood[];
  }>(`/pyq/topics/${courseId}`, { token });
}

// ── GapMap ───────────────────────────────────────────────────────────────────

export type GapTopicMark = { topic_name: string; marks: number; max_marks: number };

export type GapWeakTopic = {
  topic_id: string;
  topic_name: string;
  marks_pct: number;
  weightage_score: number;
  pyq_count: number;
  priority: string;
};

export type GapStrongTopic = {
  topic_id: string;
  topic_name: string;
  marks_pct: number;
  weightage_score: number;
};

export type GapFixStep = {
  topic_id: string;
  topic_name: string;
  action: string;
  estimated_hours: number;
  order: number;
};

export type GapReport = {
  report_id: string;
  course_id: string;
  course_name: string;
  weak_topics: GapWeakTopic[];
  strong_topics: GapStrongTopic[];
  overall_coverage_pct: number;
  fix_plan: GapFixStep[];
};

export function submitGapMarks(token: string, courseId: string, topics: GapTopicMark[]) {
  return api<GapReport>("/gap/marks", {
    method: "POST",
    body: { course_id: courseId, topics },
    token,
  });
}

export function getGapReport(token: string, courseId?: string) {
  const qs = courseId ? `?course_id=${encodeURIComponent(courseId)}` : "";
  return api<GapReport>(`/gap/report${qs}`, { token });
}

export function gapFromPortal(token: string) {
  return api<GapReport>("/gap/from-portal", { method: "POST", body: {}, token });
}

// ── Streak ───────────────────────────────────────────────────────────────────

export type StreakStatus = {
  current_streak: number;
  best_streak: number;
  active: boolean;
  xp: number;
  level: number;
  xp_to_next_level: number;
  last_activity_date: string | null;
  freeze_tokens?: number;
  xp_multiplier?: number;
  perks: Perk[];
};

export type Perk = {
  id: string;
  title: string;
  description: string;
  level_required: number;
  xp_reward: number;
  claimed: boolean;
};

export type StreakCheckinResult = {
  already_checked_in: boolean;
  streak_broken: boolean;
  xp_gained: number;
  level_up: boolean;
  boss_fight_due: boolean;
  status: StreakStatus;
};

export type ClaimPerkResult = {
  claimed: boolean;
  perk: Perk | null;
  xp_gained: number;
  status: StreakStatus;
};

export type BuyFreezeResult = {
  bought: boolean;
  freeze_tokens: number;
  xp: number;
  status: StreakStatus;
};

export function getStreak(token: string) {
  return api<StreakStatus>("/streak", { token });
}

export function streakCheckin(token: string) {
  return api<StreakCheckinResult>("/streak/checkin", { method: "POST", body: {}, token });
}

export function claimPerk(token: string, perkId: string) {
  return api<ClaimPerkResult>(`/streak/perks/${perkId}`, { method: "POST", body: {}, token });
}

export function buyStreakFreeze(token: string) {
  return api<BuyFreezeResult>("/streak/freeze", { method: "POST", body: {}, token });
}

// ── VivaBot ──────────────────────────────────────────────────────────────────

export type GradeCriterionScore = {
  name: string;
  points_awarded: number;
  max_points: number;
  feedback: string;
};

export type GradeResult = {
  total_score: number;
  max_score: number;
  percentage: number;
  letter_grade: string;
  criterion_scores: GradeCriterionScore[];
  overall_feedback: string;
};

export type VivaQuestion = { question_text: string; marks: number; source: string };

export type VivaStartResult = {
  session_id: string;
  topic_name: string;
  mode: string;
  difficulty?: string;
  generation_mode?: string;
  questions: VivaQuestion[];
};

export type VivaGradedAnswer = {
  question_text: string;
  answer_text: string;
  result: GradeResult;
  key_terms: string[];
  matched_terms: string[];
  follow_up_prompt?: string;
};

export type VivaGradeResult = {
  session_id: string;
  topic_name: string;
  mode: string;
  overall: GradeResult;
  answers: VivaGradedAnswer[];
  next_difficulty?: "easy" | "moderate" | "hard";
};

export type VivaSessionSummary = {
  id: string;
  topic_name: string;
  mode: string;
  score: number;
  letter_grade: string;
  created_at: string;
};

export type VivaStartInput = {
  course_id?: string;
  topic_name?: string;
  mode?: string;
  count?: number;
  difficulty?: "easy" | "moderate" | "hard";
};

export function startVivaSession(token: string, input: VivaStartInput) {
  return api<VivaStartResult>("/viva/session", { method: "POST", body: input, token });
}

export function gradeViva(token: string, sessionId: string, answers: string[]) {
  return api<VivaGradeResult>("/viva/grade", {
    method: "POST",
    body: { session_id: sessionId, answers },
    token,
  });
}

export function listVivaSessions(token: string) {
  return api<{ sessions: VivaSessionSummary[] }>("/viva/sessions", { token });
}

// ── ToastTech ────────────────────────────────────────────────────────────────

export type ToastRecordInput = {
  title?: string;
  duration_seconds: number;
  transcript: string;
};

export type ToastRecordResult = {
  session_id: string;
  title: string;
  word_count: number;
  duration_seconds: number;
  wpm: number;
  filler_word_count: number;
  filler_rate_pct: number;
  filler_breakdown: Record<string, number>;
  toast_score: number;
  pause_estimate_sec?: number;
  tips: string[];
};

export type ToastSessionItem = {
  id: string;
  title: string;
  word_count: number;
  duration_seconds: number;
  wpm: number;
  filler_word_count: number;
  filler_rate_pct: number;
  filler_breakdown: Record<string, number>;
  toast_score: number;
  created_at: string;
};

export type ToastMetrics = {
  sessions_count: number;
  avg_wpm: number;
  avg_filler_rate_pct: number;
  best_toast_score: number;
  total_speaking_seconds: number;
  sessions: ToastSessionItem[];
};

export function recordToast(token: string, input: ToastRecordInput) {
  return api<ToastRecordResult>("/toast/record", { method: "POST", body: input, token });
}

export function getToastMetrics(token: string) {
  return api<ToastMetrics>("/toast/metrics", { token });
}

// ── ShellQuest ───────────────────────────────────────────────────────────────

export type QuestDto = {
  id: string;
  title: string;
  description: string;
  prompt: string;
  hint: string;
  xp_reward: number;
  level: number;
  completed: boolean;
};

export type QuestTrack = {
  track_name: string;
  title: string;
  description: string;
  current_level: number;
  xp: number;
  xp_to_next_level: number;
  completed_count: number;
  total_count: number;
  quests: QuestDto[];
};

export type QuestsOverview = {
  tracks: QuestTrack[];
  total_xp: number;
  completed_total: number;
  quests_total: number;
};

export type QuestCompleteResult = {
  correct: boolean;
  already_completed: boolean;
  xp_gained: number;
  level_up: boolean;
  message: string;
  hint: string | null;
  track: QuestTrack;
};

export function listQuests(token: string) {
  return api<QuestsOverview>("/quests", { token });
}

export function completeQuest(token: string, questId: string, answer: string) {
  return api<QuestCompleteResult>("/quest/complete", {
    method: "POST",
    body: { quest_id: questId, answer },
    token,
  });
}

// ── Opportunity Radar ────────────────────────────────────────────────────────

export type OppProfile = { branch: string; year: number; cgpa: number };

export type OpportunityDto = {
  id: string;
  title: string;
  description: string;
  opportunity_type: string;
  source_url: string;
  deadline: string;
  min_cgpa: number;
  eligible_branches: string;
  eligible_years: string;
  match_score: number;
  eligible: boolean;
  saved: boolean;
  days_left: number;
};

export type OpportunitiesResponse = {
  profile: OppProfile;
  opportunities: OpportunityDto[];
};

export function getOpportunities(token: string, opts?: { type?: string; refresh?: boolean }) {
  const params = new URLSearchParams();
  if (opts?.type && opts.type !== "all") params.set("type", opts.type);
  if (opts?.refresh) params.set("refresh", "1");
  const qs = params.toString();
  return api<OpportunitiesResponse>(`/opportunities${qs ? `?${qs}` : ""}`, { token });
}

export function applyOpportunity(token: string, opportunityId: string) {
  return api<{ saved: boolean; opportunity_id: string; title: string }>("/opportunities/apply", {
    method: "POST",
    body: { opportunity_id: opportunityId },
    token,
  });
}

// ── StudentPass ──────────────────────────────────────────────────────────────

export type PassDto = {
  id: string;
  benefit_name: string;
  provider: string;
  category?: string;
  claim_url: string;
  description: string;
  valid_months?: number;
  verified?: boolean;
  is_claimed: boolean;
  claimed_at: string | null;
};

export type PassListResponse = {
  passes: PassDto[];
  total: number;
  claimed_count: number;
  generated: boolean;
};

export function getPass(token: string) {
  return api<PassListResponse>("/pass", { token });
}

export function generatePass(token: string) {
  return api<PassListResponse>("/pass/generate", { method: "POST", body: {}, token });
}

export function claimPass(token: string, passId: string) {
  return api<{ pass: PassDto }>("/pass/claim", {
    method: "POST",
    body: { pass_id: passId },
    token,
  });
}

// ── Student profile ──────────────────────────────────────────────────────────

export type StudentProfile = {
  name: string;
  email: string;
  branch: string;
  year: number;
  semester: number;
  cgpa: number;
  skills: string;
};

export type StudentProfileResponse = { profile: StudentProfile };

export type StudentProfileInput = {
  branch?: string;
  year?: number;
  semester?: number;
  cgpa?: number;
  skills?: string;
};

export function getProfile(token: string) {
  return api<StudentProfileResponse>("/profile", { token });
}

export function saveProfile(token: string, input: StudentProfileInput) {
  return api<StudentProfileResponse>("/profile", { method: "POST", body: input, token });
}

// ── FirstResume ──────────────────────────────────────────────────────────────

export type ResumeCustomTemplate = {
  name: string;
  accent_color: string;
  font_family: "serif" | "sans" | "mono" | string;
  section_order: string[];
  header_note?: string;
};

export type ResumeAutofill = {
  name: string;
  email: string;
  branch: string;
  year: number;
  semester: number;
  cgpa: number;
  program: string;
  education_lines: string[];
  qualifications: Array<{ exam?: string; institution?: string; year?: number | null; score?: string }>;
  skills: string;
  links: string[];
};

export type ResumeContent = {
  name: string;
  email: string;
  branch: string;
  year: number;
  cgpa: number;
  summary: string;
  education: string[];
  skills: string[];
  projects: string[];
  experience: string[];
  links: string[];
  template?: string;
  custom_template?: ResumeCustomTemplate;
  ats_score: number;
  ats_tips: string[];
};

export type ResumeDto = {
  id: string;
  title: string;
  version: number;
  template?: string;
  created_at: string;
  content: ResumeContent;
};

export type ResumeSummary = {
  id: string;
  title: string;
  version: number;
  ats_score: number;
  created_at: string;
};

export type ResumeGenerateInput = {
  title?: string;
  template?: "classic" | "modern" | "minimal" | "tech" | "custom";
  custom_template?: ResumeCustomTemplate;
  /** Newline-separated education lines. */
  education?: string;
  /** Comma-separated skills. */
  skills?: string;
  projects?: string[];
  experience?: string[];
};

export function getResumeAutofill(token: string) {
  return api<ResumeAutofill>("/resume/autofill", { token });
}

export function generateResume(token: string, input: ResumeGenerateInput = {}) {
  return api<{ resume: ResumeDto }>("/resume/generate", { method: "POST", body: input, token });
}

export function listResumes(token: string) {
  return api<{ resumes: ResumeSummary[] }>("/resumes", { token });
}

export function getResume(token: string, resumeId: string) {
  return api<{ resume: ResumeDto }>(`/resume/${resumeId}`, { token });
}

// ── GigStart ─────────────────────────────────────────────────────────────────

export type GigProfile = {
  id: string;
  skill: string;
  packages: string[];
  pricing: string;
  is_bookmarked?: boolean;
  created_at: string;
};

export type GigIdea = {
  title: string;
  category: string;
  price_range: string;
  first_steps: string[];
  platforms: string[];
};

export type GigEstimateInput = {
  category: string;
  hours: number;
  experience?: string;
};

export type GigEstimateResult = {
  suggested_low: number;
  suggested_high: number;
  hourly_rate: number;
  note: string;
};

export function getGigs(token: string, opts?: { category?: string; q?: string; shuffle?: boolean }) {
  const params = new URLSearchParams();
  if (opts?.category && opts.category !== "all") params.set("category", opts.category);
  if (opts?.q?.trim()) params.set("q", opts.q.trim());
  if (opts?.shuffle) params.set("shuffle", "1");
  const qs = params.toString();
  return api<{ profiles: GigProfile[]; ideas: GigIdea[] }>(`/gigs${qs ? `?${qs}` : ""}`, { token });
}

export function createGigProfile(
  token: string,
  input: { skill: string; packages?: string[]; pricing?: string }
) {
  return api<{ profile: GigProfile }>("/gig/profile", { method: "POST", body: input, token });
}

export function estimateGigRate(token: string, input: GigEstimateInput) {
  return api<GigEstimateResult>("/gig/estimate", { method: "POST", body: input, token });
}

export function toggleGigBookmark(token: string, profileId: string) {
  return api<{ profile_id: string; is_bookmarked: boolean }>("/gig/bookmark", {
    method: "POST",
    body: { profile_id: profileId },
    token,
  });
}

// ── BuildSprint ──────────────────────────────────────────────────────────────

export type SprintLog = {
  id: string;
  day: number;
  note: string;
  project_url: string;
  proof_hash?: string | null;
  logged_at: string;
};

export type SprintDto = {
  id: string;
  challenge_name: string;
  day_completed: number;
  total_days: number;
  project_url: string;
  is_completed: boolean;
  completed_at: string | null;
  created_at: string;
  logs: SprintLog[];
};

export type SprintChallenge = {
  name: string;
  description: string;
  total_days: number;
  resource_url?: string;
};

export function getSprints(token: string) {
  return api<{ sprints: SprintDto[]; challenges: SprintChallenge[] }>("/sprints", { token });
}

export function joinSprint(token: string, input: { challenge_name: string; total_days?: number }) {
  return api<{ sprint: SprintDto }>("/sprint/join", { method: "POST", body: input, token });
}

export function logSprintDay(
  token: string,
  input: { sprint_id: string; note?: string; project_url?: string }
) {
  return api<{
    sprint: SprintDto;
    day_logged: number;
    just_completed: boolean;
    proof_hash?: string;
    feedback?: string;
  }>("/sprint/day", {
    method: "POST",
    body: input,
    token,
  });
}

// ── CampusMap ────────────────────────────────────────────────────────────────

export type CampusBuilding = {
  id: string;
  name: string;
  category: string;
  description: string;
  lat: number;
  lng: number;
  tips: string[];
};

export type CampusBuildingsResponse = {
  campus: string;
  center: { lat: number; lng: number };
  buildings: CampusBuilding[];
};

export function getCampusBuildings() {
  return api<CampusBuildingsResponse>("/campus/buildings");
}

// ── Campus Guessr ────────────────────────────────────────────────────────────

export type GuessrPhoto = { id: string; hint: string; emoji: string };

export type GuessrResult = {
  photo_id: string;
  hint: string;
  emoji: string;
  correct: { lat: number; lng: number };
  guess: { lat: number; lng: number };
  distance_meters: number;
  score: number;
  message: string;
};

export type GuessrRoundResponse = {
  photo: GuessrPhoto | null;
  result: GuessrResult | null;
};

export function playGuessrRound(
  token: string,
  input: { photo_id?: string; guess_lat?: number; guess_lng?: number } = {}
) {
  return api<GuessrRoundResponse>("/guessr/round", { method: "POST", body: input, token });
}

export type GuessrLeaderboardEntry = {
  user_id: string;
  name: string;
  total_score: number;
  rounds: number;
  best_score: number;
};

export type GuessrMeStats = {
  total_score: number;
  rounds: number;
  best_score: number;
  rank: number | null;
};

export function getGuessrLeaderboard(token: string) {
  return api<{ leaderboard: GuessrLeaderboardEntry[]; me: GuessrMeStats }>(
    "/guessr/leaderboard",
    { token }
  );
}

// ── CampusCal ────────────────────────────────────────────────────────────────

export type CalEvent = {
  id: string;
  club_name: string;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  location: string;
  is_public: boolean;
};

export type CalEventInput = {
  club_name: string;
  title: string;
  description?: string;
  starts_at: string;
  ends_at?: string;
  location?: string;
  is_public?: boolean;
};

export function getCalEvents() {
  return api<{ events: CalEvent[] }>("/cal/events");
}

export function getCalExportUrl() {
  return `${API_BASE}/cal/export.ics`;
}

export function createCalEvent(token: string, input: CalEventInput) {
  return api<{ event: CalEvent }>("/cal/events", { method: "POST", body: input, token });
}

// ── Portal feeder ────────────────────────────────────────────────────────────

export type PortalAccount = {
  id: string;
  portal_name: string;
  portal_user_id: string;
  sync_status: string;
  last_sync_at: string | null;
};

export type PortalSnapshot = {
  id: string;
  snapshot_type: string;
  payload: unknown;
  captured_at: string;
};

export function portalSync(
  token: string,
  input: {
    portal_name?: string;
    portal_user_id?: string;
    snapshot_type: string;
    payload: Record<string, unknown>;
  }
) {
  return api<{
    snapshot_id: string;
    portal_account_id: string;
    snapshot_type: string;
    captured_at: string;
  }>("/portal/sync", { method: "POST", body: input, token });
}

export function getPortalSnapshot(token: string) {
  return api<{
    account: PortalAccount | null;
    snapshots: PortalSnapshot[];
    credential_health?: string;
    diff_summary?: string;
  }>("/portal/snapshot", { token });
}

// ── Phase H: credential connect / disconnect / status / attempt-sync / import ────

export type ConnectRequest = PortalConnectInput;

export type ConnectResponse = {
  portal_account_id: string;
  synced: boolean; // Retention acknowledgement, not CUIMS verification.
};

export type DisconnectResponse = {
  cleared: boolean;
};

export type StatusResponse = {
  adapter: string;
  automated: boolean;
  message: string;
};

export type AttemptSyncResponse = {
  automated: boolean;
  sync_status: string;
  message: string;
};

export type ImportRequest = {
  snapshot_type: string;
  raw_text: string;
};

export type ImportResponse = {
  snapshot_id: string;
  parsed_count: number;
  preview: unknown;
};

export async function portalConnectLegacy(token: string, input: ConnectRequest) {
  if (!token?.trim()) throw new ApiError(401, "Sign in before linking CUIMS.");
  const body = linkBody(input);
  const result = await api<ConnectResponse>("/portal/connect", { method: "POST", body, token });
  if (typeof result?.portal_account_id !== "string" || !result.portal_account_id.trim() || typeof result.synced !== "boolean") {
    throw new ApiError(502, "The server did not confirm the CUIMS link.");
  }
  return result;
}

export function portalDisconnect(token: string) {
  return api<DisconnectResponse>("/portal/disconnect", { method: "POST", token });
}

export function portalStatus(token: string) {
  return api<StatusResponse>("/portal/status", { token });
}

export function portalAttemptSync(token: string) {
  return api<AttemptSyncResponse>("/portal/attempt-sync", { method: "POST", body: {}, token });
}

export function portalImport(token: string, input: ImportRequest) {
  return api<ImportResponse>("/portal/import", { method: "POST", body: input, token });
}

// ── Manual CAPTCHA sync ─────────────────────────────────────────────────────

export type CaptchaRequest = {
  portal_name?: string;
};

export type CaptchaResponse = {
  captcha_image: string; // data:image/png;base64,...
  captcha_nonce: string;
};

export type SyncCaptchaRequest = {
  portal_user_id: string;
  consent: boolean;
  captcha_answer: string;
  captcha_nonce: string;
};

export type SyncCaptchaResponse = {
  automated: boolean;
  sync_status: string;
  message: string;
  scraped_count: number;
};

export function portalCaptcha(token: string, input?: CaptchaRequest) {
  const query = input?.portal_name ? `?portal_name=${encodeURIComponent(input.portal_name)}` : "";
  return api<CaptchaResponse>(`/portal/captcha${query}`, { token });
}

export async function portalSyncCaptcha(token: string, input: SyncCaptchaRequest) {
  const { portal_user_id, captcha_nonce, captcha_answer, consent } = input;
  requirePortalConsent(consent);
  return api<SyncCaptchaResponse>("/portal/sync-captcha", {
    method: "POST",
    body: { portal_user_id, captcha_nonce, captcha_answer, consent },
    token,
  });
}

// ── Share engine ─────────────────────────────────────────────────────────────

export type ShareType =
  | "mock_paper"
  | "gap_report"
  | "streak_card"
  | "resume"
  | "portfolio"
  | "opp_list"
  | "campus_map"
  | "guessr_challenge"
  | "sprint_card"
  | "viva_card"
  | "toast_card"
  | "quest_card"
  | "pass_card"
  | "gig_card"
  | "cal_card";

export async function createShare(token: string, input: { share_type: ShareType; ref_id: string; owner_id: string }) {
  if (!token?.trim()) throw new ApiError(401, "Sign in to share.");
  return api<{ slug: string; url: string }>("/share", { method: "POST", body: input, token });
}
