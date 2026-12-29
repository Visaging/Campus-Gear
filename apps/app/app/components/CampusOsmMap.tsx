// apps/app/app/components/CampusOsmMap.tsx — shared interactive campus map.
// Web renders an OpenStreetMap embed iframe with a marker/pin overlay; native
// renders a styled map canvas with percentage-positioned markers and an OSM link.
import React, { useCallback, useMemo, useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { CampusGearText, useTheme } from "./design-system";
import type { CampusBuilding } from "../../lib/api";

export type MapPin = { lat: number; lng: number };

type CampusOsmMapProps = {
  buildings: CampusBuilding[];
  selectedBuildingId?: string | null;
  onSelectBuilding?: (building: CampusBuilding) => void;
  guessPin?: MapPin | null;
  actualPin?: MapPin | null;
  onDropPin?: (pin: MapPin) => void;
  height?: number;
  label?: string;
};

type Bounds = {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
};

function computeBounds(buildings: CampusBuilding[], extra: (MapPin | null | undefined)[]): Bounds {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const b of buildings) {
    if (b.lat < minLat) minLat = b.lat;
    if (b.lat > maxLat) maxLat = b.lat;
    if (b.lng < minLng) minLng = b.lng;
    if (b.lng > maxLng) maxLng = b.lng;
  }
  for (const p of extra) {
    if (!p) continue;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  if (!Number.isFinite(minLat)) {
    return { minLat: 30.763, maxLat: 30.774, minLng: 76.567, maxLng: 76.582 };
  }
  const latPad = Math.max(0.0012, (maxLat - minLat) * 0.16);
  const lngPad = Math.max(0.0016, (maxLng - minLng) * 0.14);
  return {
    minLat: minLat - latPad,
    maxLat: maxLat + latPad,
    minLng: minLng - lngPad,
    maxLng: maxLng + lngPad,
  };
}

export default function CampusOsmMap({
  buildings,
  selectedBuildingId,
  onSelectBuilding,
  guessPin,
  actualPin,
  onDropPin,
  height = 300,
  label = "Interactive campus map",
}: CampusOsmMapProps) {
  const theme = useTheme();
  const [box, setBox] = useState({ width: 0, height: 0 });

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height: nextHeight } = event.nativeEvent.layout;
    setBox((prev) =>
      prev.width === width && prev.height === nextHeight ? prev : { width, height: nextHeight },
    );
  }, []);

  const bounds = useMemo(
    () => computeBounds(buildings, [guessPin, actualPin]),
    [buildings, guessPin, actualPin],
  );

  const toPct = useCallback(
    (lat: number, lng: number) => {
      const x = ((lng - bounds.minLng) / Math.max(1e-6, bounds.maxLng - bounds.minLng)) * 100;
      const y = ((bounds.maxLat - lat) / Math.max(1e-6, bounds.maxLat - bounds.minLat)) * 100;
      return { x: Math.max(2, Math.min(98, x)), y: Math.max(4, Math.min(96, y)) };
    },
    [bounds],
  );

  const dropAtRatio = useCallback(
    (rx: number, ry: number) => {
      if (!onDropPin) return;
      const clampedRx = Math.max(0, Math.min(1, rx));
      const clampedRy = Math.max(0, Math.min(1, ry));
      const lng = bounds.minLng + clampedRx * (bounds.maxLng - bounds.minLng);
      const lat = bounds.maxLat - clampedRy * (bounds.maxLat - bounds.minLat);
      onDropPin({ lat, lng });
    },
    [bounds, onDropPin],
  );

  const handleNativePress = useCallback(
    (event: any) => {
      if (!onDropPin) return;
      const ne = event?.nativeEvent ?? {};
      const x = typeof ne.locationX === "number" ? ne.locationX : null;
      const y = typeof ne.locationY === "number" ? ne.locationY : null;
      if (x === null || y === null) return;
      const width = box.width > 0 ? box.width : 1;
      const nextHeight = box.height > 0 ? box.height : height;
      dropAtRatio(x / width, y / nextHeight);
    },
    [box.height, box.width, dropAtRatio, height, onDropPin],
  );

  const osmEmbedUrl = useMemo(() => {
    const bbox = `${bounds.minLng.toFixed(5)}%2C${bounds.minLat.toFixed(5)}%2C${bounds.maxLng.toFixed(5)}%2C${bounds.maxLat.toFixed(5)}`;
    const mLat = ((bounds.minLat + bounds.maxLat) / 2).toFixed(5);
    const mLng = ((bounds.minLng + bounds.maxLng) / 2).toFixed(5);
    return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${mLat}%2C${mLng}`;
  }, [bounds]);

  const gPos = guessPin ? toPct(guessPin.lat, guessPin.lng) : null;
  const aPos = actualPin ? toPct(actualPin.lat, actualPin.lng) : null;

  const focusPin = guessPin ?? actualPin ?? {
    lat: (bounds.minLat + bounds.maxLat) / 2,
    lng: (bounds.minLng + bounds.maxLng) / 2,
  };
  const osmLinkUrl = `https://www.openstreetmap.org/?mlat=${focusPin.lat}&mlon=${focusPin.lng}#map=18/${focusPin.lat}/${focusPin.lng}`;

  const dashedLineStyle = useMemo(() => {
    if (!gPos || !aPos || box.width <= 0 || box.height <= 0) return null;
    const x1 = (gPos.x / 100) * box.width;
    const y1 = (gPos.y / 100) * box.height;
    const x2 = (aPos.x / 100) * box.width;
    const y2 = (aPos.y / 100) * box.height;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.sqrt(dx * dx + dy * dy);
    const angle = Math.atan2(dy, dx) * (180 / Math.PI);
    return {
      position: "absolute" as const,
      left: (x1 + x2) / 2 - length / 2,
      top: (y1 + y2) / 2,
      width: length,
      height: 0,
      borderTopWidth: 2,
      borderStyle: "dashed" as const,
      borderColor: theme.accent,
      opacity: 0.85,
      transform: [{ rotate: `${angle}deg` }],
      zIndex: 2,
    };
  }, [aPos, box.height, box.width, gPos, theme.accent]);

  const helperText = onDropPin
    ? `${Platform.OS === "web" ? "Click" : "Tap"} anywhere on the map to drop your pin, or pick a building below.`
    : `${Platform.OS === "web" ? "Click" : "Tap"} any marker to highlight a building. Map data © OpenStreetMap contributors.`;

  return (
    <View>
      <Pressable
        onLayout={onLayout}
        onPress={Platform.OS === "web" ? undefined : handleNativePress}
        accessibilityRole={onDropPin ? "button" : undefined}
        accessibilityLabel={label}
        style={{
          position: "relative",
          width: "100%",
          height,
          borderRadius: 12,
          overflow: "hidden",
          borderWidth: 1,
          borderColor: theme.border,
          backgroundColor: theme.bg,
        }}
      >
        {Platform.OS === "web" ? (
          React.createElement("iframe", {
            title: label,
            src: osmEmbedUrl,
            loading: "lazy",
            referrerPolicy: "no-referrer",
            style: {
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              height: "100%",
              border: 0,
              pointerEvents: "none",
              opacity: 0.85,
              zIndex: 0,
            },
          })
        ) : (
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFillObject,
              { backgroundColor: theme.isDark ? "#121A33" : "#EDF3E8", zIndex: 0 },
            ]}
          >
            {[25, 50, 75].map((p) => (
              <View
                key={`h-${p}`}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: `${p}%`,
                  height: 1,
                  backgroundColor: theme.isDark ? "#1F2B4D" : "#D6E2CE",
                }}
              />
            ))}
            {[25, 50, 75].map((p) => (
              <View
                key={`v-${p}`}
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: `${p}%`,
                  width: 1,
                  backgroundColor: theme.isDark ? "#1F2B4D" : "#D6E2CE",
                }}
              />
            ))}
            <View
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: "42%",
                height: 8,
                backgroundColor: theme.isDark ? "#26345C" : "#F7E9C7",
              }}
            />
            <View
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: "58%",
                width: 8,
                backgroundColor: theme.isDark ? "#26345C" : "#F7E9C7",
              }}
            />
          </View>
        )}

        {Platform.OS === "web" && onDropPin
          ? React.createElement("div", {
              onClick: (event: any) => {
                const rect = event?.currentTarget?.getBoundingClientRect?.();
                if (!rect || rect.width <= 0 || rect.height <= 0) return;
                const rx = (event.clientX - rect.left) / rect.width;
                const ry = (event.clientY - rect.top) / rect.height;
                dropAtRatio(rx, ry);
              },
              style: {
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: "100%",
                cursor: "crosshair",
                zIndex: 1,
              },
            })
          : null}

        {dashedLineStyle ? <View pointerEvents="none" style={dashedLineStyle} /> : null}

        {buildings.map((b) => {
          const pos = toPct(b.lat, b.lng);
          const active = selectedBuildingId === b.id;
          const size = active ? 16 : 11;
          const markerStyle = {
            position: "absolute" as const,
            left: `${pos.x}%` as const,
            top: `${pos.y}%` as const,
            width: size,
            height: size,
            marginLeft: -size / 2,
            marginTop: -size / 2,
            borderRadius: size / 2,
            borderWidth: 2,
            borderColor: theme.card,
            backgroundColor: active ? theme.accent : theme.ink,
            zIndex: active ? 5 : 3,
          };
          if (!onSelectBuilding) {
            return (
              <View
                key={b.id}
                pointerEvents="none"
                accessibilityLabel={b.name}
                style={markerStyle}
              />
            );
          }
          return (
            <Pressable
              key={b.id}
              accessibilityRole="button"
              accessibilityLabel={b.name}
              accessibilityState={{ selected: active }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={(event) => {
                const anyEvent = event as any;
                if (typeof anyEvent?.stopPropagation === "function") anyEvent.stopPropagation();
                onSelectBuilding(b);
              }}
              style={markerStyle}
            />
          );
        })}

        {gPos ? (
          <View
            pointerEvents="none"
            accessibilityLabel="Your dropped pin"
            style={{
              position: "absolute",
              left: `${gPos.x}%`,
              top: `${gPos.y}%`,
              marginLeft: -12,
              marginTop: -26,
              zIndex: 4,
            }}
          >
            <CampusGearText size={20} style={{ lineHeight: 24 }}>📍</CampusGearText>
          </View>
        ) : null}

        {aPos ? (
          <View
            pointerEvents="none"
            accessibilityLabel="Actual location"
            style={{
              position: "absolute",
              left: `${aPos.x}%`,
              top: `${aPos.y}%`,
              marginLeft: -12,
              marginTop: -26,
              zIndex: 4,
            }}
          >
            <CampusGearText size={20} style={{ lineHeight: 24 }}>🎯</CampusGearText>
          </View>
        ) : null}
      </Pressable>

      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          marginTop: 6,
        }}
      >
        <CampusGearText size={12} color="muted" style={{ flex: 1 }}>
          {helperText}
        </CampusGearText>
        {Platform.OS !== "web" ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Open in OpenStreetMap"
            onPress={() => Linking.openURL(osmLinkUrl)}
          >
            <CampusGearText size={12} weight="600" style={{ color: theme.accent }}>
              Open in OSM ↗
            </CampusGearText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
