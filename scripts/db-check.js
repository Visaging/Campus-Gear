// One-off DB inspection + migration applier for local dev.
// Usage: node scripts/db-check.js          -> list tables + row counts
//        node scripts/db-check.js --migrate -> apply migrations/001_initial.sql
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");

const dbPath = path.resolve(__dirname, "..", "data", "app.db");
const migrationPath = path.resolve(__dirname, "..", "services", "api", "migrations", "001_initial.sql");

const db = new DatabaseSync(dbPath);

if (process.argv.includes("--migrate")) {
  const sql = fs.readFileSync(migrationPath, "utf8");
  db.exec(sql);
  console.log("Migration applied:", migrationPath);
}

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
  .all()
  .map((r) => r.name);

console.log("Tables (" + tables.length + "):", tables.join(", ") || "(none)");

for (const t of tables) {
  const row = db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get();
  if (row.c > 0) console.log(`  ${t}: ${row.c} rows`);
}

db.close();
