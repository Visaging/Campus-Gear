// apps/app/app/modules/campus-guessr.tsx — Campus Guessr: GeoGuessr for your campus.
import { useEffect, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { useRouter } from "expo-router";
import {
  CampusGearScreen,
  CampusGearCard,
  CampusGearText,
  CampusGearButton,
  CampusGearEmptyState,
  CampusGearLoadingState,
  useTheme,
} from "../components/design-system";
import CampusOsmMap, { type MapPin } from "../components/CampusOsmMap";
import { useAuth } from "../../lib/auth";
import {
  getCampusBuildings,
  getGuessrLeaderboard,
  playGuessrRound,
  createShare,
  shareUrl,
  type CampusBuilding,
  type GuessrPhoto,
  type GuessrResult,
  type GuessrLeaderboardEntry,
  type GuessrMeStats,
} from "../../lib/api";

export default function CampusGuessrScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user, ready } = useAuth();

  const [buildings, setBuildings] = useState<CampusBuilding[]>([]);
  const [leaderboard, setLeaderboard] = useState<GuessrLeaderboardEntry[]>([]);
  const [me, setMe] = useState<GuessrMeStats | null>(null);
  const [loading, setLoading] = useState(true);

  const [photo, setPhoto] = useState<GuessrPhoto | null>(null);
  const [result, setResult] = useState<GuessrResult | null>(null);
  const [droppedPin, setDroppedPin] = useState<MapPin | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [guessingId, setGuessingId] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [boardRes, campusRes] = await Promise.all([
          getGuessrLeaderboard(token),
          getCampusBuildings(),
        ]);
        if (!cancelled) {
          setLeaderboard(boardRes.leaderboard);
          setMe(boardRes.me);
          setBuildings(campusRes.buildings);
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load Campus Guessr.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, token]);

  const startRound = async () => {
    if (!token) return;
    setError(null);
    setNotice(null);
    setStarting(true);
    setResult(null);
    setPhoto(null);
    setDroppedPin(null);
    try {
      const res = await playGuessrRound(token, {});
      if (res.photo) {
        setPhoto(res.photo);
      } else {
        setError("No photos available yet — try again in a moment.");
      }
    } catch (e: any) {
      setError(e?.message ?? "Could not start a round.");
    } finally {
      setStarting(false);
    }
  };

  const submitCoords = async (lat: number, lng: number, label: string, id: string = "pin") => {
    if (!token || !photo) return;
    setError(null);
    setGuessingId(id);
    try {
      const res = await playGuessrRound(token, {
        photo_id: photo.id,
        guess_lat: lat,
        guess_lng: lng,
      });
      if (res.result) {
        setResult(res.result);
        setNotice(`Guessed ${label} — ${res.result.score} / 1000.`);
      }
      setPhoto(null);
      setDroppedPin(null);
      try {
        const boardRes = await getGuessrLeaderboard(token);
        setLeaderboard(boardRes.leaderboard);
        setMe(boardRes.me);
      } catch {
        // leaderboard refresh is non-critical
      }
    } catch (e: any) {
      setError(e?.message ?? "Guess failed.");
    } finally {
      setGuessingId(null);
    }
  };

  const submitGuess = async (building: CampusBuilding) =>
    submitCoords(building.lat, building.lng, building.name, building.id);

  const shareChallenge = async () => {
    if (!token || !user) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "guessr_challenge",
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
              title="Campus Guessr"
              subtitle="Sign in to play the campus guessing game and appear on the leaderboard."
              icon="🌍"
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
          Campus Guessr
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          See a campus spot — guess the building. Closer guesses score more, up to 1000 points per round.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}
        {notice && (
          <CampusGearText size={14} style={{ color: theme.success, marginBottom: 12 }}>{notice}</CampusGearText>
        )}

        {loading ? (
          <CampusGearLoadingState message="Loading Campus Guessr…" />
        ) : (
          <>
            {/* ── Round ── */}
            {photo ? (
              <CampusGearCard style={{ marginBottom: 16 }}>
                <CampusGearText size={28} weight="700" style={{ textAlign: "center" }}>{photo.emoji}</CampusGearText>
                <CampusGearText size={14} color="muted" style={{ textAlign: "center", marginTop: 4, marginBottom: 12 }}>
                  Hint: {photo.hint}
                </CampusGearText>
                <CampusGearText size={14} color="muted" style={{ marginBottom: 8 }}>
                  Drop a pin on the map or pick a building below.
                </CampusGearText>
                <View style={{ marginBottom: 12 }}>
                  <CampusOsmMap
                    buildings={buildings}
                    guessPin={droppedPin}
                    onDropPin={setDroppedPin}
                    onSelectBuilding={(b) => setDroppedPin({ lat: b.lat, lng: b.lng })}
                    height={300}
                    label="Drop a pin to guess this campus spot"
                  />
                </View>
                {droppedPin ? (
                  <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
                    <CampusGearButton
                      title={guessingId !== null ? "Checking…" : "Lock in pin guess"}
                      onPress={() =>
                        submitCoords(
                          droppedPin.lat,
                          droppedPin.lng,
                          "dropped pin",
                          "pin"
                        )
                      }
                      disabled={guessingId !== null}
                      style={{ flex: 1 }}
                    />
                    <CampusGearButton
                      title="Clear pin"
                      variant="ghost"
                      onPress={() => setDroppedPin(null)}
                      disabled={guessingId !== null}
                      style={{ flex: 1 }}
                    />
                  </View>
                ) : null}
                <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>
                  Where was this taken?
                </CampusGearText>
                {buildings.map((b) => (
                  <CampusGearButton
                    key={b.id}
                    title={guessingId === b.id ? "Checking…" : b.name}
                    variant="outline"
                    onPress={() => submitGuess(b)}
                    disabled={guessingId !== null}
                    style={{ marginBottom: 8 }}
                  />
                ))}
              </CampusGearCard>
            ) : result ? (
              <CampusGearCard style={{ padding: 24, alignItems: "center", marginBottom: 16 }}>
                <CampusGearText size={14} color="muted">Score</CampusGearText>
                <CampusGearText size={28} weight="700">{result.score} / 1000</CampusGearText>
                <CampusGearText size={16} weight="600" style={{ textAlign: "center", marginTop: 8 }}>
                  {result.message}
                </CampusGearText>
                <CampusGearText size={14} color="muted" style={{ marginTop: 6 }}>
                  {result.emoji} {result.hint}
                </CampusGearText>
                <View style={{ width: "100%", marginTop: 12 }}>
                  <CampusOsmMap
                    buildings={buildings}
                    guessPin={result.guess}
                    actualPin={result.correct}
                    height={260}
                    label="Round result showing your guess and the actual spot"
                  />
                </View>
                <View style={{ width: "100%", marginTop: 12, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
                    <CampusGearText size={14} color="muted">Distance off</CampusGearText>
                    <CampusGearText size={14} weight="600">{Math.round(result.distance_meters)} m</CampusGearText>
                  </View>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                    <CampusGearText size={14} color="muted">Actual spot</CampusGearText>
                    <CampusGearText size={14} weight="600">
                      {result.correct.lat.toFixed(4)}, {result.correct.lng.toFixed(4)}
                    </CampusGearText>
                  </View>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderTopWidth: 1, borderTopColor: theme.border }}>
                    <CampusGearText size={14} color="muted">Your guess</CampusGearText>
                    <CampusGearText size={14} weight="600">
                      {result.guess.lat.toFixed(4)}, {result.guess.lng.toFixed(4)}
                    </CampusGearText>
                  </View>
                </View>
                <CampusGearButton
                  title="View spot on map ↗"
                  variant="outline"
                  onPress={() =>
                    Linking.openURL(
                      `https://www.openstreetmap.org/?mlat=${result.correct.lat}&mlon=${result.correct.lng}#map=18/${result.correct.lat}/${result.correct.lng}`
                    )
                  }
                  style={{ marginTop: 10 }}
                />
                <CampusGearButton
                  title={starting ? "Starting…" : "Play again"}
                  onPress={startRound}
                  disabled={starting}
                  style={{ marginTop: 12 }}
                />
              </CampusGearCard>
            ) : (
              <CampusGearCard style={{ padding: 24, alignItems: "center", marginBottom: 16 }}>
                <CampusGearEmptyState
                  title="Ready to explore?"
                  subtitle="We show you a campus spot — guess which building it is and score up to 1000 points."
                  icon="🌍"
                />
                <CampusGearButton
                  title={starting ? "Starting…" : "Start a round"}
                  onPress={startRound}
                  disabled={starting}
                />
              </CampusGearCard>
            )}

            {/* ── Your stats ── */}
            {me && (
              <CampusGearCard style={{ marginBottom: 16 }}>
                <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Your stats</CampusGearText>
                <View style={{ flexDirection: "row" }}>
                  <View style={{ width: "50%" }}>
                    <CampusGearText size={14} color="muted">Total score</CampusGearText>
                    <CampusGearText size={16} weight="600">{me.total_score}</CampusGearText>
                  </View>
                  <View style={{ width: "50%" }}>
                    <CampusGearText size={14} color="muted">Rounds</CampusGearText>
                    <CampusGearText size={16} weight="600">{me.rounds}</CampusGearText>
                  </View>
                </View>
                <View style={{ flexDirection: "row", marginTop: 8 }}>
                  <View style={{ width: "50%" }}>
                    <CampusGearText size={14} color="muted">Best round</CampusGearText>
                    <CampusGearText size={16} weight="600">{me.best_score}</CampusGearText>
                  </View>
                  <View style={{ width: "50%" }}>
                    <CampusGearText size={14} color="muted">Rank</CampusGearText>
                    <CampusGearText size={16} weight="600">{me.rank != null ? `#${me.rank}` : "—"}</CampusGearText>
                  </View>
                </View>
              </CampusGearCard>
            )}

            {/* ── Leaderboard ── */}
            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600" style={{ marginBottom: 8 }}>Leaderboard</CampusGearText>
              {leaderboard.length === 0 ? (
                <CampusGearText size={14} color="muted">
                  No rounds played yet — be the first to score!
                </CampusGearText>
              ) : (
                leaderboard.map((entry, idx) => (
                  <View
                    key={entry.user_id}
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      paddingVertical: 6,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: theme.border,
                    }}
                  >
                    <CampusGearText size={14} weight="600" style={{ flex: 1, paddingRight: 8 }}>
                      #{idx + 1} {entry.user_id === user.id ? `${entry.name} (you)` : entry.name}
                    </CampusGearText>
                    <CampusGearText size={14} color="muted">
                      {entry.total_score} pts · {entry.rounds} rounds
                    </CampusGearText>
                  </View>
                ))
              )}
            </CampusGearCard>

            <CampusGearButton
              title={sharing ? "Creating link…" : "Share challenge"}
              variant="outline"
              onPress={shareChallenge}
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

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}



