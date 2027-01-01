// Portal Feeder: user-guided CUIMS verification and manual snapshots.
import { useEffect, useRef, useState } from "react";
import { ScrollView, View, Image } from "react-native";
import { useRouter } from "expo-router";
import {
  CampusGearScreen,
  CampusGearCard,
  CampusGearText,
  CampusGearButton,
  CampusGearInput,
  CampusGearCheckboxRow,
  CampusGearEmptyState,
  CampusGearLoadingState,
  useTheme,
} from "../components/design-system";
import { useAuth } from "../../lib/auth";
import { usePortalForm } from "../../lib/usePortalForm";
import {
  portalSync,
  getPortalSnapshot,
  portalConnectLegacy as portalConnect,
  portalStatus,
  portalAttemptSync,
  portalImport,
  portalCaptcha,
  portalSyncCaptcha,
  type CaptchaResponse,
} from "../../lib/api";

type SnapshotType = "attendance" | "marks" | "timetable" | "results";
type PortalData = Awaited<ReturnType<typeof getPortalSnapshot>>;
type Action = "connect" | "disconnect" | "status" | "import" | "save" | "fetch" | "sync";
type Challenge = CaptchaResponse & {
  version: number;
  portalUserId: string;
  temporary: boolean;
};

const SNAPSHOT_TYPES: { id: SnapshotType; label: string }[] = [
  { id: "attendance", label: "Attendance" },
  { id: "marks", label: "Marks" },
  { id: "timetable", label: "Timetable" },
  { id: "results", label: "Results" },
];

const TYPE_LABELS: Record<string, string> = {
  attendance: "Attendance",
  marks: "Marks",
  timetable: "Timetable",
  results: "Results",
};

const TYPE_PLACEHOLDERS: Record<string, { a: string; b: string }> = {
  attendance: { a: "Subject — e.g. Data Structures", b: "Attendance % — e.g. 82.5" },
  marks: { a: "Course — e.g. DBMS", b: "Marks scored — e.g. 38" },
  timetable: { a: "Day — e.g. Monday", b: "Classes & rooms for the day" },
  results: { a: "Semester — e.g. Semester 3", b: "SGPA, credits, remarks" },
};

export default function PortalFeederScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready, portalLink, setPortalLink, portalDisconnect } = useAuth();

  const [data, setData] = useState<PortalData>({ account: null, snapshots: [] });
  const { account, snapshots, credential_health: credentialHealth, diff_summary: diffSummary } = data;
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");

  const [portalUserId, setPortalUserId] = useState("");
  const [snapshotType, setSnapshotType] = useState<SnapshotType>("attendance");
  const [fieldA, setFieldA] = useState("");
  const [fieldB, setFieldB] = useState("");
  const [note, setNote] = useState("");

  const { id: connectUserId, password, stayLoggedIn, consent, updateForm, hasCurrentConsent } =
    usePortalForm(portalLink?.mode !== "temporary");
  const [pasteText, setPasteText] = useState("");
  const [pasteType, setPasteType] = useState<SnapshotType>("marks");

  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const challengeVersion = useRef(0);
  const activeToken = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [action, setAction] = useState<Action | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);

  // A restored app session does not tell us whether CUIMS credentials were saved.
  const linkedId = account?.portal_user_id?.trim() || portalLink?.portalUserId || "";
  const unavailable = portalLink?.mode === "unavailable";
  const busy = loading || action !== null;
  const canFetch = consent && !!linkedId && !unavailable && !busy;

  // Invalidate synchronously: callbacks can run twice before React re-renders.
  function clearChallenge() {
    challengeVersion.current++;
    setChallenge(null);
    setCaptchaAnswer("");
  }

  useEffect(() => {
    clearChallenge();
  }, [token, linkedId, portalLink]);

  useEffect(() => {
    activeToken.current = ready ? token : null;
    inFlight.current = false;
    setAction(null);
    setData({ account: null, snapshots: [] });
    setLoading(true);
    setStatus("");
    setMessage("");
    setError(null);
    updateForm({ id: "", password: "", consent: false, stayLoggedIn: portalLink?.mode !== "temporary" });
    setPortalUserId("");
    setFieldA("");
    setFieldB("");
    setNote("");
    setPasteText("");
    if (!ready || !token) return;
    let cancelled = false;
    getPortalSnapshot(token)
      .then(result => { if (!cancelled) setData(result); })
      .catch(e => { if (!cancelled) setError(e?.message ?? "Failed to load portal snapshots."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    portalStatus(token)
      .then(result => { if (!cancelled) setStatus(result.message); })
      .catch(e => { if (!cancelled) setStatus(e?.message ?? "Portal status unavailable."); });
    return () => {
      cancelled = true;
      activeToken.current = null;
      challengeVersion.current++;
    };
  }, [ready, token]);

  async function refreshHistory() {
    if (activeToken.current !== token) return;
    try {
      const result = await getPortalSnapshot(token);
      if (activeToken.current === token) setData(result);
    } catch (e: any) {
      if (activeToken.current === token) setError(e?.message ?? "Could not refresh portal snapshots.");
    }
  }

  async function run(kind: Action, perform: () => Promise<void>) {
    if (!token || activeToken.current !== token || loading || inFlight.current) return;
    if ((kind === "connect" || kind === "fetch" || kind === "sync") && !hasCurrentConsent()) return;
    inFlight.current = true;
    setAction(kind);
    setError(null);
    setMessage("");
    try {
      await perform();
    } catch (e: any) {
      if (activeToken.current === token) setError(e?.message || "Could not complete the portal action.");
    } finally {
      if (activeToken.current === token) {
        inFlight.current = false;
        setAction(null);
      }
    }
  }

  const save = async () => {
    if (!token || busy) return;
    setError(null);

    let payload: Record<string, unknown>;
    if (snapshotType === "attendance") {
      const pct = parseFloat(fieldB.replace(",", "."));
      if (!fieldA.trim()) {
        setError("Enter the subject name first.");
        return;
      }
      if (!isFinite(pct) || pct < 0 || pct > 100) {
        setError("Enter attendance percentage between 0 and 100.");
        return;
      }
      payload = { subject: fieldA.trim(), attendance_pct: pct };
    } else if (snapshotType === "marks") {
      const marks = parseFloat(fieldB.replace(",", "."));
      if (!fieldA.trim()) {
        setError("Enter the course name first.");
        return;
      }
      if (!isFinite(marks) || marks < 0) {
        setError("Enter marks scored as a number (e.g. 38).");
        return;
      }
      payload = { course: fieldA.trim(), marks };
    } else if (snapshotType === "timetable") {
      if (!fieldA.trim() && !note.trim()) {
        setError("Add a day or some timetable details first.");
        return;
      }
      payload = { day: fieldA.trim(), details: note.trim() };
    } else {
      if (!fieldA.trim() && !note.trim()) {
        setError("Add a semester or some result details first.");
        return;
      }
      payload = { semester: fieldA.trim(), details: note.trim() };
    }

    return run("save", async () => {
      const id = portalUserId.trim();
      if (id && id !== linkedId) clearChallenge();
      await portalSync(token, {
        portal_name: "CUIMS",
        portal_user_id: id || undefined,
        snapshot_type: snapshotType,
        payload,
      });
      if (activeToken.current !== token) return;
      if (id && id !== linkedId) {
        setPortalLink({ portalUserId: id, mode: "unavailable" });
      }
      setFieldA("");
      setFieldB("");
      setNote("");
      await refreshHistory();
    });
  };

  const handleConnect = () => run("connect", async () => {
    const id = connectUserId.trim();
    if (!id || !password) {
      setError("Enter your CUIMS user ID and password.");
      return;
    }
    clearChallenge();
    updateForm({ password: "" });
    const result = await portalConnect(token, {
      portal_user_id: id,
      password,
      stay_logged_in: stayLoggedIn,
      consent,
    });
    if (activeToken.current !== token) return;
    // The new link supersedes the old account ID even if reloading history fails.
    setData(previous => ({ ...previous, account: null }));
    setPortalLink({ portalUserId: id, mode: result.synced ? "saved" : "temporary" });
    updateForm({ id: "" });
    setMessage(result.synced
      ? "CUIMS credentials saved. Enter a CAPTCHA to verify access."
      : "CUIMS credentials linked for one attempt. Enter a CAPTCHA within five minutes.");
    await refreshHistory();
  });

  const handleDisconnect = () => run("disconnect", async () => {
    clearChallenge();
    updateForm({ password: "" });
    await portalDisconnect();
    if (activeToken.current !== token) return;
    updateForm({ id: "", consent: false });
    setMessage("CUIMS credentials removed. Your app session and snapshots are unchanged.");
    await refreshHistory();
  });

  const handleAttemptSync = () => run("status", async () => {
    const result = await portalAttemptSync(token);
    if (activeToken.current !== token) return;
    setMessage(result.message);
    await refreshHistory();
  });

  const handleImport = () => run("import", async () => {
    if (!pasteText.trim()) {
      setError("Paste some CUIMS data first.");
      return;
    }
    await portalImport(token, { snapshot_type: pasteType, raw_text: pasteText });
    if (activeToken.current !== token) return;
    setPasteText("");
    await refreshHistory();
  });

  function captchaFailure(reason: string, temporaryConsumed = false) {
    const missingLink = /connect your CUIMS|credentials unavailable|account changed|different portal ID/i.test(reason);
    if (missingLink) setPortalLink({ portalUserId: linkedId, mode: "unavailable" });
    const next = missingLink || temporaryConsumed
      ? "Reconnect CUIMS before requesting another image."
      : "Request a fresh CAPTCHA image to try again.";
    setError(`${reason} ${next}`);
  }

  const handleFetchCaptcha = () => run("fetch", async () => {
    if (!canFetch) return;
    clearChallenge();
    const version = challengeVersion.current;
    try {
      const result = await portalCaptcha(token, { portal_name: "CUIMS" });
      if (version !== challengeVersion.current) return;
      const { captcha_image, captcha_nonce } = result ?? {};
      if (typeof captcha_image !== "string" || !/^data:image\/[\w.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(captcha_image) ||
          typeof captcha_nonce !== "string" || !captcha_nonce.trim() || captcha_nonce.length > 64) {
        throw new Error("Incomplete CAPTCHA challenge.");
      }
      setChallenge({
        captcha_image, captcha_nonce, version, portalUserId: linkedId,
        temporary: portalLink?.mode === "temporary",
      });
    } catch (e: any) {
      if (version === challengeVersion.current) captchaFailure(e?.message || "Could not fetch CAPTCHA image.");
    }
  });

  const handleSyncCaptcha = () => run("sync", async () => {
    const answer = captchaAnswer.trim();
    if (!consent || !answer || !challenge || challenge.version !== challengeVersion.current) return;
    // Submission consumes the nonce and any one-use credentials, even if the reply is lost.
    clearChallenge();
    if (challenge.temporary) setPortalLink({ portalUserId: challenge.portalUserId, mode: "unavailable" });
    try {
      const result = await portalSyncCaptcha(token, {
        portal_user_id: challenge.portalUserId,
        captcha_nonce: challenge.captcha_nonce,
        captcha_answer: answer,
        consent,
      });
      if (activeToken.current !== token) return;
      if (result?.automated !== true || result.sync_status !== "synced") {
        captchaFailure(result?.message || "CUIMS login failed.", challenge.temporary);
        return;
      }
      setMessage(result.message || "CUIMS sync complete.");
      await refreshHistory();
    } catch (e: any) {
      if (activeToken.current === token) captchaFailure(e?.message || "CAPTCHA sync failed.", challenge.temporary);
    }
  });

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
              title="Portal Feeder"
              subtitle="Sign in to connect CUIMS credentials and record manual snapshots."
              icon="🔄"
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
          Portal Feeder
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Manual sync from your college portal — record what matters and Idk keeps the history.
        </CampusGearText>

        {message ? (
          <CampusGearText size={14} accessibilityLiveRegion="polite" style={{ marginBottom: 12 }}>{message}</CampusGearText>
        ) : null}
        {error && (
          <CampusGearText size={14} accessibilityLiveRegion="polite" style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {/* ── Connect credentials ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Connect CUIMS credentials</CampusGearText>
          <CampusGearText size={13} color="muted" style={{ marginBottom: 10 }}>
            Connect to change your CUIMS credentials. Removing them keeps your app session and saved snapshots.
          </CampusGearText>
          <CampusGearInput
            value={connectUserId}
            onChangeText={id => { clearChallenge(); updateForm({ id }); }}
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="CUIMS user ID — e.g. 22BCS12345"
            style={{ marginBottom: 8 }}
          />
          <CampusGearInput
            value={password}
            onChangeText={password => updateForm({ password })}
            placeholder="CUIMS password"
            secureTextEntry
            editable={!busy}
            autoComplete="off"
            style={{ marginBottom: 8 }}
          />
          <CampusGearCheckboxRow
            checked={stayLoggedIn}
            onToggle={() => !busy && updateForm({ stayLoggedIn: !stayLoggedIn })}
            label="Remember CUIMS credentials"
            style={{ marginBottom: 4 }}
          />
          <CampusGearText size={13} color="muted" style={{ marginBottom: 8 }}>
            {stayLoggedIn
              ? "Connecting saves encrypted credentials on the server for future logins."
              : "Connecting removes saved credentials and allows one login attempt within five minutes."}
          </CampusGearText>
          <CampusGearCheckboxRow
            checked={consent}
            onToggle={() => {
              if (consent) clearChallenge();
              updateForm({ consent: !consent });
            }}
            label="I consent to using CUIMS for sync and to the selected retention when I connect."
            style={{ marginBottom: 10 }}
          />
          <CampusGearButton
            title="Connect"
            loading={action === "connect"}
            loadingTitle="Connecting…"
            onPress={handleConnect}
            disabled={busy || !consent}
            style={{ marginBottom: 8 }}
          />
          <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
            <CampusGearButton title="Check sync" onPress={handleAttemptSync} disabled={busy} variant="outline" style={{ flex: 1 }} />
            <CampusGearButton title="Remove credentials" onPress={handleDisconnect} disabled={busy || (!account && !portalLink)} variant="ghost" style={{ flex: 1 }} />
          </View>
        </CampusGearCard>

        {/* ── Why manual ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 6 }}>Why manual paste?</CampusGearText>
          <CampusGearText size={14} color="muted">
            {status || "CUIMS login requires a CAPTCHA."} You can also save attendance, marks, timetables or results without linking credentials.
          </CampusGearText>
        </CampusGearCard>

        {/* ── Manual CAPTCHA sync ── */}
        <CampusGearCard featured style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 6 }}>
            Sync with CUIMS
          </CampusGearText>
          <CampusGearText size={13} color="muted" style={{ marginBottom: 10 }}>
            {linkedId ? `Linked ID: ${linkedId}. ` : ""}Enter the code yourself. Each image works for one submission only.
          </CampusGearText>

          <View style={{ flexDirection: "row", gap: 8, marginBottom: 10 }}>
            <CampusGearButton
              title="Get CAPTCHA image"
              loading={action === "fetch"}
              loadingTitle="Fetching…"
              onPress={handleFetchCaptcha}
              disabled={!canFetch}
              variant="outline"
              style={{ flex: 1 }}
            />
            <CampusGearButton
              title="Refresh"
              onPress={handleFetchCaptcha}
              disabled={!canFetch || !challenge}
              variant="ghost"
            />
          </View>

          {challenge ? (
            <>
              <View
                style={{
                  alignItems: "center",
                  borderWidth: 2,
                  borderColor: theme.ink,
                  borderRadius: 10,
                  padding: 4,
                  marginBottom: 8,
                }}
              >
                <View
                  style={{
                    alignItems: "center",
                    borderWidth: 1,
                    borderColor: theme.border,
                    borderRadius: 6,
                    padding: 8,
                    backgroundColor: "#FFFFFF",
                    width: "100%",
                  }}
                >
                  <Image
                    source={{ uri: challenge.captcha_image }}
                    style={{ width: 150, height: 60 }}
                    accessibilityLabel="CAPTCHA challenge image"
                  />
                </View>
              </View>
              <CampusGearInput
                value={captchaAnswer}
                onChangeText={setCaptchaAnswer}
                placeholder="Enter the CAPTCHA code"
                autoCorrect={false}
                autoCapitalize="none"
                autoComplete="off"
                maxLength={64}
                style={{ marginBottom: 8 }}
              />
              <CampusGearButton
                title="Sync via CAPTCHA"
                onPress={handleSyncCaptcha}
                disabled={!canFetch || !captchaAnswer.trim()}
                style={{ marginTop: 4 }}
              />
            </>
          ) : (
            <CampusGearText size={13} color="muted" style={{ marginBottom: 8 }}>
              {action === "sync" ? "Syncing…"
                : unavailable || !linkedId ? "Reconnect CUIMS to request an image."
                : !consent ? "Confirm consent above to request an image."
                : "Tap Get CAPTCHA image to start."}
            </CampusGearText>
          )}
        </CampusGearCard>

        {/* ── Phase H: Paste import ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Paste CUIMS data</CampusGearText>
          <CampusGearText size={13} color="muted" style={{ marginBottom: 8 }}>
            Paste copied text from CUIMS (tab/pipe/comma separated). Works best with marks/attendance tables.
          </CampusGearText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }}>
            {SNAPSHOT_TYPES.map((t) => (
              <CampusGearButton
                key={t.id}
                title={t.label}
                variant={pasteType === t.id ? "primary" : "outline"}
                onPress={() => setPasteType(t.id)}
                style={{ marginRight: 8 }}
              />
            ))}
          </ScrollView>
          <CampusGearInput
            value={pasteText}
            onChangeText={setPasteText}
            placeholder="Paste CUIMS table rows here…"
            multiline
            style={{ minHeight: 90, marginBottom: 8 }}
          />
          <CampusGearButton title={action === "import" ? "Importing…" : "Import"} onPress={handleImport} disabled={busy} style={{ marginTop: 4 }} />
        </CampusGearCard>

        {/* ── Portal account ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Portal account</CampusGearText>
          {account ? (
            <>
              <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
                <CampusGearText size={14} color="muted">Portal</CampusGearText>
                <CampusGearText size={14} weight="600">{account.portal_name}</CampusGearText>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                <CampusGearText size={14} color="muted">Portal ID</CampusGearText>
                <CampusGearText size={14} weight="600">{account.portal_user_id || "—"}</CampusGearText>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                <CampusGearText size={14} color="muted">Sync mode</CampusGearText>
                <CampusGearText size={14} weight="600">{account.sync_status}</CampusGearText>
              </View>
              <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                <CampusGearText size={14} color="muted">Last sync</CampusGearText>
                <CampusGearText size={14} weight="600">{account.last_sync_at ?? "—"}</CampusGearText>
              </View>
              {credentialHealth ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <CampusGearText size={14} color="muted">Credential health</CampusGearText>
                  <CampusGearText
                    size={14}
                    weight="600"
                    style={{
                      color:
                        credentialHealth === "healthy"
                          ? theme.success
                          : credentialHealth === "stale"
                          ? theme.warning
                          : theme.error,
                    }}
                  >
                    {credentialHealth}
                  </CampusGearText>
                </View>
              ) : null}
              {diffSummary ? (
                <CampusGearText size={13} color="muted" style={{ marginTop: 6 }}>
                  {diffSummary}
                </CampusGearText>
              ) : null}
              <CampusGearText size={12} color="muted" style={{ marginTop: 6 }}>
                Sync with a CAPTCHA or paste updated data to keep GapMap and Opportunity Radar current.
              </CampusGearText>
            </>
          ) : (
            <CampusGearText size={14} color="muted">
              Not connected yet — add your CUIMS credentials above.
            </CampusGearText>
          )}
        </CampusGearCard>

        {/* ── New snapshot ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>New snapshot</CampusGearText>
          <CampusGearInput
            value={portalUserId}
            onChangeText={id => { clearChallenge(); setPortalUserId(id); }}
            editable={!busy}
            autoCapitalize="none"
            placeholder="Portal user ID (optional) — e.g. 22BCS12345"
          />
          {portalUserId.trim() && linkedId && portalUserId.trim() !== linkedId ? (
            <CampusGearText size={13} color="muted">Saving a different ID can remove your linked credentials.</CampusGearText>
          ) : null}

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 10 }}>
            {SNAPSHOT_TYPES.map((t) => (
              <CampusGearButton
                key={t.id}
                title={t.label}
                variant={snapshotType === t.id ? "primary" : "outline"}
                onPress={() => {
                  setSnapshotType(t.id);
                  setFieldA("");
                  setFieldB("");
                  setNote("");
                }}
                style={{ marginRight: 8 }}
              />
            ))}
          </ScrollView>

          {snapshotType === "attendance" && (
            <>
              <CampusGearInput
                value={fieldA}
                onChangeText={setFieldA}
                placeholder={TYPE_PLACEHOLDERS.attendance.a}
                style={{ marginBottom: 8 }}
              />
              <CampusGearInput
                value={fieldB}
                onChangeText={setFieldB}
                placeholder={TYPE_PLACEHOLDERS.attendance.b}
                keyboardType="numeric"
                style={{ marginBottom: 8 }}
              />
            </>
          )}
          {snapshotType === "marks" && (
            <>
              <CampusGearInput
                value={fieldA}
                onChangeText={setFieldA}
                placeholder={TYPE_PLACEHOLDERS.marks.a}
                style={{ marginBottom: 8 }}
              />
              <CampusGearInput
                value={fieldB}
                onChangeText={setFieldB}
                placeholder={TYPE_PLACEHOLDERS.marks.b}
                keyboardType="numeric"
                style={{ marginBottom: 8 }}
              />
            </>
          )}
          {snapshotType === "timetable" && (
            <>
              <CampusGearInput
                value={fieldA}
                onChangeText={setFieldA}
                placeholder={TYPE_PLACEHOLDERS.timetable.a}
                style={{ marginBottom: 8 }}
              />
              <CampusGearInput
                value={note}
                onChangeText={setNote}
                placeholder={TYPE_PLACEHOLDERS.timetable.b}
                multiline
                style={{ minHeight: 90, marginBottom: 8 }}
              />
            </>
          )}
          {snapshotType === "results" && (
            <>
              <CampusGearInput
                value={fieldA}
                onChangeText={setFieldA}
                placeholder={TYPE_PLACEHOLDERS.results.a}
                style={{ marginBottom: 8 }}
              />
              <CampusGearInput
                value={note}
                onChangeText={setNote}
                placeholder={TYPE_PLACEHOLDERS.results.b}
                multiline
                style={{ minHeight: 90, marginBottom: 8 }}
              />
            </>
          )}

          <CampusGearButton
            title={action === "save" ? "Saving…" : "Save snapshot"}
            onPress={save}
            disabled={busy}
            style={{ marginTop: 4 }}
          />
        </CampusGearCard>

        {/* ── Saved snapshots ── */}
        <CampusGearCard>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Saved snapshots</CampusGearText>
          {loading ? (
            <CampusGearLoadingState message="Loading snapshots…" />
          ) : snapshots.length === 0 ? (
            <CampusGearText size={14} color="muted">Nothing synced yet.</CampusGearText>
          ) : (
            snapshots.map((s, idx) => (
              <View
                key={s.id}
                style={{
                  paddingVertical: 8,
                  borderTopWidth: idx === 0 ? 0 : 1,
                  borderTopColor: theme.border,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <CampusGearText size={14} weight="600">
                    {TYPE_LABELS[s.snapshot_type] ?? s.snapshot_type}
                  </CampusGearText>
                  <CampusGearText size={14} color="muted">{s.captured_at}</CampusGearText>
                </View>
                <CampusGearText size={14} color="muted" style={{ marginTop: 4 }}>
                  {typeof s.payload === "string" ? s.payload : JSON.stringify(s.payload, null, 2)}
                </CampusGearText>
              </View>
            ))
          )}
        </CampusGearCard>

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}


