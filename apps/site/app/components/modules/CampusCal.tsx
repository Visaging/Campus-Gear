"use client";

// CampusCal — club fests, workshops and deadlines on one shared calendar.

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { createCalEvent, getCalEvents, getCalExportUrl, type CalEvent } from "@/lib/api";
import { EmptyBlock, ErrorNote, Loading, Panel, ShareBlock, SuccessNote, formatWhen, messageFrom, type ModuleViewProps } from "./_ui";

/** Accepts "YYYY-MM-DD HH:MM" (local time) or any parsable date string; returns ISO or null. */
function parseWhen(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const local = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(trimmed);
  if (local) {
    const [, y, mo, d, h, mi] = local;
    const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/** Chronological order by start time; events without a parsable start go last. */
function sortByStart(list: CalEvent[]): CalEvent[] {
  const time = (ev: CalEvent) => {
    const t = new Date(ev.starts_at).getTime();
    return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
  };
  return [...list].sort((a, b) => time(a) - time(b));
}

export default function CampusCal({ token, user }: ModuleViewProps) {
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [clubName, setClubName] = useState("");
  const [title, setTitle] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [location, setLocation] = useState("");
  const [description, setDescription] = useState("");
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rsvps, setRsvps] = useState<string[]>([]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("campuscal_rsvps");
      if (raw) setRsvps(JSON.parse(raw) as string[]);
    } catch {
      // Ignore storage errors in private browsing.
    }
  }, []);

  const toggleRsvp = useCallback((id: string) => {
    setRsvps((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        window.localStorage.setItem("campuscal_rsvps", JSON.stringify(next));
      } catch {
        // Ignore storage errors in private browsing.
      }
      return next;
    });
  }, []);

  const clashIds = useMemo(() => {
    const ids = new Set<string>();
    const windows = events.map((ev) => {
      const s = new Date(ev.starts_at).getTime();
      const eRaw = ev.ends_at ? new Date(ev.ends_at).getTime() : s + 3600_000;
      const e = Number.isFinite(eRaw) && eRaw > s ? eRaw : s + 3600_000;
      return { id: ev.id, s, e };
    });
    for (let i = 0; i < windows.length; i++) {
      for (let j = i + 1; j < windows.length; j++) {
        if (Number.isFinite(windows[i].s) && Number.isFinite(windows[j].s) && windows[i].s < windows[j].e && windows[j].s < windows[i].e) {
          ids.add(windows[i].id);
          ids.add(windows[j].id);
        }
      }
    }
    return ids;
  }, [events]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getCalEvents();
      setEvents(sortByStart(res.events));
    } catch (err) {
      setError(messageFrom(err, "Couldn't load the calendar."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (adding) return;
      const club = clubName.trim();
      if (!club) {
        setFormError("Enter the club or organizer name.");
        return;
      }
      const cleanTitle = title.trim();
      if (!cleanTitle) {
        setFormError("Enter an event title.");
        return;
      }
      const startIso = parseWhen(startsAt);
      if (!startIso) {
        setFormError("Enter when the event starts — e.g. 2026-03-15 17:00.");
        return;
      }
      let endIso: string | undefined;
      if (endsAt.trim()) {
        const parsedEnd = parseWhen(endsAt);
        if (!parsedEnd) {
          setFormError("Enter a valid end time — e.g. 2026-03-15 19:00.");
          return;
        }
        endIso = parsedEnd;
      }

      setAdding(true);
      setFormError(null);
      setNotice(null);
      try {
        const res = await createCalEvent(token, {
          club_name: club,
          title: cleanTitle,
          description: description.trim() || undefined,
          starts_at: startIso,
          ends_at: endIso,
          location: location.trim() || undefined,
          is_public: true,
        });
        setEvents((prev) => sortByStart([res.event, ...prev]));
        setClubName("");
        setTitle("");
        setStartsAt("");
        setEndsAt("");
        setLocation("");
        setDescription("");
        setNotice(`"${res.event.title}" added to the calendar.`);
      } catch (err) {
        setFormError(messageFrom(err, "Couldn't add that event. Try again."));
      } finally {
        setAdding(false);
      }
    },
    [adding, clubName, description, endsAt, location, startsAt, title, token],
  );

  return (
    <div className="mod-stack">
      <Panel title="Add an event" subtitle="Club fests, workshops and deadlines — one shared calendar for campus.">
        <form onSubmit={handleAdd} noValidate>
          <div className="mod-field-row">
            <div className="field">
              <label className="field-label" htmlFor="cal-club">
                Club / organizer
              </label>
              <input
                id="cal-club"
                className="input"
                type="text"
                placeholder="Club or organizer name"
                value={clubName}
                onChange={(e) => setClubName(e.target.value)}
                maxLength={120}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="cal-title">
                Event title
              </label>
              <input
                id="cal-title"
                className="input"
                type="text"
                placeholder="Event title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={160}
                required
              />
            </div>
          </div>
          <div className="mod-field-row">
            <div className="field">
              <label className="field-label" htmlFor="cal-starts">
                Starts at
              </label>
              <input
                id="cal-starts"
                className="input"
                type="text"
                placeholder="Starts at — e.g. 2026-03-15 17:00"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="cal-ends">
                Ends at
              </label>
              <input
                id="cal-ends"
                className="input"
                type="text"
                placeholder="Ends at (optional) — e.g. 2026-03-15 19:00"
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cal-location">
              Location
            </label>
            <input
              id="cal-location"
              className="input"
              type="text"
              placeholder="Location (optional) — e.g. Block 7 Auditorium"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              maxLength={160}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cal-description">
              Description
            </label>
            <textarea
              id="cal-description"
              className="input"
              rows={2}
              placeholder="Description (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div aria-live="polite">
            <ErrorNote message={formError} />
          </div>
          <div className="mod-actions">
            <button type="submit" className="btn-primary" disabled={adding}>
              {adding ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Adding…
                </>
              ) : (
                "Add event"
              )}
            </button>
          </div>
          <SuccessNote message={notice} />
        </form>
      </Panel>

      <Panel title="Upcoming events" subtitle={`${events.length} event${events.length === 1 ? "" : "s"} on the calendar${clashIds.size > 0 ? ` · ⚠ ${clashIds.size} overlapping` : ""}`}>
        <div className="mod-actions" style={{ marginBottom: "0.75rem" }}>
          <a className="btn-outline" href={getCalExportUrl()} download="campuscal.ics">
            Export .ics calendar
          </a>
        </div>
        {loading ? (
          <Loading label="Loading events…" />
        ) : error ? (
          <>
            <ErrorNote message={error} />
            <div className="mod-actions">
              <button type="button" className="btn-outline" onClick={() => void load()}>
                Try again
              </button>
            </div>
          </>
        ) : events.length === 0 ? (
          <EmptyBlock icon="📅" title="No events yet">
            <p>Nothing on the calendar — add the first event above.</p>
          </EmptyBlock>
        ) : (
          <ul className="mod-list">
            {events.map((event) => (
              <li key={event.id} className="card panel-print mod-item">
                <div className="mod-item-head">
                  <div>
                    <h3 className="mod-item-title">{event.title}</h3>
                    <p className="mod-panel-sub">{event.club_name}</p>
                  </div>
                  <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
                    {clashIds.has(event.id) ? <span className="artifact-pill">⚠ Time clash</span> : null}
                    <span className="badge">{event.is_public ? "Public" : "Private"}</span>
                  </div>
                </div>
                {event.description ? <p className="mod-item-desc">{event.description}</p> : null}
                <dl className="account-grid">
                  <div className="account-row">
                    <dt>When</dt>
                    <dd>
                      {formatWhen(event.starts_at)}
                      {event.ends_at && event.ends_at !== event.starts_at ? ` → ${formatWhen(event.ends_at)}` : ""}
                    </dd>
                  </div>
                  <div className="account-row">
                    <dt>Where</dt>
                    <dd>{event.location || "TBA"}</dd>
                  </div>
                </dl>
                <div className="mod-actions">
                  <button
                    type="button"
                    className={rsvps.includes(event.id) ? "btn-primary" : "btn-outline"}
                    aria-pressed={rsvps.includes(event.id)}
                    onClick={() => toggleRsvp(event.id)}
                  >
                    {rsvps.includes(event.id) ? "Going / Reminder on ✓" : "RSVP / Remind me"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <ShareBlock shareType="cal_card" refId={user.id} ownerId={user.id} label="Share event calendar" />
    </div>
  );
}
