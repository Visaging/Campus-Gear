// apps/app/app/modules/campuscal.tsx — CampusCal: shared college event calendar with add-event form.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useMemo, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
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
  getCalEvents,
  getCalExportUrl,
  createCalEvent,
  createShare,
  shareUrl,
  type CalEvent,
} from "../../lib/api";

export default function CampusCalScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user } = useAuth();

  const [events, setEvents] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(true);

  const [clubName, setClubName] = useState("");
  const [title, setTitle] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [location, setLocation] = useState("");
  const [description, setDescription] = useState("");

  const [creating, setCreating] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [rsvps, setRsvps] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const clashIds = useMemo(() => {
    const ids = new Set<string>();
    const parsed = events
      .map((ev) => {
        const start = Date.parse(ev.starts_at.replace(" ", "T"));
        const endRaw = ev.ends_at ? Date.parse(ev.ends_at.replace(" ", "T")) : NaN;
        const end = Number.isFinite(endRaw) && endRaw > start ? endRaw : start + 60 * 60 * 1000;
        return { id: ev.id, start, end };
      })
      .filter((x) => Number.isFinite(x.start));
    for (let i = 0; i < parsed.length; i++) {
      for (let j = i + 1; j < parsed.length; j++) {
        if (parsed[i].start < parsed[j].end && parsed[j].start < parsed[i].end) {
          ids.add(parsed[i].id);
          ids.add(parsed[j].id);
        }
      }
    }
    return ids;
  }, [events]);

  const rsvpKey = `campuscal_rsvps_v1_${user?.id ?? "guest"}`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(rsvpKey);
        if (!cancelled && raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            setRsvps(parsed.filter((x): x is string => typeof x === "string"));
            return;
          }
        }
        if (!cancelled) setRsvps([]);
      } catch {
        if (!cancelled) setRsvps([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rsvpKey]);

  const toggleRsvp = (id: string) => {
    setRsvps((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      void AsyncStorage.setItem(rsvpKey, JSON.stringify(next)).catch(() => {
        // Non-fatal: keep in-memory state responsive even if storage fails.
      });
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getCalEvents();
        if (!cancelled) setEvents(res.events);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load events.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const add = async () => {
    if (!token) return;
    if (!clubName.trim()) {
      setError("Enter the club or organizer name.");
      return;
    }
    if (!title.trim()) {
      setError("Enter an event title.");
      return;
    }
    if (!startsAt.trim()) {
      setError("Enter when the event starts — e.g. 2026-03-15 17:00.");
      return;
    }
    setError(null);
    setCreating(true);
    setShareSlug(null);
    try {
      const res = await createCalEvent(token, {
        club_name: clubName.trim(),
        title: title.trim(),
        description: description.trim() || undefined,
        starts_at: startsAt.trim(),
        ends_at: endsAt.trim() || undefined,
        location: location.trim() || undefined,
      });
      setEvents((prev) => [res.event, ...prev]);
      setClubName("");
      setTitle("");
      setStartsAt("");
      setEndsAt("");
      setLocation("");
      setDescription("");
    } catch (e: any) {
      setError(e?.message ?? "Could not add the event.");
    } finally {
      setCreating(false);
    }
  };

  const shareCal = async () => {
    if (!token || !user) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "cal_card",
        ref_id: user.id,
        owner_id: user.id,
      });
      setShareSlug(res.slug);
    } catch (e: any) {
      setError(e?.message ?? "Failed to create share link.");
    } finally {
      setSharing(false);
    }
  };

  return (
    <CampusGearScreen>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <CampusGearText size={20} weight="700" style={{ marginBottom: 4 }}>
          CampusCal
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Club fests, workshops and deadlines — one shared calendar for campus.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {/* ── Add event form ── */}
        {token && user ? (
          <CampusGearCard style={{ marginBottom: 16 }}>
            <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Add an event</CampusGearText>
            <CampusGearInput
              value={clubName}
              onChangeText={setClubName}
              placeholder="Club / organizer — e.g. Coding Club"
            />
            <CampusGearInput
              value={title}
              onChangeText={setTitle}
              placeholder="Event title — e.g. Hack Night"
              style={{ marginTop: 8 }}
            />
            <CampusGearInput
              value={startsAt}
              onChangeText={setStartsAt}
              placeholder="Starts at — e.g. 2026-03-15 17:00"
              style={{ marginTop: 8 }}
            />
            <CampusGearInput
              value={endsAt}
              onChangeText={setEndsAt}
              placeholder="Ends at (optional)"
              style={{ marginTop: 8 }}
            />
            <CampusGearInput
              value={location}
              onChangeText={setLocation}
              placeholder="Location (optional) — e.g. Auditorium"
              style={{ marginTop: 8 }}
            />
            <CampusGearInput
              value={description}
              onChangeText={setDescription}
              placeholder="Description (optional)"
              multiline
              style={{ minHeight: 80, marginTop: 8 }}
            />
            <CampusGearButton
              title={creating ? "Adding…" : "Add event"}
              onPress={add}
              disabled={creating}
              style={{ marginTop: 12 }}
            />
          </CampusGearCard>
        ) : (
          <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
            Sign in to add your club's events to the calendar.
          </CampusGearText>
        )}

        {/* ── Events ── */}
        {loading ? (
          <CampusGearLoadingState message="Loading events…" />
        ) : events.length === 0 ? (
          <CampusGearCard style={{ padding: 24, alignItems: "center" }}>
            <CampusGearEmptyState
              title="No events yet"
              subtitle="Nothing on the calendar — add the first event above."
              icon="📅"
            />
          </CampusGearCard>
        ) : (
          <>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <CampusGearText size={16} weight="600">
                Upcoming events{clashIds.size > 0 ? ` (${clashIds.size} overlap)` : ""}
              </CampusGearText>
              <CampusGearButton
                title="Export .ics ↗"
                variant="outline"
                onPress={() => Linking.openURL(getCalExportUrl())}
              />
            </View>
            {events.map((e) => {
              const hasClash = clashIds.has(e.id);
              const isRsvped = rsvps.includes(e.id);
              return (
              <CampusGearCard key={e.id} style={{ marginBottom: 12 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <CampusGearText size={16} weight="600" style={{ flex: 1, paddingRight: 8 }}>{e.title}</CampusGearText>
                  {hasClash && (
                    <CampusGearText size={12} weight="600" style={{ color: theme.warning }}>
                      ⚠ Time clash
                    </CampusGearText>
                  )}
                </View>
                <CampusGearText size={14} color="muted" style={{ marginTop: 2 }}>{e.club_name}</CampusGearText>
                {e.description ? (
                  <CampusGearText size={14} style={{ marginTop: 8 }}>{e.description}</CampusGearText>
                ) : null}
                <View style={{ marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
                    <CampusGearText size={14} color="muted">When</CampusGearText>
                    <CampusGearText size={14} weight="600" style={{ flex: 1, textAlign: "right" }}>
                      {e.ends_at && e.ends_at !== e.starts_at ? `${e.starts_at} → ${e.ends_at}` : e.starts_at}
                    </CampusGearText>
                  </View>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                    <CampusGearText size={14} color="muted">Where</CampusGearText>
                    <CampusGearText size={14} weight="600">{e.location || "TBA"}</CampusGearText>
                  </View>
                </View>
                <CampusGearButton
                  title={isRsvped ? "Reminder saved ✓" : "RSVP / Remind me"}
                  variant={isRsvped ? "primary" : "outline"}
                  onPress={() => toggleRsvp(e.id)}
                  style={{ marginTop: 10 }}
                />
              </CampusGearCard>
              );
            })}

            {token && user && (
              <>
                <CampusGearButton
                  title={sharing ? "Creating link…" : "Share event calendar"}
                  variant="outline"
                  onPress={shareCal}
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
          </>
        )}

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}



