"use client";

// Lightweight interactive SVG + OpenStreetMap tile-backed campus map component.
// Works zero-dependency (no Leaflet/Mapbox bundle bloat) and supports pan-free
// pin placement for CampusGuessr as well as building marker inspection for CampusMap.

import { useCallback, useMemo, useRef, type MouseEvent } from "react";
import type { CampusBuilding } from "@/lib/api";

export type MapPin = { lat: number; lng: number };

type CampusOsmMapProps = {
  buildings: CampusBuilding[];
  selectedBuildingId?: string | null;
  onSelectBuilding?: (building: CampusBuilding) => void;
  guessPin?: MapPin | null;
  actualPin?: MapPin | null;
  userPin?: MapPin | null;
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

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export default function CampusOsmMap({
  buildings,
  selectedBuildingId,
  onSelectBuilding,
  guessPin,
  actualPin,
  userPin,
  onDropPin,
  height = 300,
  label = "Interactive campus map",
}: CampusOsmMapProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);

  const bounds = useMemo(
    () => computeBounds(buildings, [guessPin, actualPin, userPin]),
    [buildings, guessPin, actualPin, userPin],
  );

  const toPct = useCallback(
    (lat: number, lng: number) => {
      const x = ((lng - bounds.minLng) / Math.max(1e-6, bounds.maxLng - bounds.minLng)) * 100;
      const y = ((bounds.maxLat - lat) / Math.max(1e-6, bounds.maxLat - bounds.minLat)) * 100;
      return { x: Math.max(2, Math.min(98, x)), y: Math.max(4, Math.min(96, y)) };
    },
    [bounds],
  );

  const handleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!onDropPin || !boxRef.current) return;
      const rect = boxRef.current.getBoundingClientRect();
      const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const lng = bounds.minLng + rx * (bounds.maxLng - bounds.minLng);
      const lat = bounds.maxLat - ry * (bounds.maxLat - bounds.minLat);
      onDropPin({ lat, lng });
    },
    [bounds, onDropPin],
  );

  const osmEmbedUrl = useMemo(() => {
    const bbox = `${bounds.minLng.toFixed(5)}%2C${bounds.minLat.toFixed(5)}%2C${bounds.maxLng.toFixed(5)}%2C${bounds.maxLat.toFixed(5)}`;
    const mLat = ((bounds.minLat + bounds.maxLat) / 2).toFixed(5);
    const mLng = ((bounds.minLng + bounds.maxLng) / 2).toFixed(5);
    return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${mLat}%2C${mLng}`;
  }, [bounds]);

  const gPos = guessPin ? toPct(guessPin.lat, guessPin.lng) : null;
  const aPos = actualPin ? toPct(actualPin.lat, actualPin.lng) : null;

  return (
    <div style={{ display: "grid", gap: "0.4rem" }}>
      <div
        ref={boxRef}
        role={onDropPin ? "application" : "region"}
        aria-label={label}
        onClick={onDropPin ? handleClick : undefined}
        style={{
          position: "relative",
          width: "100%",
          height,
          borderRadius: 12,
          overflow: "hidden",
          border: "1px solid var(--border)",
          background: "var(--bg)",
          cursor: onDropPin ? "crosshair" : "default",
        }}
      >
        <iframe
          title={label}
          src={osmEmbedUrl}
          loading="lazy"
          referrerPolicy="no-referrer"
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            border: 0,
            pointerEvents: "none",
            opacity: 0.85,
          }}
        />
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
        >
          {gPos && aPos ? (
            <line
              x1={gPos.x}
              y1={gPos.y}
              x2={aPos.x}
              y2={aPos.y}
              stroke="var(--accent)"
              strokeWidth="0.9"
              strokeDasharray="2 1.5"
            />
          ) : null}
        </svg>

        {buildings.map((b) => {
          const pos = toPct(b.lat, b.lng);
          const active = selectedBuildingId === b.id;
          const distM = userPin ? Math.round(haversineMeters(userPin.lat, userPin.lng, b.lat, b.lng)) : null;
          return (
            <button
              key={b.id}
              type="button"
              title={`${b.name} (${b.category})${distM !== null ? ` — ${distM} m away` : ""}`}
              aria-label={b.name}
              onClick={(e) => {
                if (onSelectBuilding) {
                  e.stopPropagation();
                  onSelectBuilding(b);
                }
              }}
              style={{
                position: "absolute",
                left: `${pos.x}%`,
                top: `${pos.y}%`,
                transform: "translate(-50%, -50%)",
                width: active ? 16 : 11,
                height: active ? 16 : 11,
                borderRadius: "50%",
                border: "2px solid var(--card)",
                background: active ? "var(--accent)" : "var(--ink)",
                cursor: onSelectBuilding ? "pointer" : "crosshair",
                padding: 0,
              }}
            />
          );
        })}

        {gPos ? (
          <span
            aria-label="Your dropped pin"
            style={{
              position: "absolute",
              left: `${gPos.x}%`,
              top: `${gPos.y}%`,
              transform: "translate(-50%, -100%)",
              fontSize: 20,
              lineHeight: 1,
              pointerEvents: "none",
            }}
          >
            📍
          </span>
        ) : null}

        {aPos ? (
          <span
            aria-label="Actual location"
            style={{
              position: "absolute",
              left: `${aPos.x}%`,
              top: `${aPos.y}%`,
              transform: "translate(-50%, -100%)",
              fontSize: 20,
              lineHeight: 1,
              pointerEvents: "none",
            }}
          >
            🎯
          </span>
        ) : null}

        {userPin ? (() => {
          const uPos = toPct(userPin.lat, userPin.lng);
          return (
            <span
              aria-label="Your location"
              style={{
                position: "absolute",
                left: `${uPos.x}%`,
                top: `${uPos.y}%`,
                transform: "translate(-50%, -100%)",
                fontSize: 22,
                lineHeight: 1,
                pointerEvents: "none",
              }}
            >
              📍
            </span>
          );
        })() : null}
      </div>
      <p className="mod-panel-sub" style={{ margin: 0 }}>
        {onDropPin
          ? "Click anywhere on the map to drop your pin, or pick a building below."
          : "Tap any marker to highlight a building. Map data © OpenStreetMap contributors."}
      </p>
    </div>
  );
}
