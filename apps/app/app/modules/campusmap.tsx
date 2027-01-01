// apps/app/app/modules/campusmap.tsx — CampusMap: guided tour of campus buildings with tips.
import { useEffect, useMemo, useState } from "react";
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
import CampusOsmMap from "../components/CampusOsmMap";
import { useAuth } from "../../lib/auth";
import {
  getCampusBuildings,
  createShare,
  shareUrl,
  type CampusBuildingsResponse,
} from "../../lib/api";

export default function CampusMapScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { token, user } = useAuth();

  const [data, setData] = useState<CampusBuildingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<string>("All");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareSlug, setShareSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await getCampusBuildings();
        if (!cancelled) setData(res);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load the campus map.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const categories = useMemo(() => {
    if (!data) return ["All"];
    const unique: string[] = ["All"];
    for (const b of data.buildings) {
      if (!unique.includes(b.category)) unique.push(b.category);
    }
    return unique;
  }, [data]);

  const buildings = useMemo(() => {
    if (!data) return [];
    if (category === "All") return data.buildings;
    return data.buildings.filter((b) => b.category === category);
  }, [data, category]);

  const shareMap = async () => {
    if (!token || !user) return;
    setError(null);
    setSharing(true);
    try {
      const res = await createShare(token, {
        share_type: "campus_map",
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
          CampusMap
        </CampusGearText>
        <CampusGearText size={14} color="muted" style={{ marginBottom: 16 }}>
          Every building on campus with quick tips — no sign-in needed to browse.
        </CampusGearText>

        {error && (
          <CampusGearText size={14} style={{ color: theme.error, marginBottom: 12 }}>{error}</CampusGearText>
        )}

        {loading ? (
          <CampusGearLoadingState message="Loading campus map…" />
        ) : !data ? (
          <CampusGearCard style={{ padding: 24, alignItems: "center" }}>
            <CampusGearEmptyState
              title="Campus map unavailable"
              subtitle="The map could not be loaded right now."
              icon="🗺️"
            />
          </CampusGearCard>
        ) : (
          <>
            {/* ── Campus summary ── */}
            <CampusGearCard style={{ marginBottom: 16 }}>
              <CampusGearText size={16} weight="600">{data.campus}</CampusGearText>
              <View style={{ flexDirection: "row", marginTop: 8 }}>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">Buildings mapped</CampusGearText>
                  <CampusGearText size={16} weight="600">{data.buildings.length}</CampusGearText>
                </View>
                <View style={{ width: "50%" }}>
                  <CampusGearText size={14} color="muted">Map center</CampusGearText>
                  <CampusGearText size={16} weight="600">
                    {data.center.lat.toFixed(4)}, {data.center.lng.toFixed(4)}
                  </CampusGearText>
                </View>
              </View>
            </CampusGearCard>
            {/* ── Interactive campus map ── */}
            <View style={{ marginBottom: 16 }}>
              <CampusOsmMap
                buildings={buildings}
                selectedBuildingId={selectedId}
                onSelectBuilding={(b) => setSelectedId(b.id)}
                height={320}
                label={`${data.campus} interactive map`}
              />
            </View>

            {/* ── Category filter ── */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginBottom: 12 }}
            >
              {categories.map((cat) => (
                <CampusGearButton
                  key={cat}
                  title={cat}
                  variant={category === cat ? "primary" : "outline"}
                  onPress={() => setCategory(cat)}
                  style={{ marginRight: 8 }}
                />
              ))}
            </ScrollView>

            {/* ── Buildings ── */}
            {buildings.map((b) => (
              <CampusGearCard
                key={b.id}
                style={{
                  marginBottom: 12,
                  ...(selectedId === b.id ? { borderColor: theme.accent } : {}),
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <CampusGearText size={16} weight="600" style={{ flex: 1, paddingRight: 8 }}>{b.name}</CampusGearText>
                  <CampusGearText size={14} color="muted">{b.category}</CampusGearText>
                </View>
                <CampusGearText size={14} style={{ marginTop: 8 }}>{b.description}</CampusGearText>
                {b.tips.map((tip, i) => (
                  <CampusGearText key={i} size={14} color="muted" style={{ marginTop: 6 }}>
                    💡 {tip}
                  </CampusGearText>
                ))}
                <View style={{ marginTop: 10, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 }}>
                    <CampusGearText size={14} color="muted">Coordinates</CampusGearText>
                    <CampusGearText size={14} weight="600">
                      {b.lat.toFixed(4)}, {b.lng.toFixed(4)}
                    </CampusGearText>
                  </View>
                  <CampusGearButton
                    title="Highlight on map"
                    variant="ghost"
                    onPress={() => setSelectedId(b.id)}
                    style={{ marginTop: 8 }}
                  />
                  <CampusGearButton
                    title="Open map ↗"
                    variant="outline"
                    onPress={() =>
                      Linking.openURL(
                        `https://www.openstreetmap.org/?mlat=${b.lat}&mlon=${b.lng}#map=18/${b.lat}/${b.lng}`
                      )
                    }
                    style={{ marginTop: 6 }}
                  />
                </View>
              </CampusGearCard>
            ))}

            {token && user ? (
              <>
                <CampusGearButton
                  title={sharing ? "Creating link…" : "Share campus map"}
                  variant="outline"
                  onPress={shareMap}
                  disabled={sharing}
                />
                {shareSlug && (
                  <CampusGearCard style={{ marginTop: 12 }}>
                    <CampusGearText size={14} color="muted" style={{ marginBottom: 4 }}>
                      Share link ready:
                    </CampusGearText>
                    <CampusGearText size={14} weight="600">{shareUrl(shareSlug)}</CampusGearText>
                  </CampusGearCard>
                )}
              </>
            ) : (
              <CampusGearText size={14} color="muted" style={{ marginTop: 4 }}>
                Sign in to share this map with friends.
              </CampusGearText>
            )}
          </>
        )}

        <CampusGearButton title="Go back to Hub" onPress={() => router.back()} variant="ghost" style={{ marginTop: 16 }} />
      </ScrollView>
    </CampusGearScreen>
  );
}



