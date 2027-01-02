const isDev = process.env.NODE_ENV === "development";
const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE ||
  (isDev ? "http://localhost:8080" : undefined);
if (!API_BASE) {
  throw new Error(
    "NEXT_PUBLIC_API_BASE must be set at build time (e.g. https://campusgear-api.onrender.com)",
  );
}

export const apiBase = API_BASE;

const TOKEN_KEY = "campusgear_token";

// ── Types ────────────────────────────────────────────────────────────────────

export type User = {
  id: string;
  portal_user_id: string;
  /** Account display name (may be updated from CUIMS on sync). */
  name?: string;
  email?: string;
  /** Full name scraped from the CUIMS profile header (e.g. "AKSHAT AGRAWAL"). */
  full_name?: string;
  /** Data URL (base64) avatar scraped from CUIMS. */
  avatar_url?: string;
};

export type PortalAccount = {
  portal_name: string;
  portal_user_id: string;
  sync_status: string;
  last_sync_at: string | null;
};

type PortalQualification = {
  exam?: string;
  institution?: string;
  year?: number | null;
  score?: string;
};

export type PortalRecord = PortalQualification & {
  subject?: string;
  course?: string;
  code?: string;
  semester?: number | string;
  attended?: number;
  delivered?: number;
  attendance_pct?: number;
  marks?: number;
  max_marks?: number;
  grade?: string;
  sgpa?: number;
  cgpa?: number;
  program?: string;
  branch?: string;
  details?: string;
  day?: string;
};

export type PortalSnapshotPayload = {
  source?: string;
  automated?: boolean;
  snapshot_type?: string;
  parsed_count?: number;
  program?: string;
  branch?: string;
  semester?: string | number | null;
  cgpa?: number | null;
  records?: PortalRecord[];
  marks?: PortalRecord[];
  qualifications?: PortalQualification[];
  profile?: {
    full_name?: string;
    program?: string;
    branch?: string;
    semester?: number;
    cgpa?: number;
    sgpa?: { semester: number; sgpa: number }[];
    qualifications?: PortalQualification[];
    records?: PortalRecord[];
  };
};

export type PortalSnapshot = {
  id: string;
  type: string;
  payload: PortalSnapshotPayload | null;
  field_a: string;
  field_b: string | null;
  note: string | null;
  created_at: string;
};

export type CaptchaImage = { image: string; nonce: string };

export type PortalConnectInput = {
  portal_user_id: string;
  password: string;
  consent: boolean;
  /** Retain encrypted CUIMS credentials on the server, not the app session. */
  stay_logged_in: boolean;
};

export type PortalConnectResult = {
  access_token: string;
  refresh_token?: string;
};

export type PortalStatus = {
  account?: PortalAccount | null;
  verification?: "saved" | "temporary" | "reconnect";
  connected?: boolean;
  portal_user_id?: string;
  adapter?: string;
  automated?: boolean;
  message?: string;
  sync_status?: string;
};

export type PortalSyncCaptchaInput = {
  consent: boolean;
  captcha_answer: string;
  captcha_nonce: string;
};

export type PortalSyncCaptchaResult = {
  automated?: boolean;
  sync_status?: string;
  message?: string;
  scraped_count?: number;
};

export type PortalImportInput = { type: string; data: string };

export type PortalImportResult = {
  snapshot_id?: string;
  parsed_count?: number;
  preview?: unknown;
};

export type PortalSnapshotResponse = {
  account: PortalAccount | null;
  snapshots: PortalSnapshot[];
  credential_health?: string;
  diff_summary?: string;
};

// ── Error type ───────────────────────────────────────────────────────────────

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

// ── Campus Gear session (never CUIMS credentials) ─────────────────────────────

type TokenStore = "sessionStorage" | "localStorage";

function readToken(store: TokenStore): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window[store].getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return readToken("sessionStorage") ?? readToken("localStorage");
}

export function isPersistentSession(): boolean {
  return !readToken("sessionStorage") && !!readToken("localStorage");
}

export function setToken(token: string, persistent: boolean): void {
  if (typeof window === "undefined") return;
  clearToken();
  try {
    window[persistent ? "localStorage" : "sessionStorage"].setItem(TOKEN_KEY, token);
  } catch {
    throw new ApiError(0, "Allow browser storage to sign in to Campus Gear.");
  }
}

export function clearToken(): void {
  if (typeof window === "undefined") return;
  for (const store of ["sessionStorage", "localStorage"] as const) {
    try {
      window[store].removeItem(TOKEN_KEY);
    } catch {
      // One storage area may be blocked independently of the other.
    }
  }
}

// ── Core request helper ──────────────────────────────────────────────────────

type RequestOptions = {
  method?: string;
  body?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, token, headers, timeoutMs } = options;
  // Explicit null means anonymous, even if another tab has just signed in.
  const authToken = token === undefined ? getToken() : token;
  const controller = timeoutMs ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;

  let res: Response;
  let data: unknown;
  try {
    res = await fetch(`${apiBase}${path}`, {
      method,
      cache: "no-store",
      signal: controller?.signal,
      headers: {
        "Content-Type": "application/json",
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    data = await res.json().catch((error) => {
      if (controller?.signal.aborted) throw error;
      return null;
    });
  } catch {
    if (controller?.signal.aborted) {
      throw new ApiError(0, "Upload timed out. Check your courses before retrying.");
    }
    throw new ApiError(
      0,
      `Can't reach the Campus Gear server right now. Check your connection and try again.`
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!res.ok) {
    const message =
      isRecord(data) && typeof data.error === "string" && data.error.length > 0
        ? data.error
        : isRecord(data) && typeof data.detail === "string" && data.detail.length > 0
          ? data.detail
          : `Request failed (${res.status})`;
    throw new ApiError(res.status, message);
  }

  return data as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Auth (unified CUIMS portal sign-in) ──────────────────────────────────────

const BRIDGE_EMAIL_DOMAIN = "cuims.campusgear.local";

/** Lower-cased CUIMS user id used for comparisons (strips the bridge email domain). */
export function normalizePortalId(value: string): string {
  return value.trim().toLowerCase().replace(/@cuims\.campusgear\.local$/, "");
}

/** Human-friendly CUIMS user id for display (preserves the case the student typed). */
export function displayPortalId(value: string): string {
  return value.trim().replace(/@cuims\.campusgear\.local$/i, "");
}

export async function portalConnect(input: PortalConnectInput): Promise<PortalConnectResult> {
  if (input.consent !== true) throw new ApiError(403, "Portal consent is required.");
  const body: PortalConnectInput = {
    portal_user_id: input.portal_user_id.trim(),
    password: input.password,
    consent: input.consent,
    stay_logged_in: input.stay_logged_in === true,
  };

  const existing = getToken();
  if (existing) {
    let current: User | undefined;
    try {
      current = await me(existing);
    } catch (err) {
      if (!(err instanceof ApiError && (err.status === 401 || err.status === 403))) throw err;
    }
    if (current && normalizePortalId(current.portal_user_id) === normalizePortalId(body.portal_user_id)) {
      return linkPortalAccount(existing, body);
    }
    clearToken();
  }

  try {
    const direct = await apiRequest<PortalConnectResult>("/portal/connect", {
      method: "POST", token: null, body,
    });
    if (typeof direct?.access_token !== "string" || !direct.access_token) {
      throw new ApiError(502, "The portal did not return a Campus Gear session.");
    }
    return direct;
  } catch (err) {
    // Only the legacy API requires a separate app sign-in before linking.
    if (err instanceof ApiError && err.status === 401 &&
        /^Missing or invalid Authorization token\.?$/i.test(err.message)) {
      return portalConnectViaAuth(body);
    }
    throw err;
  }
}

async function linkPortalAccount(token: string, body: PortalConnectInput): Promise<PortalConnectResult> {
  // The link's `synced` flag describes retention, not successful CUIMS verification.
  const result = await apiRequest<{ portal_account_id: string; synced: boolean }>("/portal/connect", {
    method: "POST", token, body,
  });
  if (typeof result?.portal_account_id !== "string" || !result.portal_account_id.trim() || typeof result.synced !== "boolean") {
    throw new ApiError(502, "CUIMS linking was not confirmed.");
  }
  return { access_token: token };
}

async function portalConnectViaAuth(input: PortalConnectInput): Promise<PortalConnectResult> {
  const { portal_user_id, password } = input;
  const email = `${portal_user_id.toLowerCase()}@${BRIDGE_EMAIL_DOMAIN}`;
  const session = await apiRequest<PortalConnectResult>("/auth/login", {
    method: "POST", token: null, body: { email, password },
  });
  if (typeof session?.access_token !== "string" || !session.access_token.trim()) {
    throw new ApiError(502, "Sign-in did not return a Campus Gear session.");
  }
  return linkPortalAccount(session.access_token, input);
}

export async function me(token: string): Promise<User> {
  const data = await apiRequest<Record<string, unknown>>("/auth/me", { token });
  // The server's /auth/me shape may vary (portal_user_id, name or email).
  // `name` is what the CUIMS bridge stored the student's user id as.
  const portalUserId =
    (typeof data.portal_user_id === "string" && data.portal_user_id) ||
    (typeof data.name === "string" && data.name) ||
    (typeof data.email === "string" && data.email) ||
    "";
  return {
    id: typeof data.id === "string" ? data.id.trim() : "",
    portal_user_id: portalUserId,
    name: typeof data.name === "string" ? data.name : undefined,
    email: typeof data.email === "string" ? data.email : undefined,
    full_name: typeof data.full_name === "string" ? data.full_name : undefined,
    avatar_url: typeof data.avatar_url === "string" ? data.avatar_url : undefined,
  };
}

export function logout(): void {
  clearToken();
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
  return apiRequest<StudentProfileResponse>("/profile", { token });
}
export function saveProfile(token: string, input: StudentProfileInput) {
  return apiRequest<StudentProfileResponse>("/profile", { method: "POST", token, body: input });
}

// ── Portal ───────────────────────────────────────────────────────────────────

export async function portalDisconnect(token: string) {
  const result = await apiRequest<{ cleared: boolean }>("/portal/disconnect", {
    method: "POST",
    token,
  });
  if (result?.cleared !== true) throw new ApiError(502, "CUIMS credential removal was not confirmed.");
  return result;
}

export function portalStatus(token: string) {
  return apiRequest<PortalStatus>("/portal/status", { token });
}

export async function portalCaptcha(token: string): Promise<CaptchaImage> {
  const data = await apiRequest<Record<string, unknown>>("/portal/captcha", { token });
  const image =
    (typeof data.image === "string" && data.image) ||
    (typeof data.captcha_image === "string" && data.captcha_image) ||
    "";
  const nonce =
    (typeof data.nonce === "string" && data.nonce) ||
    (typeof data.captcha_nonce === "string" && data.captcha_nonce) ||
    "";
  if (!image || !nonce) {
    throw new ApiError(500, "The CAPTCHA image didn't load. Try again.");
  }
  return { image, nonce };
}

export async function portalSyncCaptcha(input: PortalSyncCaptchaInput, token: string) {
  const { captcha_nonce, captcha_answer, consent } = input;
  if (consent !== true) throw new ApiError(403, "Portal consent is required.");
  return apiRequest<PortalSyncCaptchaResult>("/portal/sync-captcha", {
    method: "POST",
    token,
    body: { captcha_nonce, captcha_answer, consent },
  });
}

export function portalSyncSucceeded(result: PortalSyncCaptchaResult): boolean {
  // Older responses may omit sync_status. Never override an explicit status.
  if (result?.sync_status === undefined) return result?.automated === true;
  return ["synced", "success", "ok"].includes(result.sync_status?.toLowerCase());
}

export function portalSync(
  token: string,
  input: { portal_name?: string; portal_user_id?: string; snapshot_type?: string; payload?: unknown } = {}
) {
  return apiRequest<{ snapshot_id?: string; sync_status?: string }>("/portal/sync", {
    method: "POST",
    token,
    body: input,
  });
}

export function portalAttemptSync(token: string) {
  return apiRequest<PortalStatus>("/portal/attempt-sync", {
    method: "POST",
    token,
    body: {},
  });
}

export function portalImport(input: PortalImportInput, token?: string) {
  return apiRequest<PortalImportResult>("/portal/import", {
    method: "POST",
    token,
    body: { snapshot_type: input.type, raw_text: input.data },
  });
}

export async function getPortalSnapshot(token: string): Promise<PortalSnapshotResponse> {
  const data = await apiRequest<Record<string, unknown>>("/portal/snapshot", { token });

  let account: PortalAccount | null = null;
  if (isRecord(data.account)) {
    const a = data.account;
    account = {
      portal_name: String(a.portal_name ?? a.adapter ?? "CUIMS"),
      portal_user_id: String(a.portal_user_id ?? ""),
      sync_status: String(a.sync_status ?? "not_synced"),
      last_sync_at: typeof a.last_sync_at === "string" ? a.last_sync_at : null,
    };
  }

  const rawSnapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
  const snapshots: PortalSnapshot[] = rawSnapshots.filter(isRecord).map((s) => ({
    id: String(s.id ?? ""),
    type: String(s.type ?? s.snapshot_type ?? ""),
    payload: isRecord(s.payload) ? s.payload : null,
    field_a: typeof s.field_a === "string" ? s.field_a : "",
    field_b: typeof s.field_b === "string" ? s.field_b : null,
    note: typeof s.note === "string" ? s.note : null,
    created_at: String(s.created_at ?? s.captured_at ?? ""),
  }));

  return {
    account,
    snapshots,
    credential_health: typeof data.credential_health === "string" ? data.credential_health : undefined,
    diff_summary: typeof data.diff_summary === "string" ? data.diff_summary : undefined,
  };
}

// ── Gear modules (mirrors apps/app/lib/api.ts) ───────────────────────────────

// PYQ Oracle
export type PyqCourseSummary = { id: string; name: string; code: string; papers: number; questions: number };
export type PyqPaper = { id: string; title: string; year: number; exam_type: string; total_marks: number; question_count: number };
export type PyqQuestion = { id: string; question_text: string; marks: number; year_seen: number; topic_name: string; out_of_syllabus?: boolean };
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
export type PyqUploadResult = { course_id: string; paper_id: string; questions_added: number; topics_created: number };
export type PyqSyllabusResult = { course_id: string; syllabus_id: string; topics_created: number };
export type PyqBatchFailure = {
  index: number; // Zero-based position in the submitted papers, not the saved papers.
  file_name: string;
  reason: "no_content" | "timeout" | "provider_unavailable";
};
export type PyqBatchResult = PyqSyllabusResult & {
  papers_created: number;
  questions_added: number;
  failures?: PyqBatchFailure[];
};

export type BatchPaperInput = {
  file_name: string;
  content_type?: string;
  data_base64: string;
  title?: string;
  year?: number;
  exam_type?: string;
};

// The 52-second worker budget excludes transfer, database writes and response time.
const PYQ_FILE_TIMEOUT_MS = 120_000;

export function uploadPyqBatch(
  token: string,
  input: {
    course_name: string;
    course_code?: string;
    papers: BatchPaperInput[];
    year?: number;
    exam_type?: string;
    syllabus_file_name: string;
    syllabus_content_type?: string;
    syllabus_data_base64: string;
  },
) {
  return apiRequest<PyqBatchResult>("/pyq/batch-upload", {
    method: "POST",
    token,
    body: input,
    timeoutMs: PYQ_FILE_TIMEOUT_MS,
  });
}

export function listPyqCourses(token: string) {
  return apiRequest<{ courses: PyqCourseSummary[] }>("/pyq", { token });
}
export function getPyqCourse(token: string, courseId: string) {
  return apiRequest<PyqCourseDetail>(`/pyq/${courseId}`, { token });
}
export function uploadPyq(token: string, input: PyqUploadInput) {
  return apiRequest<PyqUploadResult>("/pyq/upload", { method: "POST", token, body: input });
}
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
  return apiRequest<PyqUploadResult>("/pyq/upload-file", {
    method: "POST", token, body: input, timeoutMs: PYQ_FILE_TIMEOUT_MS,
  });
}
export function uploadPyqSyllabus(
  token: string,
  input: { course_name: string; course_code?: string; topics: { name: string; unit_order?: number }[] },
) {
  return apiRequest<PyqSyllabusResult>("/pyq/syllabus", { method: "POST", token, body: input });
}
export function uploadPyqSyllabusFile(
  token: string,
  input: { course_name: string; course_code?: string; file_name: string; content_type?: string; data_base64: string },
) {
  return apiRequest<PyqSyllabusResult>("/pyq/syllabus-file", {
    method: "POST", token, body: input, timeoutMs: PYQ_FILE_TIMEOUT_MS,
  });
}

// GapMap
export type GapTopicMark = { topic_name: string; marks: number; max_marks: number };
export type GapWeakTopic = {
  topic_id: string;
  topic_name: string;
  marks_pct: number;
  weightage_score: number;
  pyq_count: number;
  priority: number;
};
export type GapStrongTopic = { topic_id: string; topic_name: string; marks_pct: number; weightage_score: number };
export type GapFixStep = { topic_id: string; topic_name: string; action: string; estimated_hours: number; order: number };
export type GapCategorySummary = {
  category: string;
  avg_pct: number;
  subject_count: number;
  weak_count: number;
  status: "weak" | "watch" | "strong" | string;
};
export type GapSemesterSummary = {
  semester: number;
  avg_pct: number;
  subject_count: number;
  weak_count: number;
};
export type GapReport = {
  report_id: string;
  course_id: string;
  course_name: string;
  weak_topics: GapWeakTopic[];
  strong_topics: GapStrongTopic[];
  overall_coverage_pct: number;
  fix_plan: GapFixStep[];
  categories?: GapCategorySummary[];
  semesters?: GapSemesterSummary[];
};

export function submitGapMarks(token: string, courseId: string, topics: GapTopicMark[]) {
  return apiRequest<GapReport>("/gap/marks", {
    method: "POST",
    token,
    body: { course_id: courseId, topics },
  });
}
export function getGapReport(token: string, courseId?: string) {
  const query = courseId ? `?course_id=${encodeURIComponent(courseId)}` : "";
  return apiRequest<GapReport>(`/gap/report${query}`, { token });
}
export function gapFromPortal(token: string) {
  return apiRequest<GapReport>("/gap/from-portal", { method: "POST", token, body: {} });
}

// Streak
export type StreakPerk = {
  id: string;
  title: string;
  description: string;
  level_required: number;
  xp_reward: number;
  claimed: boolean;
};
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
  perks?: StreakPerk[];
  /** "YYYY-MM-DD" check-in days recorded for the activity calendar. */
  checkin_dates?: string[];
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
  perk: StreakPerk | null;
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
  return apiRequest<StreakStatus>("/streak", { token });
}
export function streakCheckin(token: string) {
  return apiRequest<StreakCheckinResult>("/streak/checkin", { method: "POST", token, body: {} });
}
export function claimStreakPerk(token: string, perkId: string) {
  return apiRequest<ClaimPerkResult>(`/streak/perks/${encodeURIComponent(perkId)}`, {
    method: "POST",
    token,
    body: {},
  });
}
export function buyStreakFreeze(token: string) {
  return apiRequest<BuyFreezeResult>("/streak/freeze", { method: "POST", token, body: {} });
}

// VivaBot
export type GradeCriterionScore = { name: string; points_awarded: number; max_points: number; feedback: string };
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
export type VivaSessionSummary = { id: string; topic_name: string; mode: string; score: number; letter_grade: string; created_at: string };
export type VivaStartInput = { course_id?: string; topic_name?: string; mode?: string; count?: number; difficulty?: "easy" | "moderate" | "hard" };

export function startVivaSession(token: string, input: VivaStartInput) {
  return apiRequest<VivaStartResult>("/viva/session", { method: "POST", token, body: input });
}
export function gradeViva(token: string, sessionId: string, answers: string[]) {
  return apiRequest<VivaGradeResult>("/viva/grade", {
    method: "POST",
    token,
    body: { session_id: sessionId, answers },
  });
}
export function listVivaSessions(token: string) {
  return apiRequest<{ sessions: VivaSessionSummary[] }>("/viva/sessions", { token });
}

// ToastTech
export type ToastRecordInput = { title?: string; duration_seconds: number; transcript: string };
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
  return apiRequest<ToastRecordResult>("/toast/record", { method: "POST", token, body: input });
}
export function getToastMetrics(token: string) {
  return apiRequest<ToastMetrics>("/toast/metrics", { token });
}

// ShellQuest
export type QuestDto = {
  id: string;
  title: string;
  description: string;
  prompt: string;
  hint: string;
  xp_reward: number;
  level: number;
  difficulty?: string;
  recommended?: boolean;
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
  mastery?: string;
  next_difficulty?: string;
  quests: QuestDto[];
};
export type QuestsOverview = { tracks: QuestTrack[]; total_xp: number; completed_total: number; quests_total: number };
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
  return apiRequest<QuestsOverview>("/quests", { token });
}
export function completeQuest(token: string, questId: string, answer: string) {
  return apiRequest<QuestCompleteResult>("/quest/complete", {
    method: "POST",
    token,
    body: { quest_id: questId, answer },
  });
}

// Opportunity Radar
export type OppProfile = { branch: string; year: number; semester: number; cgpa: number };
export type OpportunityDto = {
  id: string;
  title: string;
  description: string;
  opportunity_type: string;
  source_url: string;
  deadline: string;
  min_cgpa: number;
  /** Comma-separated branch codes, or "ALL". */
  eligible_branches: string;
  /** Comma-separated year numbers, e.g. "2,3,4". */
  eligible_years: string;
  match_score: number;
  eligible: boolean;
  saved: boolean;
  /** Days until the deadline; null when the deadline is unknown/unparsable. */
  days_left: number | null;
};
export type OpportunitiesResponse = {
  profile: OppProfile;
  opportunities: OpportunityDto[];
  live_refreshed?: number;
  live_sources_ok?: string[];
};

export function getOpportunities(token: string, opts?: { type?: string; refresh?: boolean }) {
  const params = new URLSearchParams();
  if (opts?.type && opts.type !== "all") params.set("type", opts.type);
  if (opts?.refresh) params.set("refresh", "true");
  const qs = params.toString();
  return apiRequest<OpportunitiesResponse>(`/opportunities${qs ? `?${qs}` : ""}`, { token });
}
export function applyOpportunity(token: string, opportunityId: string, saved?: boolean) {
  return apiRequest<{ saved: boolean; opportunity_id: string; title: string }>("/opportunities/apply", {
    method: "POST",
    token,
    body: saved === undefined ? { opportunity_id: opportunityId } : { opportunity_id: opportunityId, saved },
  });
}

// StudentPass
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
export type PassListResponse = { passes: PassDto[]; total: number; claimed_count: number; generated: boolean };

export function getPass(token: string) {
  return apiRequest<PassListResponse>("/pass", { token });
}
export function generatePass(token: string) {
  return apiRequest<PassListResponse>("/pass/generate", { method: "POST", token, body: {} });
}
export function claimPass(token: string, passId: string) {
  return apiRequest<{ pass: PassDto }>("/pass/claim", {
    method: "POST",
    token,
    body: { pass_id: passId },
  });
}

// FirstResume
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
export type ResumeSummary = { id: string; title: string; version: number; ats_score: number; created_at: string };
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
  return apiRequest<ResumeAutofill>("/resume/autofill", { token });
}
export function generateResume(token: string, input: ResumeGenerateInput = {}) {
  return apiRequest<{ resume: ResumeDto }>("/resume/generate", { method: "POST", token, body: input });
}
export function listResumes(token: string) {
  return apiRequest<{ resumes: ResumeSummary[] }>("/resumes", { token });
}
export function getResume(token: string, resumeId: string) {
  return apiRequest<{ resume: ResumeDto }>(`/resume/${resumeId}`, { token });
}

// GigStart
export type GigProfile = {
  id: string;
  skill: string;
  packages: string[];
  pricing: string;
  is_bookmarked?: boolean;
  created_at: string;
};
export type GigIdea = { title: string; category: string; price_range: string; first_steps: string[]; platforms: string[] };
export type GigProfileInput = { skill: string; packages?: string[]; pricing?: string };
export type GigEstimateInput = { hours: number; level?: string; rush?: boolean };
export type GigEstimateResult = { low_inr: number; mid_inr: number; high_inr: number; note: string };

export function getGigs(token: string, opts?: { category?: string; q?: string; shuffle?: boolean }) {
  const params = new URLSearchParams();
  if (opts?.category && opts.category !== "all") params.set("category", opts.category);
  if (opts?.q?.trim()) params.set("q", opts.q.trim());
  if (opts?.shuffle) params.set("shuffle", "true");
  const qs = params.toString();
  return apiRequest<{ profiles: GigProfile[]; ideas: GigIdea[] }>(`/gigs${qs ? `?${qs}` : ""}`, { token });
}
export function createGigProfile(token: string, input: GigProfileInput) {
  return apiRequest<{ profile: GigProfile }>("/gig/profile", { method: "POST", token, body: input });
}
export function estimateGigRate(token: string, input: GigEstimateInput) {
  return apiRequest<GigEstimateResult>("/gig/estimate", { method: "POST", token, body: input });
}
export function toggleGigBookmark(token: string, profileId: string) {
  return apiRequest<{ profile_id: string; is_bookmarked: boolean }>("/gig/bookmark", {
    method: "POST",
    token,
    body: { profile_id: profileId },
  });
}

// BuildSprint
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
  /** beginner | intermediate | experienced | hacker */
  level: string;
  category: string;
  skills?: string[];
  resource_url?: string;
};
export type SprintLogInput = { sprint_id: string; note?: string; project_url?: string };

export function getSprints(token: string) {
  return apiRequest<{ sprints: SprintDto[]; challenges: SprintChallenge[] }>("/sprints", { token });
}
export function joinSprint(token: string, input: { challenge_name: string; total_days?: number }) {
  return apiRequest<{ sprint: SprintDto }>("/sprint/join", { method: "POST", token, body: input });
}
export function logSprintDay(token: string, input: SprintLogInput) {
  return apiRequest<{
    sprint: SprintDto;
    day_logged: number;
    just_completed: boolean;
    proof_hash?: string;
    feedback?: string;
  }>("/sprint/day", {
    method: "POST",
    token,
    body: input,
  });
}

// CampusMap
export type CampusBuilding = {
  id: string;
  name: string;
  category: string;
  description: string;
  lat: number;
  lng: number;
  tips: string[];
};
export type CampusBuildingsResponse = { campus: string; center: { lat: number; lng: number }; buildings: CampusBuilding[] };

export function getCampusBuildings() {
  return apiRequest<CampusBuildingsResponse>("/campus/buildings");
}

// Campus Guessr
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
export type GuessrRoundResponse = { photo: GuessrPhoto | null; result: GuessrResult | null };
export type GuessrLeaderboardEntry = { user_id: string; name: string; total_score: number; rounds: number; best_score: number };
export type GuessrMeStats = { total_score: number; rounds: number; best_score: number; rank: number | null };

export function playGuessrRound(token: string, input: { photo_id?: string; guess_lat?: number; guess_lng?: number } = {}) {
  return apiRequest<GuessrRoundResponse>("/guessr/round", { method: "POST", token, body: input });
}
export function getGuessrLeaderboard(token: string) {
  return apiRequest<{ leaderboard: GuessrLeaderboardEntry[]; me: GuessrMeStats }>("/guessr/leaderboard", { token });
}

// CampusCal
export type CalEvent = {
  id: string;
  club_name: string;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string | null;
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
  return apiRequest<{ events: CalEvent[] }>("/cal/events");
}
export function getCalExportUrl() {
  return `${apiBase}/cal/export.ics`;
}
export function createCalEvent(token: string, input: CalEventInput) {
  return apiRequest<{ event: CalEvent }>("/cal/events", { method: "POST", token, body: input });
}

// Share links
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
  | "cal_card"
  | "portal_card";

export type ShareInput = { share_type: ShareType; ref_id: string; owner_id: string };
export type ShareResult = { slug: string; url?: string };

const ownerReferencedShares = new Set<ShareType>([
  "cal_card", "campus_map", "guessr_challenge", "opp_list", "pass_card", "portal_card", "quest_card", "streak_card",
]);

export async function createShare(input: ShareInput) {
  const token = getToken();
  const { share_type } = input;
  const ref = input.ref_id.trim();
  if (!ref && !ownerReferencedShares.has(share_type)) {
    throw new ApiError(400, "Choose an item to share first.");
  }
  let owner = input.owner_id.trim();
  if (!owner) {
    if (!token) throw new ApiError(401, "Sign in before sharing.");
    owner = (await me(token)).id;
  }
  if (!owner || owner.includes("@")) throw new ApiError(502, "Could not confirm your Campus Gear account ID.");
  return apiRequest<ShareResult>("/share", {
    method: "POST", token, body: { share_type, ref_id: ref || owner, owner_id: owner },
  });
}

/** Public share URL on this site for a share slug. */
export function shareLink(slug: string): string {
  if (typeof window === "undefined") return `/s/${slug}`;
  return `${window.location.origin}/s/${slug}`;
}
