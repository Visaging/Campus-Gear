// apps/site/lib/db.ts — minimal libSQL client stub for share page
// Replace with real libSQL connection when Phase D portal feeder is implemented

export async function createClient() {
  return {
    // Minimal client shape — the share page currently doesn't call DB methods
    // since it just returns static "welcome" content
  };
}
