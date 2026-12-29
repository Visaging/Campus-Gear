// Database backup utility for Project Idk (Phase I).
// Usage:
//   node scripts/backup.js                    -> snapshot data/app.db into data/backups/ (keeps last 7)
//                                                and optionally upload a copy offsite
//   node scripts/backup.js --restore <file>   -> replace data/app.db with a backup (STOP THE API FIRST)
// Env overrides:
//   DB_BACKUP_DIR   backup directory (default: data/backups)
//   DB_BACKUP_KEEP  how many backups to keep (default: 7)
// Offsite upload (daily cron — Phase I "DB backups"):
//   SUPABASE_URL + (SUPABASE_SERVICE_KEY | SUPABASE_SERVICE_ROLE_KEY)
//     -> PUT {SUPABASE_URL}/storage/v1/object/{SUPABASE_BACKUP_BUCKET|backups}/app-<ts>.db
//   BACKUP_UPLOAD_URL (S3/R2/Oracle Object Storage presigned PUT URL; a "{filename}"
//     placeholder is replaced, otherwise "/<filename>" is appended) [+ BACKUP_UPLOAD_TOKEN]
//   When none of these are set the offsite step is skipped.
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const dbPath = path.join(root, "data", "app.db");
const backupDir = process.env.DB_BACKUP_DIR
  ? path.resolve(process.env.DB_BACKUP_DIR)
  : path.join(root, "data", "backups");
const keep = Number.parseInt(process.env.DB_BACKUP_KEEP ?? "7", 10) || 7;

// ── Restore mode ────────────────────────────────────────────────────────────
const restoreIdx = process.argv.indexOf("--restore");
if (restoreIdx !== -1) {
  const source = process.argv[restoreIdx + 1];
  if (!source) {
    console.error("Usage: node scripts/backup.js --restore <backup-file>");
    process.exit(1);
  }
  if (!fs.existsSync(source)) {
    console.error("Backup file not found:", source);
    process.exit(1);
  }
  // Validate the backup is a readable SQLite database before overwriting anything.
  try {
    const probe = new DatabaseSync(source, { readOnly: true });
    try {
      probe.prepare("SELECT name FROM sqlite_master LIMIT 1").all();
    } finally {
      probe.close();
    }
  } catch (err) {
    console.error("Restore file is not a valid SQLite database:", err.message);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  if (fs.existsSync(dbPath)) {
    const safety = dbPath + ".pre-restore";
    fs.copyFileSync(dbPath, safety);
    console.log("Current database saved to:", safety);
  }
  // Remove stale WAL sidecar files so the restored file is what SQLite opens.
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = dbPath + suffix;
    if (fs.existsSync(sidecar)) fs.rmSync(sidecar);
  }
  fs.copyFileSync(source, dbPath);
  console.log("Restored", source, "->", dbPath);
  console.log("Remember to restart the API service.");
  process.exit(0);
}

// ── Backup mode ─────────────────────────────────────────────────────────────
if (!fs.existsSync(dbPath)) {
  console.error("Database not found:", dbPath);
  process.exit(1);
}
fs.mkdirSync(backupDir, { recursive: true });

// Timestamp like 2025-01-15-22-41-09 (sorts lexicographically).
const stamp = new Date()
  .toISOString()
  .replace(/[:T]/g, "-")
  .replace(/\..+$/, "");
const dest = path.join(backupDir, `app-${stamp}.db`);

// VACUUM INTO gives a consistent, compacted snapshot even while the API is
// writing (safe with WAL). Fall back to a raw file copy if it fails.
let mode = "vacuum";
try {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
} catch (err) {
  console.warn("VACUUM INTO failed (" + err.message + "); falling back to file copy");
  fs.copyFileSync(dbPath, dest);
  mode = "copy";
}

// Verify the backup is readable and report table count.
const check = new DatabaseSync(dest, { readOnly: true });
let tableCount = 0;
try {
  tableCount = check
    .prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'")
    .get().c;
} finally {
  check.close();
}

// Prune oldest backups beyond `keep`.
const backups = fs
  .readdirSync(backupDir)
  .filter((f) => /^app-.*\.db$/.test(f))
  .sort();
const excess = backups.slice(0, Math.max(0, backups.length - keep));
for (const f of excess) fs.rmSync(path.join(backupDir, f));

const sizeKb = (fs.statSync(dest).size / 1024).toFixed(1);
console.log(`Backup created (${mode}): ${dest}`);
console.log(`  size: ${sizeKb} KB, tables: ${tableCount}`);
if (excess.length > 0) console.log(`  pruned ${excess.length} old backup(s), keeping last ${keep}`);
console.log(`  total backups now: ${backups.length - excess.length}`);
console.log("Restore with: node scripts/backup.js --restore <backup-file>");

// ── Optional offsite upload (daily copy to Supabase Storage / R2 / Oracle) ──
async function uploadBackup(file) {
  const fileName = path.basename(file);
  const supabaseUrl = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
  const supabaseKey =
    process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const genericUrl = process.env.BACKUP_UPLOAD_URL ?? "";

  const headers = { "Content-Type": "application/octet-stream" };
  let target;
  if (supabaseUrl && supabaseKey) {
    const bucket = process.env.SUPABASE_BACKUP_BUCKET || "backups";
    target = `${supabaseUrl}/storage/v1/object/${bucket}/${fileName}`;
    headers.Authorization = `Bearer ${supabaseKey}`;
    headers.apikey = supabaseKey;
    headers["x-upsert"] = "true";
    headers["cache-control"] = "no-cache";
  } else if (genericUrl) {
    target = genericUrl.includes("{filename}")
      ? genericUrl.replaceAll("{filename}", encodeURIComponent(fileName))
      : `${genericUrl.replace(/\/+$/, "")}/${encodeURIComponent(fileName)}`;
    const token = process.env.BACKUP_UPLOAD_TOKEN || "";
    if (token) headers.Authorization = `Bearer ${token}`;
  } else {
    console.log(
      "  offsite upload: skipped (set SUPABASE_URL + SUPABASE_SERVICE_KEY, or BACKUP_UPLOAD_URL)"
    );
    return;
  }

  const body = fs.readFileSync(file);
  const res = await fetch(target, { method: "PUT", headers, body });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `upload failed (${res.status} ${res.statusText})${detail ? ": " + detail.slice(0, 300) : ""}`
    );
  }
  console.log(`  offsite upload: ${target}`);
}

(async () => {
  try {
    await uploadBackup(dest);
  } catch (err) {
    console.error("Offsite backup upload failed:", err.message);
    process.exitCode = 1;
  }
})();
