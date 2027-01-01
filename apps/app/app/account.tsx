// apps/app/app/account.tsx — Connect CUIMS / account screen (Gear-Verse theme).
import { useEffect, useState } from "react";
import { ScrollView, TouchableOpacity, View } from "react-native";
import { useRouter } from "expo-router";
import {
  CampusGearScreen,
  CampusGearCard,
  CampusGearText,
  CampusGearButton,
  CampusGearInput,
  CampusGearCheckboxRow,
  CampusGearThemeToggle,
  useTheme,
} from "./components/design-system";
import { useAuth } from "../lib/auth";
import { usePortalForm } from "../lib/usePortalForm";
import { getPortalSnapshot, type PortalAccount } from "../lib/api";

function syncStatusLabel(status?: string | null): string {
  if (!status) return "Not synced";
  const s = status.toLowerCase();
  if (s === "synced" || s === "success" || s === "ok") return "Synced";
  return status;
}

function formatWhen(value?: string | null): string {
  if (!value) return "Not synced yet";
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function AccountScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { ready, token, user, portalConnect, portalDisconnect, signOut } = useAuth();
  const { id, password, stayLoggedIn, consent, updateForm, hasCurrentConsent } = usePortalForm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState<PortalAccount | null>(null);

  useEffect(() => {
    if (!token || !user) {
      setAccount(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await getPortalSnapshot(token);
        if (!cancelled) setAccount(res.account);
      } catch {
        // Sync status is informational only.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  const runAction = async (action: () => Promise<void>) => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      router.back();
    } catch (e: any) {
      setError(e?.message ?? "Could not complete the account action. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    if (!ready || busy || !hasCurrentConsent()) return;
    if (!id.trim() || !password) {
      setError("Enter your CUIMS user ID and password.");
      return;
    }
    updateForm({ password: "" });
    await runAction(() => portalConnect(id.trim(), password, stayLoggedIn, consent));
  };

  if (user) {
    return (
      <CampusGearScreen>
        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 32 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 16,
            }}
          >
            <CampusGearText size={24} weight="bold" style={{ textTransform: "uppercase", letterSpacing: -0.24 }}>
              Account
            </CampusGearText>
            <CampusGearThemeToggle />
          </View>

          <CampusGearCard featured style={{ marginBottom: 16 }}>
            <CampusGearText size={12} weight="700" style={{ color: theme.accent, letterSpacing: 1, marginBottom: 4 }}>
              APP SESSION
            </CampusGearText>
            <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
              Signed in to Campus Gear
            </CampusGearText>
            <CampusGearText size={14} color="muted">{user.portal_user_id}</CampusGearText>
          </CampusGearCard>

          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="700" style={{ marginBottom: 8 }}>
              Sync status
            </CampusGearText>
            <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
              <CampusGearText size={14} color="muted">Portal</CampusGearText>
              <CampusGearText size={14} weight="600">{account?.portal_name ?? "CUIMS"}</CampusGearText>
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 4,
                borderTopWidth: 1,
                borderTopColor: theme.border,
              }}
            >
              <CampusGearText size={14} color="muted">Sync status</CampusGearText>
              <CampusGearText size={14} weight="600">{syncStatusLabel(account?.sync_status)}</CampusGearText>
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 4,
                borderTopWidth: 1,
                borderTopColor: theme.border,
              }}
            >
              <CampusGearText size={14} color="muted">Last synced at</CampusGearText>
              <CampusGearText size={14} weight="600">{formatWhen(account?.last_sync_at)}</CampusGearText>
            </View>
          </CampusGearCard>

          <CampusGearCard style={{ marginBottom: 16 }}>
            <TouchableOpacity
              onPress={theme.toggleTheme}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Theme mode"
              style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 44 }}
            >
              <CampusGearText size={16} weight="600">Theme mode</CampusGearText>
              <CampusGearText size={14} weight="700" style={{ color: theme.accent }}>
                {theme.isDark ? "Dark" : "Light"}
              </CampusGearText>
            </TouchableOpacity>
          </CampusGearCard>

          <CampusGearText size={14} color="muted" style={{ marginBottom: 12 }}>
            Signing out only ends this app session. Removing CUIMS credentials keeps your session and saved snapshots.
          </CampusGearText>
          <CampusGearButton title="Sign out" disabled={busy} onPress={() => runAction(signOut)} />
          <CampusGearButton
            title="Remove CUIMS credentials"
            variant="outline"
            style={{ marginTop: 8 }}
            disabled={busy}
            onPress={() => runAction(portalDisconnect)}
          />
          {error && (
            <CampusGearText size={14} style={{ color: theme.error, marginTop: 12 }} accessibilityLiveRegion="polite">
              {error}
            </CampusGearText>
          )}
        </ScrollView>
      </CampusGearScreen>
    );
  }

  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 16,
          }}
        >
          <CampusGearText size={24} weight="bold" style={{ textTransform: "uppercase", letterSpacing: -0.24 }}>
            Connect CUIMS
          </CampusGearText>
          <CampusGearThemeToggle />
        </View>

        <CampusGearCard featured>
          <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
            Connect your college portal
          </CampusGearText>
          <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
            Sign in to Campus Gear with your CUIMS details. To verify access to CUIMS, enter the CAPTCHA in Portal Feeder.
          </CampusGearText>

          <CampusGearText size={12} weight="700" style={{ marginBottom: 6, letterSpacing: 0.8, color: theme.muted }}>
            CUIMS USER ID
          </CampusGearText>
          <CampusGearInput
            value={id}
            onChangeText={id => updateForm({ id })}
            editable={!busy}
            placeholder="e.g. 21CS001"
            autoCapitalize="none"
            autoCorrect={false}
            style={{ marginBottom: 16 }}
          />

          <CampusGearText size={12} weight="700" style={{ marginBottom: 6, letterSpacing: 0.8, color: theme.muted }}>
            PASSWORD
          </CampusGearText>
          <CampusGearInput
            value={password}
            onChangeText={password => updateForm({ password })}
            placeholder="••••••••"
            secureTextEntry
            editable={!busy}
            autoComplete="off"
            style={{ marginBottom: 8 }}
          />

          <CampusGearCheckboxRow
            checked={stayLoggedIn}
            onToggle={() => !busy && updateForm({ stayLoggedIn: !stayLoggedIn })}
            label="Stay signed in"
            style={{ marginBottom: 4 }}
          />
          <CampusGearText size={13} color="muted" style={{ marginBottom: 8 }}>
            {stayLoggedIn
              ? "Keep the app session on this device and save encrypted CUIMS credentials on the server."
              : "Use this session in memory only. The server removes saved CUIMS credentials and holds them temporarily for one attempt (up to 5 minutes)."}
          </CampusGearText>
          <CampusGearCheckboxRow
            checked={consent}
            onToggle={() => !busy && updateForm({ consent: !consent })}
            label="I consent to linking CUIMS with the retention choice above."
            style={{ marginBottom: 12 }}
          />

          <CampusGearButton
            title="Connect"
            loading={busy}
            loadingTitle="Connecting…"
            onPress={connect}
            disabled={!ready || busy || !consent}
          />

          {error && (
            <CampusGearText size={14} style={{ color: theme.error, marginTop: 12 }} accessibilityLiveRegion="polite">
              {error}
            </CampusGearText>
          )}
        </CampusGearCard>
      </ScrollView>
    </CampusGearScreen>
  );
}
