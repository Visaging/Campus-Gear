// apps/app/app/modules/portal-feeder.tsx — Portal Feeder: Phase H credential connect + manual CUIMS snapshots.
import { useEffect, useState } from "react";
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
import {
  portalSync,
  getPortalSnapshot,
  portalConnectLegacy as portalConnect,
  portalDisconnect,
  portalStatus,
  portalAttemptSync,
  portalImport,
  portalCaptcha,
  portalSyncCaptcha,
  type PortalAccount,
  type PortalSnapshot,
} from "../../lib/api";

type SnapshotType = "attendance" | "marks" | "timetable" | "results";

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
  const { token, user, ready } = useAuth();

  const [account, setAccount] = useState<PortalAccount | null>(null);
  const [snapshots, setSnapshots] = useState<PortalSnapshot[]>([]);
  const [credentialHealth, setCredentialHealth] = useState<string | null>(null);
  const [diffSummary, setDiffSummary] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [portalUserId, setPortalUserId] = useState("");
  const [snapshotType, setSnapshotType] = useState<SnapshotType>("attendance");
  const [fieldA, setFieldA] = useState("");
  const [fieldB, setFieldB] = useState("");
  const [note, setNote] = useState("");

  // Phase H credential connect fields
  const [connectUserId, setConnectUserId] = useState("");
  const [password, setPassword] = useState("");
  const [stayLoggedIn, setStayLoggedIn] = useState(true);

  // Phase H paste import fields
  const [pasteText, setPasteText] = useState("");
  const [pasteType, setPasteType] = useState<SnapshotType>("marks");

  // Phase H CAPTCHA auto-sync fields
  const [captchaImage, setCaptchaImage] = useState<string | null>(null);
  const [captchaNonce, setCaptchaNonce] = useState<string | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [syncingCaptcha, setSyncingCaptcha] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getPortalSnapshot(token);
        if (!cancelled) {
          setAccount(res.account);
          setSnapshots(res.snapshots);
          setCredentialHealth(res.credential_health ?? null);
          setDiffSummary(res.diff_summary ?? null);
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load portal snapshots.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const loadStatus = async () => {
    if (!token) return;
    try {
      const res = await portalStatus(token);
      // display status message but keep UI focused on manual flow
      console.log("portal status:", res.message);
    } catch {
      // status is informational only
    }
  };

  useEffect(() => {
    if (ready && token) loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, token]);

  const save = async () => {
    if (!token) return;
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

    setSaving(true);
    try {
      await portalSync(token, {
        portal_name: "CUIMS",
        portal_user_id: portalUserId.trim() || undefined,
        snapshot_type: snapshotType,
        payload,
      });
      const res = await getPortalSnapshot(token);
      setAccount(res.account);
      setSnapshots(res.snapshots);
      setCredentialHealth(res.credential_health ?? null);
      setDiffSummary(res.diff_summary ?? null);
      setFieldA("");
      setFieldB("");
      setNote("");
    } catch (e: any) {
      setError(e?.message ?? "Could not save the snapshot.");
    } finally {
      setSaving(false);
    }
  };

  const handleConnect = async () => {
    if (!token) return;
    setError(null);
    if (!connectUserId.trim()) {
      setError("Enter your CUIMS user ID.");
      return;
    }
    if (!password) {
      setError("Enter your CUIMS password.");
      return;
    }
    setSaving(true);
    try {
      await portalConnect(token, {
        portal_user_id: connectUserId.trim(),
        password,
      });
      const res = await getPortalSnapshot(token);
      setAccount(res.account);
      setSnapshots(res.snapshots);
      setCredentialHealth(res.credential_health ?? null);
      setDiffSummary(res.diff_summary ?? null);
      setConnectUserId("");
      setPassword("");
      setStayLoggedIn(true);
    } catch (e: any) {
      setError(e?.message ?? "Could not connect portal credentials.");
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async () => {
    if (!token) return;
    setError(null);
    try {
      await portalDisconnect(token);
      setAccount(null);
      setSnapshots([]);
      setCredentialHealth(null);
      setDiffSummary(null);
    } catch (e: any) {
      setError(e?.message ?? "Could not disconnect portal.");
    }
  };

  const handleAttemptSync = async () => {
    if (!token) return;
    setError(null);
    setSaving(true);
    try {
      await portalAttemptSync(token);
      const res = await getPortalSnapshot(token);
      setAccount(res.account);
      setSnapshots(res.snapshots);
      setCredentialHealth(res.credential_health ?? null);
      setDiffSummary(res.diff_summary ?? null);
    } catch (e: any) {
      setError(e?.message ?? "Attempt sync failed.");
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async () => {
    if (!token) return;
    setError(null);
    if (!pasteText.trim()) {
      setError("Paste some CUIMS data first.");
      return;
    }
    setSaving(true);
    try {
      const res = await portalImport(token, {
        snapshot_type: pasteType,
        raw_text: pasteText,
      });
      const snap = await getPortalSnapshot(token);
      setAccount(snap.account);
      setSnapshots(snap.snapshots);
      setCredentialHealth(snap.credential_health ?? null);
      setDiffSummary(snap.diff_summary ?? null);
      setPasteText("");
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? "Import failed.");
    } finally {
      setSaving(false);
    }
  };

  const handleFetchCaptcha = async () => {
    if (!token) return;
    setError(null);
    setSaving(true);
    try {
      const res = await portalCaptcha(token, { portal_name: "CUIMS" });
      setCaptchaImage(res.captcha_image ?? null);
      setCaptchaNonce(res.captcha_nonce ?? null);
      setCaptchaAnswer("");
    } catch (e: any) {
      setError(e?.message ?? "Could not fetch CAPTCHA image.");
    } finally {
      setSaving(false);
    }
  };

  const handleSyncCaptcha = async () => {
    if (!token) return;
    setError(null);
    if (!connectUserId.trim()) {
      setError("Enter your CUIMS user ID first.");
      return;
    }
    if (!captchaNonce) {
      setError("Please fetch a CAPTCHA image first.");
      return;
    }
    if (!captchaAnswer.trim()) {
      setError("Enter the CAPTCHA code shown in the image.");
      return;
    }
    setSyncingCaptcha(true);
    try {
      const res = await portalSyncCaptcha(token, {
        portal_user_id: connectUserId.trim(),
        password,
        captcha_answer: captchaAnswer.trim(),
        captcha_nonce: captchaNonce,
      });
      const snap = await getPortalSnapshot(token);
      setAccount(snap.account);
      setSnapshots(snap.snapshots);
      setCredentialHealth(snap.credential_health ?? null);
      setDiffSummary(snap.diff_summary ?? null);
      setCaptchaImage(null);
      setCaptchaNonce(null);
      setCaptchaAnswer("");
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? "CAPTCHA sync failed — try again.");
    } finally {
      setSyncingCaptcha(false);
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

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {/* ── Phase H: Connect credentials ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Connect CUIMS credentials</CampusGearText>
          <CampusGearText size={13} color="muted" style={{ marginBottom: 10 }}>
            Enter your CUIMS user ID and password once. Password is encrypted and stored locally on the server —
            Idk never shows it back to you. Use CAPTCHA-guided auto-sync below, or paste data manually as a fallback.
          </CampusGearText>
          <CampusGearInput
            value={connectUserId}
            onChangeText={setConnectUserId}
            placeholder="CUIMS user ID — e.g. 22BCS12345"
            style={{ marginBottom: 8 }}
          />
          <CampusGearInput
            value={password}
            onChangeText={setPassword}
            placeholder="CUIMS password"
            secureTextEntry
            style={{ marginBottom: 8 }}
          />
          <CampusGearCheckboxRow
            checked={stayLoggedIn}
            onToggle={() => setStayLoggedIn(!stayLoggedIn)}
            label="Stay logged in (remember credentials)"
            style={{ marginBottom: 10 }}
          />
          <CampusGearButton
            title={saving ? "Connecting…" : "Connect"}
            onPress={handleConnect}
            disabled={saving}
            style={{ marginBottom: 8 }}
          />
          <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
            <CampusGearButton title="Attempt auto-sync" onPress={handleAttemptSync} disabled={saving} variant="outline" style={{ flex: 1 }} />
            <CampusGearButton title="Disconnect" onPress={handleDisconnect} disabled={!account || saving} variant="ghost" style={{ flex: 1 }} />
          </View>
        </CampusGearCard>

        {/* ── Why manual ── */}
        <CampusGearCard style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 6 }}>Why manual paste?</CampusGearText>
          <CampusGearText size={14} color="muted">
            CUIMS protects its login with a CAPTCHA. Use CAPTCHA auto-sync below to pull attendance and marks
            automatically, or copy what matters once a week — attendance, marks, timetable or results — and
            paste it here. Idk stores it as a snapshot you can look back on.
          </CampusGearText>
        </CampusGearCard>

        {/* ── Phase H: CAPTCHA auto-sync ── */}
        <CampusGearCard featured style={{ marginBottom: 16 }}>
          <CampusGearText size={16} weight="600" style={{ marginBottom: 6 }}>
            CAPTCHA auto-sync
          </CampusGearText>
          <CampusGearText size={13} color="muted" style={{ marginBottom: 10 }}>
            Fetch a fresh CAPTCHA image from CUIMS, enter the code shown, and Idk will log in and
            scrape your attendance/marks for you. You only need to enter your CUIMS user ID once
            (above) — the password is retrieved from your stored encrypted credentials.
          </CampusGearText>

          <View style={{ flexDirection: "row", gap: 8, marginBottom: 10 }}>
            <CampusGearButton
              title={saving ? "Fetching…" : "Get CAPTCHA image"}
              onPress={handleFetchCaptcha}
              disabled={saving || syncingCaptcha}
              variant="outline"
              style={{ flex: 1 }}
            />
            <CampusGearButton
              title="Refresh"
              onPress={handleFetchCaptcha}
              disabled={saving || syncingCaptcha}
              variant="ghost"
            />
          </View>

          {captchaImage ? (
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
                    source={{ uri: captchaImage }}
                    style={{ width: 150, height: 60 }}
                    accessibilityLabel="CAPTCHA challenge image"
                  />
                </View>
              </View>
              <CampusGearInput
                value={captchaAnswer}
                onChangeText={setCaptchaAnswer}
                placeholder="Enter the CAPTCHA code"
                style={{ marginBottom: 8 }}
              />
              <CampusGearButton
                title={syncingCaptcha ? "Syncing…" : "Sync via CAPTCHA"}
                onPress={handleSyncCaptcha}
                disabled={syncingCaptcha || !captchaAnswer.trim()}
                style={{ marginTop: 4 }}
              />
            </>
          ) : (
            <CampusGearText size={13} color="muted" style={{ marginBottom: 8 }}>
              Tap "Get CAPTCHA image" to start.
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
          <CampusGearButton title={saving ? "Importing…" : "Import"} onPress={handleImport} disabled={saving} style={{ marginTop: 4 }} />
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
                Tip: Sync once a week via CAPTCHA auto-sync or paste import to keep GapMap and Opportunity Radar fresh.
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
            onChangeText={setPortalUserId}
            placeholder="Portal user ID (optional) — e.g. 22BCS12345"
          />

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
            title={saving ? "Saving…" : "Save snapshot"}
            onPress={save}
            disabled={saving}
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


