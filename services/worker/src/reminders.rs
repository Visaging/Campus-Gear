//! D4 — Reminder cron: streaks, calendar events, quests, and opportunity
//! deadlines → Expo Push notifications.
//!
//! Runs every 6 hours (see `.github/workflows/worker.yml`). Pushes are
//! deduplicated through `reminder_log` (UNIQUE user_id + kind + ref_id) so a
//! user only receives one notification per reminder, ever. If a push fails the
//! log row is removed so the next run retries it.

use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde_json::{json, Value};

use crate::db::{BoxError, DbPool};
use crate::util::{stable_id, truncate_chars};

const EXPO_PUSH_URL: &str = "https://exp.host/--/api/v2/push/send";

#[derive(Debug, Clone)]
struct PushTarget {
    user_id: String,
    token: String,
}

#[derive(Debug, Default)]
struct ReminderStats {
    sent: usize,
    deduped: usize,
    failed: usize,
}

#[derive(Debug)]
struct CalEvent {
    id: String,
    title: String,
    description: String,
    starts_at: String,
    location: String,
}

/// Entry point for `send-reminders [--within-minutes 60]`.
pub async fn run(db: &DbPool, within_minutes: i64) -> Result<(), BoxError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()?;
    let now = Utc::now();
    let cutoff = now + Duration::minutes(within_minutes.max(1));
    let mut stats = ReminderStats::default();

    send_calendar_reminders(db, &client, now, cutoff, &mut stats).await?;
    send_opportunity_reminders(db, &client, now, cutoff, &mut stats).await?;
    send_streak_reminders(db, &client, now, &mut stats).await?;
    send_quest_reminders(db, &client, now, cutoff, &mut stats).await?;

    tracing::info!(
        within_minutes,
        sent = stats.sent,
        deduped = stats.deduped,
        failed = stats.failed,
        "reminders: run finished"
    );
    Ok(())
}

async fn load_push_targets(db: &DbPool) -> Result<Vec<PushTarget>, BoxError> {
    let mut rows = db
        .query(
            "SELECT DISTINCT user_id, push_token FROM devices WHERE push_token IS NOT NULL AND push_token != ''",
            Vec::<libsql::Value>::new(),
        )
        .await?;
    let mut targets = Vec::new();
    while let Some(row) = rows.next().await? {
        let user_id = row.get::<String>(0).unwrap_or_default();
        let token = row.get::<String>(1).unwrap_or_default();
        if user_id.is_empty() || token.is_empty() {
            continue;
        }
        targets.push(PushTarget { user_id, token });
    }
    Ok(targets)
}

// ── Calendar events (global public events) ─────────────────────────────────

async fn send_calendar_reminders(
    db: &DbPool,
    client: &reqwest::Client,
    now: DateTime<Utc>,
    cutoff: DateTime<Utc>,
    stats: &mut ReminderStats,
) -> Result<(), BoxError> {
    let today = now.format("%Y-%m-%d").to_string();
    let mut rows = db
        .query(
            "SELECT id, title, description, starts_at, location FROM cal_events \
             WHERE is_public = 1 AND substr(starts_at, 1, 10) >= ?1",
            libsql::params![today],
        )
        .await?;
    let mut events = Vec::new();
    while let Some(row) = rows.next().await? {
        let event = CalEvent {
            id: row.get::<String>(0).unwrap_or_default(),
            title: row.get::<String>(1).unwrap_or_default(),
            description: row.get::<String>(2).unwrap_or_default(),
            starts_at: row.get::<String>(3).unwrap_or_default(),
            location: row.get::<String>(4).unwrap_or_default(),
        };
        if event.id.is_empty() || event.title.is_empty() {
            continue;
        }
        if event_in_window(&event.starts_at, now, cutoff) {
            events.push(event);
        }
    }
    if events.is_empty() {
        return Ok(());
    }

    let targets = load_push_targets(db).await?;
    for event in &events {
        let when = format_when(&event.starts_at);
        let mut body = if event.description.trim().is_empty() {
            format!("Starts {when}")
        } else {
            format!("Starts {when} — {}", truncate_chars(event.description.trim(), 140))
        };
        if !event.location.trim().is_empty() {
            body.push_str(&format!(" @ {}", truncate_chars(event.location.trim(), 60)));
        }
        let title = format!("Upcoming event: {}", truncate_chars(&event.title, 80));
        let data = json!({
            "type": "cal_event",
            "event_id": event.id,
            "starts_at": event.starts_at,
        });
        for target in &targets {
            deliver(
                db,
                client,
                stats,
                target,
                "cal",
                &event.id,
                &title,
                &body,
                &data,
            )
            .await;
        }
    }
    Ok(())
}

// ── Opportunity deadlines ──────────────────────────────────────────────────

async fn send_opportunity_reminders(
    db: &DbPool,
    client: &reqwest::Client,
    now: DateTime<Utc>,
    cutoff: DateTime<Utc>,
    stats: &mut ReminderStats,
) -> Result<(), BoxError> {
    let mut rows = db
        .query(
            "SELECT m.id, m.user_id, d.push_token, o.id, o.title, o.deadline \
             FROM opp_matches m \
             JOIN opportunities o ON o.id = m.opportunity_id \
             JOIN devices d ON d.user_id = m.user_id \
             WHERE m.is_notified = 0 \
               AND o.deadline IS NOT NULL AND o.deadline != '' \
               AND d.push_token IS NOT NULL AND d.push_token != ''",
            Vec::<libsql::Value>::new(),
        )
        .await?;

    let today = now.date_naive();
    let last = cutoff.date_naive();
    let mut pending = Vec::new();
    while let Some(row) = rows.next().await? {
        let match_id = row.get::<String>(0).unwrap_or_default();
        let user_id = row.get::<String>(1).unwrap_or_default();
        let token = row.get::<String>(2).unwrap_or_default();
        let opp_id = row.get::<String>(3).unwrap_or_default();
        let opp_title = row.get::<String>(4).unwrap_or_default();
        let deadline = row.get::<String>(5).unwrap_or_default();
        if match_id.is_empty()
            || user_id.is_empty()
            || token.is_empty()
            || opp_id.is_empty()
            || !deadline_in_window(&deadline, today, last)
        {
            continue;
        }
        pending.push((match_id, PushTarget { user_id, token }, opp_id, opp_title, deadline));
    }

    for (match_id, target, opp_id, opp_title, deadline) in pending {
        let days = NaiveDate::parse_from_str(deadline.trim(), "%Y-%m-%d")
            .map(|d| (d - today).num_days())
            .unwrap_or(0);
        let title = format!("Deadline soon: {}", truncate_chars(&opp_title, 80));
        let body = if days <= 0 {
            "Closes today — apply now!".to_string()
        } else if days == 1 {
            "Closes tomorrow — apply now!".to_string()
        } else {
            format!("Closes in {days} days ({deadline})")
        };
        let data = json!({
            "type": "opportunity",
            "opportunity_id": opp_id,
            "deadline": deadline,
        });

        match claim_reminder(db, &target.user_id, "opportunity", &opp_id).await {
            Ok(Some(claim_id)) => match send_expo_push(client, &target.token, &title, &body, Some(&data)).await {
                Ok(()) => {
                    stats.sent += 1;
                    mark_opportunity_notified(db, &match_id).await;
                    tracing::info!(user_id = %target.user_id, opportunity_id = %opp_id, "reminder sent (opportunity)");
                }
                Err(e) => {
                    stats.failed += 1;
                    release_reminder(db, &claim_id).await;
                    tracing::warn!(user_id = %target.user_id, error = %e, "reminder push failed; will retry");
                }
            },
            Ok(None) => {
                stats.deduped += 1;
                mark_opportunity_notified(db, &match_id).await;
            }
            Err(e) => {
                stats.failed += 1;
                tracing::warn!(user_id = %target.user_id, error = %e, "reminder dedupe check failed");
            }
        }
    }
    Ok(())
}

async fn mark_opportunity_notified(db: &DbPool, match_id: &str) {
    if let Err(e) = db
        .execute(
            "UPDATE opp_matches SET is_notified = 1 WHERE id = ?1",
            libsql::params![match_id.to_string()],
        )
        .await
    {
        tracing::warn!(match_id, error = %e, "reminders: failed to mark opportunity notified");
    }
}

// ── Streaks ────────────────────────────────────────────────────────────────

async fn send_streak_reminders(
    db: &DbPool,
    client: &reqwest::Client,
    now: DateTime<Utc>,
    stats: &mut ReminderStats,
) -> Result<(), BoxError> {
    let mut rows = db
        .query(
            "SELECT s.user_id, s.current_streak, d.push_token \
             FROM streaks s \
             JOIN devices d ON d.user_id = s.user_id \
             WHERE s.current_streak > 0 \
               AND d.push_token IS NOT NULL AND d.push_token != '' \
               AND date(s.last_activity_at) < date('now')",
            Vec::<libsql::Value>::new(),
        )
        .await?;

    let today_key = now.format("%Y-%m-%d").to_string();
    let mut pending = Vec::new();
    while let Some(row) = rows.next().await? {
        let user_id = row.get::<String>(0).unwrap_or_default();
        let streak = row.get::<i64>(1).unwrap_or(0);
        let token = row.get::<String>(2).unwrap_or_default();
        if user_id.is_empty() || token.is_empty() || streak <= 0 {
            continue;
        }
        pending.push((PushTarget { user_id, token }, streak));
    }

    for (target, streak) in pending {
        let title = "Keep your streak alive".to_string();
        let body = format!(
            "Your {streak}-day streak has no activity today — finish a quest to keep it going."
        );
        let data = json!({"type": "streak", "current_streak": streak});
        deliver(
            db,
            client,
            stats,
            &target,
            "streak",
            &today_key,
            &title,
            &body,
            &data,
        )
        .await;
    }
    Ok(())
}

// ── Quests due soon ────────────────────────────────────────────────────────

async fn send_quest_reminders(
    db: &DbPool,
    client: &reqwest::Client,
    now: DateTime<Utc>,
    cutoff: DateTime<Utc>,
    stats: &mut ReminderStats,
) -> Result<(), BoxError> {
    let mut rows = db
        .query(
            "SELECT q.id, q.user_id, q.title, q.due_at, d.push_token \
             FROM quests q \
             JOIN devices d ON d.user_id = q.user_id \
             WHERE q.is_completed = 0 \
               AND q.due_at IS NOT NULL AND q.due_at != '' \
               AND d.push_token IS NOT NULL AND d.push_token != ''",
            Vec::<libsql::Value>::new(),
        )
        .await?;

    let mut pending = Vec::new();
    while let Some(row) = rows.next().await? {
        let quest_id = row.get::<String>(0).unwrap_or_default();
        let user_id = row.get::<String>(1).unwrap_or_default();
        let title = row.get::<String>(2).unwrap_or_default();
        let due_at = row.get::<String>(3).unwrap_or_default();
        let token = row.get::<String>(4).unwrap_or_default();
        if quest_id.is_empty()
            || user_id.is_empty()
            || token.is_empty()
            || !due_in_window(&due_at, now, cutoff)
        {
            continue;
        }
        pending.push((quest_id, PushTarget { user_id, token }, title, due_at));
    }

    for (quest_id, target, quest_title, due_at) in pending {
        let title = format!("Quest due: {}", truncate_chars(&quest_title, 80));
        let body = format!("Due {}. Knock it out before it expires!", format_when(&due_at));
        let data = json!({"type": "quest", "quest_id": quest_id, "due_at": due_at});
        deliver(
            db,
            client,
            stats,
            &target,
            "quest",
            &quest_id,
            &title,
            &body,
            &data,
        )
        .await;
    }
    Ok(())
}

// ── Dedupe + delivery ──────────────────────────────────────────────────────

fn reminder_id(user_id: &str, kind: &str, ref_id: &str) -> String {
    stable_id("rem", &format!("{user_id}|{kind}|{ref_id}"))
}

/// Claim a reminder slot. Returns `Some(claim_id)` when this is the first time
/// we try to send it, `None` when it was already sent.
async fn claim_reminder(
    db: &DbPool,
    user_id: &str,
    kind: &str,
    ref_id: &str,
) -> Result<Option<String>, BoxError> {
    let id = reminder_id(user_id, kind, ref_id);
    let changed = db
        .execute(
            "INSERT OR IGNORE INTO reminder_log (id, user_id, kind, ref_id) VALUES (?1, ?2, ?3, ?4)",
            libsql::params![
                id.clone(),
                user_id.to_string(),
                kind.to_string(),
                ref_id.to_string()
            ],
        )
        .await?;
    Ok((changed > 0).then_some(id))
}

/// Delete a claim after a failed push so the next run retries it.
async fn release_reminder(db: &DbPool, claim_id: &str) {
    if let Err(e) = db
        .execute(
            "DELETE FROM reminder_log WHERE id = ?1",
            libsql::params![claim_id.to_string()],
        )
        .await
    {
        tracing::warn!(claim_id, error = %e, "reminders: failed to release claim");
    }
}

#[allow(clippy::too_many_arguments)]
async fn deliver(
    db: &DbPool,
    client: &reqwest::Client,
    stats: &mut ReminderStats,
    target: &PushTarget,
    kind: &str,
    ref_id: &str,
    title: &str,
    body: &str,
    data: &Value,
) {
    match claim_reminder(db, &target.user_id, kind, ref_id).await {
        Ok(Some(claim_id)) => match send_expo_push(client, &target.token, title, body, Some(data)).await {
            Ok(()) => {
                stats.sent += 1;
                tracing::info!(user_id = %target.user_id, kind, ref_id, "reminder sent");
            }
            Err(e) => {
                stats.failed += 1;
                release_reminder(db, &claim_id).await;
                tracing::warn!(user_id = %target.user_id, kind, error = %e, "reminder push failed; will retry");
            }
        },
        Ok(None) => {
            stats.deduped += 1;
        }
        Err(e) => {
            stats.failed += 1;
            tracing::warn!(user_id = %target.user_id, kind, error = %e, "reminder dedupe check failed");
        }
    }
}

/// Send one Expo push message (no-op logs on failure).
pub async fn send_expo_push(
    client: &reqwest::Client,
    token: &str,
    title: &str,
    body: &str,
    data: Option<&Value>,
) -> Result<(), BoxError> {
    let mut payload = json!({
        "to": token,
        "title": title,
        "body": body,
        "sound": "default",
    });
    if let Some(extra) = data {
        payload["data"] = extra.clone();
    }

    let resp = client
        .post(EXPO_PUSH_URL)
        .header("Accept", "application/json")
        .json(&payload)
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Expo Push API returned {status}: {}",
            truncate_chars(text.trim(), 200)
        )
        .into());
    }
    Ok(())
}

// ── Time window helpers (pure, unit-tested) ────────────────────────────────

/// Parse ISO-ish datetime strings that may or may not carry a timezone.
fn parse_event_datetime(raw: &str) -> Option<DateTime<Utc>> {
    let raw = raw.trim();
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f%:z",
        "%Y-%m-%dT%H:%M:%S%:z",
        "%Y-%m-%d %H:%M:%S%.f%:z",
        "%Y-%m-%d %H:%M:%S%:z",
    ] {
        if let Ok(dt) = DateTime::parse_from_str(raw, fmt) {
            return Some(dt.with_timezone(&Utc));
        }
    }
    // `Z` is not a numeric offset format item in chrono, so strip it and treat
    // the remaining naive timestamp as UTC.
    let naive_part = raw
        .strip_suffix('Z')
        .or_else(|| raw.strip_suffix('z'))
        .unwrap_or(raw);
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
    ] {
        if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(naive_part, fmt) {
            return Some(naive.and_utc());
        }
    }
    None
}

/// True when a calendar event start falls inside `[now, cutoff]`.
/// Date-only values (`YYYY-MM-DD`) match any time on that date.
pub fn event_in_window(raw: &str, now: DateTime<Utc>, cutoff: DateTime<Utc>) -> bool {
    let raw = raw.trim();
    if raw.is_empty() {
        return false;
    }
    if let Ok(date) = NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        return date >= now.date_naive() && date <= cutoff.date_naive();
    }
    match parse_event_datetime(raw) {
        Some(dt) => dt >= now && dt <= cutoff,
        None => false,
    }
}

/// True when an opportunity deadline date (`YYYY-MM-DD`) falls inside
/// `[today, cutoff_date]`.
pub fn deadline_in_window(deadline: &str, today: NaiveDate, cutoff_date: NaiveDate) -> bool {
    match NaiveDate::parse_from_str(deadline.trim(), "%Y-%m-%d") {
        Ok(date) => date >= today && date <= cutoff_date,
        Err(_) => false,
    }
}

/// True when a quest due timestamp falls inside `[now, cutoff]` (or is today
/// when only a date was stored).
pub fn due_in_window(raw: &str, now: DateTime<Utc>, cutoff: DateTime<Utc>) -> bool {
    let raw = raw.trim();
    if raw.is_empty() {
        return false;
    }
    if let Ok(date) = NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        return date >= now.date_naive() && date <= cutoff.date_naive();
    }
    match parse_event_datetime(raw) {
        Some(dt) => dt >= now && dt <= cutoff,
        None => false,
    }
}

/// Human-readable `starts_at` rendering for push copy.
fn format_when(raw: &str) -> String {
    let raw = raw.trim();
    if let Ok(date) = NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        return date.format("%d %b %Y").to_string();
    }
    match parse_event_datetime(raw) {
        Some(dt) => dt.format("%d %b %Y %H:%M UTC").to_string(),
        None => raw.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        chrono::NaiveDate::from_ymd_opt(y, m, d)
            .unwrap()
            .and_hms_opt(h, min, 0)
            .unwrap()
            .and_utc()
    }

    #[test]
    fn event_window_matches_date_only_and_datetimes() {
        let now = utc(2027, 1, 10, 12, 0);
        let cutoff = now + Duration::minutes(60);

        // Date-only today matches regardless of time of day.
        assert!(event_in_window("2027-01-10", now, cutoff));
        // Tomorrow is outside a 60 minute window.
        assert!(!event_in_window("2027-01-11", now, cutoff));
        // Yesterday is in the past.
        assert!(!event_in_window("2027-01-09", now, cutoff));
        // Datetime inside the window.
        assert!(event_in_window("2027-01-10T12:30:00", now, cutoff));
        assert!(event_in_window("2027-01-10T12:30:00Z", now, cutoff));
        // Datetime already past.
        assert!(!event_in_window("2027-01-10T11:59:00", now, cutoff));
        // Garbage is ignored instead of firing.
        assert!(!event_in_window("not a date", now, cutoff));
        assert!(!event_in_window("", now, cutoff));
    }

    #[test]
    fn deadline_window_uses_dates() {
        let today = NaiveDate::from_ymd_opt(2027, 1, 10).unwrap();
        let last = NaiveDate::from_ymd_opt(2027, 1, 11).unwrap();
        assert!(deadline_in_window("2027-01-10", today, last));
        assert!(deadline_in_window("2027-01-11", today, last));
        assert!(!deadline_in_window("2027-01-12", today, last));
        assert!(!deadline_in_window("2027-01-09", today, last));
        assert!(!deadline_in_window("", today, last));
        assert!(!deadline_in_window("soon", today, last));
    }

    #[test]
    fn quest_due_window_handles_dates_and_datetimes() {
        let now = utc(2027, 1, 10, 23, 30);
        let cutoff = now + Duration::minutes(60);
        assert!(due_in_window("2027-01-10", now, cutoff));
        assert!(due_in_window("2027-01-11T00:20:00", now, cutoff));
        assert!(!due_in_window("2027-01-11T02:00:00", now, cutoff));
        assert!(!due_in_window("2027-01-09T23:00:00", now, cutoff));
    }

    #[test]
    fn reminder_ids_are_stable_and_scoped() {
        let a = reminder_id("user-1", "streak", "2027-01-10");
        let b = reminder_id("user-1", "streak", "2027-01-10");
        let c = reminder_id("user-2", "streak", "2027-01-10");
        let d = reminder_id("user-1", "quest", "2027-01-10");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
        assert!(a.starts_with("rem-"));
        assert_eq!(a.len(), 4 + 16);
    }

    #[test]
    fn format_when_renders_readable_dates() {
        assert_eq!(format_when("2027-01-10"), "10 Jan 2027");
        assert_eq!(format_when("2027-01-10T12:30:00Z"), "10 Jan 2027 12:30 UTC");
        assert_eq!(format_when("whenever"), "whenever");
    }
}
