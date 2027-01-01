import type { PortalRecord, PortalSnapshot } from "@/lib/api";
import { formatWhen } from "./modules/_ui";

export function PortalSnapshotList({ snapshots }: { snapshots: PortalSnapshot[] }) {
  return (
    <ul className="mod-list">
      {snapshots.map((item) => (
        <li key={item.id} className="card panel-print mod-item">
          <div className="mod-item-head">
            <h3 className="mod-item-title">{item.type}</h3>
            <span className="badge">{formatWhen(item.created_at)}</span>
          </div>
          <PortalRecords snapshot={item} />
        </li>
      ))}
    </ul>
  );
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function describe(row: PortalRecord) {
  const { attendance_pct, attended, delivered, marks, max_marks } = row;
  const parts: string[] = [];
  const percent = Number.isFinite(attendance_pct) ? `${attendance_pct}%` : "";
  const count = Number.isFinite(attended) && Number.isFinite(delivered) ? `${attended}/${delivered}` : "";
  if (percent || count) parts.push(`Attendance: ${[percent, count].filter(Boolean).join(" · ")}`);
  if (Number.isFinite(marks)) parts.push(`Marks: ${marks}${Number.isFinite(max_marks) ? `/${max_marks}` : ""}`);
  if (text(row.grade)) parts.push(`Grade: ${text(row.grade)}`);
  return parts.join(" · ");
}

/** Academic rows belong only in authenticated views, never in a portal share card. */
export default function PortalRecords({ snapshot }: { snapshot: PortalSnapshot }) {
  const { payload, field_a, field_b, note } = snapshot;
  const rows = new Map<string, { subject: string; details: string }>();
  // Pasted marks and some dashboards repeat the same rows in both arrays.
  for (const list of [payload?.records, payload?.marks]) {
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const subject = text(row.subject) || text(row.course) || text(row.code);
      const details = describe(row);
      if (!subject || !details) continue;
      const key = JSON.stringify([subject, text(row.code), row.semester, details]);
      rows.set(key, { subject, details });
    }
  }

  return (
    <>
      {(field_a || field_b) && <p className="mod-item-text">{[field_a, field_b].filter(Boolean).join(" → ")}</p>}
      {note && <p className="mod-panel-sub">{note}</p>}
      {rows.size > 0 && (
        <dl className="account-grid">
          {Array.from(rows, ([key, row]) => (
            <div key={key} className="account-row">
              <dt>{row.subject}</dt>
              <dd>{row.details}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
