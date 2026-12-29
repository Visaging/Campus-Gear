-- Phase G v2: streak gamification / XP perks.
-- Applied on every startup (idempotent ALTER ... ADD COLUMN IF NOT EXISTS logic).
ALTER TABLE streaks ADD COLUMN claimed_perks TEXT DEFAULT '';
