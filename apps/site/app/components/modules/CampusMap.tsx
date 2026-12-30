"use client";

// CampusMap — every building on campus with tips and coordinates.

import { useCallback, useEffect, useMemo, useState } from "react";
import { getCampusBuildings, type CampusBuildingsResponse } from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, messageFrom, type ModuleViewProps } from "./_ui";
import CampusOsmMap from "./CampusOsmMap";

export default function CampusMap({ user }: ModuleViewProps) {
  const [data, setData] = useState<CampusBuildingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<string>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [bookmarked, setBookmarked] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await getCampusBuildings());
    } catch (err) {
      setError(messageFrom(err, "Couldn't load the campus map."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    try {
      const raw = window.localStorage.getItem("campusmap_bookmarks");
      if (raw) setBookmarked(new Set(JSON.parse(raw)));
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, [load]);

  const categories = useMemo(() => {
    if (!data) return [] as string[];
    const seen: string[] = [];
    for (const building of data.buildings) {
      if (building.category && !seen.includes(building.category)) seen.push(building.category);
    }
    return seen;
  }, [data]);

  const visible = useMemo(() => {
    if (!data) return [];
    if (category === "all") return data.buildings;
    return data.buildings.filter((b) => b.category === category);
  }, [category, data]);

  const toggleBookmark = useCallback((id: string) => {
    setBookmarked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      try {
        window.localStorage.setItem("campusmap_bookmarks", JSON.stringify([...next]));
      } catch {
        // Ignore storage errors in private browsing.
      }
      return next;
    });
  }, []);

  const bookmarkedCount = bookmarked.size;
  const selectedBuilding = data?.buildings.find((b) => b.id === selectedId) ?? null;

  if (loading) return <Loading label="Loading the campus map…" />;

  if (error || !data) {
    return (
      <Panel title="CampusMap">
        <ErrorNote message={error ?? "Couldn't load the campus map."} />
        <div className="mod-actions">
          <button type="button" className="btn-outline" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </Panel>
    );
  }

  return (
    <div className="mod-stack">
      <Panel
        title={data.campus}
        subtitle={`${data.buildings.length} building${data.buildings.length === 1 ? "" : "s"} mapped`}
      >
        <div style={{ marginBottom: "0.9rem" }}>
          <CampusOsmMap
            buildings={visible}
            selectedBuildingId={selectedId}
            onSelectBuilding={(b) => setSelectedId(b.id)}
            height={320}
            label={`${data.campus} interactive map`}
          />
        </div>
        {categories.length > 0 ? (
          <div className="chip-row" role="group" aria-label="Filter buildings by category">
            <button type="button" className="chip" aria-pressed={category === "all"} onClick={() => setCategory("all")}>
              All
            </button>
            {categories.map((item) => (
              <button
                key={item}
                type="button"
                className="chip"
                aria-pressed={category === item}
                onClick={() => setCategory(item)}
              >
                {item}
              </button>
            ))}
          </div>
        ) : null}
        {bookmarkedCount > 0 ? (
          <div className="mod-actions" style={{ marginTop: "0.5rem" }}>
            <span className="badge artifact-pill--ok">{bookmarkedCount} bookmarked building{bookmarkedCount === 1 ? "" : "s"}</span>
          </div>
        ) : null}
      </Panel>

      {visible.length === 0 ? (
        <Panel>
          <EmptyBlock icon="🗺️" title="No buildings here yet">
            <p>Campus buildings will show up here once they are seeded.</p>
          </EmptyBlock>
        </Panel>
      ) : (
        <ul className="mod-list mod-grid">
          {visible.map((building) => (
            <li
              key={building.id}
              className="card panel-print mod-item"
              style={selectedId === building.id ? { borderColor: "var(--accent)" } : undefined}
            >
              <div className="mod-item-head">
                <h3 className="mod-item-title">{building.name}</h3>
                <span className="badge">{building.category}</span>
              </div>
              {building.description ? <p className="mod-item-desc">{building.description}</p> : null}
              {building.tips.length > 0 ? (
                <ul className="artifact-bullets">
                  {building.tips.map((tip, index) => (
                    <li key={index}>{tip}</li>
                  ))}
                </ul>
              ) : null}
              <p className="mod-panel-sub">
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "0.15rem 0.45rem", marginRight: "0.5rem" }}
                  onClick={() => setSelectedId(building.id)}
                >
                  Highlight on map
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "0.15rem 0.45rem", marginRight: "0.5rem" }}
                  onClick={() => toggleBookmark(building.id)}
                >
                  {bookmarked.has(building.id) ? "Bookmarked ★" : "Bookmark ☆"}
                </button>
                <a
                  className="artifact-link"
                  href={`https://www.openstreetmap.org/?mlat=${building.lat}&mlon=${building.lng}#map=18/${building.lat}/${building.lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open in OSM ↗
                </a>
              </p>
            </li>
          ))}
        </ul>
      )}

      {selectedBuilding ? (
        <Panel title="Building details" subtitle="Tap any building above to see its full details.">
          <ul className="mod-list">
            <li key={selectedBuilding.id} className="card panel-print mod-item">
              <div className="mod-item-head">
                <h3 className="mod-item-title">{selectedBuilding.name}</h3>
                <span className="badge">{selectedBuilding.category}</span>
              </div>
              {selectedBuilding.description ? <p className="mod-item-desc">{selectedBuilding.description}</p> : null}
              <dl className="account-grid">
                <div className="account-row">
                  <dt>Latitude</dt>
                  <dd>{selectedBuilding.lat.toFixed(4)}</dd>
                </div>
                <div className="account-row">
                  <dt>Longitude</dt>
                  <dd>{selectedBuilding.lng.toFixed(4)}</dd>
                </div>
              </dl>
              {selectedBuilding.tips.length > 0 ? (
                <ul className="artifact-bullets">
                  {selectedBuilding.tips.map((tip, index) => (
                    <li key={index}>{tip}</li>
                  ))}
                </ul>
              ) : null}
              <div className="mod-actions">
                <a
                  className="btn-primary"
                  href={`https://www.openstreetmap.org/?mlat=${selectedBuilding.lat}&mlon=${selectedBuilding.lng}#map=18/${selectedBuilding.lat}/${selectedBuilding.lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open in OSM ↗
                </a>
              </div>
            </li>
          </ul>
        </Panel>
      ) : null}

      <ShareBlock shareType="campus_map" refId={user.id} ownerId={user.id} label="Share campus map" />
    </div>
  );
}
