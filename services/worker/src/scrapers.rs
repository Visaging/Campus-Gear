//! D2 — Opportunity scrapers: Internshala public listings, LinkedIn public
//! job search HTML, and college placement-cell RSS feeds.
//!
//! Every scraped item is upserted into the shared `opportunities` table with a
//! deterministic id (`stable_id`) so repeated runs never create duplicates.
//! Each source is best-effort: a failure (network, parse, blocked) is logged
//! and the remaining sources still run.

use chrono::NaiveDate;
use quick_xml::events::Event;
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use crate::db::{BoxError, DbPool};
use crate::util::{collapse_whitespace, env_or, stable_id, truncate_chars};

const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ProjectIdkBot/1.0";

const INTERNSHALA_DEFAULT_URL: &str = "https://internshala.com/internships/computer-science-internship";
const LINKEDIN_DEFAULT_URL: &str =
    "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=internship&location=India&start=0";

/// A normalized opportunity ready to be stored in `opportunities`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ScrapedOpportunity {
    pub title: String,
    pub description: String,
    pub opportunity_type: String,
    pub source_url: String,
    pub deadline: String,
    pub min_cgpa: f64,
    pub eligible_branches: String,
    pub eligible_years: String,
}

/// Entry point for `scrape-opportunities [--source ...]`.
pub async fn run(db: &DbPool, source: &str) -> Result<(), BoxError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()?;

    let sources: Vec<&str> = match source {
        "all" => vec!["internshala", "linkedin", "placement_cell"],
        other => vec![other],
    };

    for src in sources {
        tracing::info!(source = src, "scrape: starting");
        let result = match src {
            "internshala" => scrape_internshala(&client, db).await,
            "linkedin" => scrape_linkedin(&client, db).await,
            "placement_cell" => scrape_placement_cell(&client, db).await,
            other => {
                tracing::warn!(source = other, "scrape: unknown source (expected all|internshala|linkedin|placement_cell)");
                Ok(())
            }
        };
        if let Err(e) = result {
            // One source failing must not stop the others.
            tracing::warn!(source = src, error = %e, "scrape: source failed");
        }
    }
    Ok(())
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Result<Option<String>, BoxError> {
    let resp = client
        .get(url)
        .header("User-Agent", USER_AGENT)
        .header(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        tracing::warn!(url = %url, %status, "scrape: non-success HTTP status");
        return Ok(None);
    }
    Ok(Some(resp.text().await?))
}

// ── Internshala ─────────────────────────────────────────────────────────────

async fn scrape_internshala(client: &reqwest::Client, db: &DbPool) -> Result<(), BoxError> {
    let url = env_or("INTERNSHALA_LISTINGS_URL", INTERNSHALA_DEFAULT_URL);
    let Some(html) = fetch_text(client, &url).await? else {
        return Ok(());
    };
    let items = parse_internshala(&html);
    let written = upsert_opportunities(db, "internshala", &items).await?;
    tracing::info!(source = "internshala", fetched = items.len(), written, "scrape: internshala done");
    Ok(())
}

/// Parse Internshala listing HTML into normalized opportunities.
pub fn parse_internshala(html: &str) -> Vec<ScrapedOpportunity> {
    let doc = Html::parse_document(html);
    let card_sel = Selector::parse("div.individual_internship, div.internship_meta")
        .expect("valid internshala card selector");
    let title_sel = Selector::parse("h3.heading_6 a, a.job-title-href, h3 a, h4 a")
        .expect("valid title selector");
    let heading_sel = Selector::parse("h3, h4").expect("valid heading selector");
    let company_sel = Selector::parse(
        ".company-name, .company_name, .company_and_premium a, .link_display_like_text",
    )
    .expect("valid company selector");
    let location_sel =
        Selector::parse(".locations a, .location_link, #location_names a, .locations span")
            .expect("valid location selector");
    let stipend_sel =
        Selector::parse(".stipend, .stipend_container .item_body, .item_body.stipend")
            .expect("valid stipend selector");
    let deadline_sel = Selector::parse(".deadline, .application_status, .apply_by .item_body")
        .expect("valid deadline selector");
    let link_sel = Selector::parse("a[href]").expect("valid link selector");

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for card in doc.select(&card_sel) {
        let title_el = card.select(&title_sel).next();
        let title = title_el
            .map(|el| collapse_whitespace(&el.text().collect::<String>()))
            .or_else(|| {
                card.select(&heading_sel)
                    .next()
                    .map(|el| collapse_whitespace(&el.text().collect::<String>()))
            })
            .unwrap_or_default();
        let title = strip_prefix_noise(&title);
        if title.is_empty() {
            continue;
        }

        let href = title_el
            .and_then(|el| el.value().attr("href"))
            .map(str::to_string)
            .or_else(|| {
                card.select(&link_sel)
                    .filter_map(|el| el.value().attr("href"))
                    .find(|h| h.contains("/internship/") || h.contains("/job/"))
                    .map(str::to_string)
            })
            .or_else(|| {
                card.select(&link_sel)
                    .next()
                    .and_then(|el| el.value().attr("href"))
                    .map(str::to_string)
            })
            .unwrap_or_default();
        let href = href.trim().to_string();
        let source_url = normalize_internshala_url(&href);
        if !seen.insert(source_url.clone()) {
            continue;
        }

        let company = first_text(&card, &company_sel);
        let location = all_text_joined(&card, &location_sel);
        let stipend = first_text(&card, &stipend_sel);

        let card_text = card.text().collect::<String>();
        let deadline_text = first_text(&card, &deadline_sel);
        let deadline = parse_deadline(&deadline_text)
            .or_else(|| parse_deadline(&card_text))
            .unwrap_or_default();

        let mut parts: Vec<String> = Vec::new();
        if !company.is_empty() {
            parts.push(format!("Company: {company}"));
        }
        if !location.is_empty() {
            parts.push(format!("Location: {location}"));
        }
        if !stipend.is_empty() {
            parts.push(format!("Stipend: {stipend}"));
        }
        if parts.is_empty() {
            parts.push("Listing from Internshala.".to_string());
        }
        let description = truncate_chars(&parts.join(" · "), 480);

        out.push(ScrapedOpportunity {
            opportunity_type: infer_type(&title, &description, "internship"),
            title: truncate_chars(&title, 180),
            description,
            source_url,
            deadline,
            min_cgpa: 0.0,
            eligible_branches: "ALL".to_string(),
            eligible_years: "1,2,3,4".to_string(),
        });
    }

    out
}

fn normalize_internshala_url(href: &str) -> String {
    let cleaned = href.split(['?', '#']).next().unwrap_or("").trim();
    if cleaned.starts_with("http://") || cleaned.starts_with("https://") {
        cleaned.to_string()
    } else if cleaned.starts_with('/') {
        format!("https://internshala.com{cleaned}")
    } else if cleaned.is_empty() {
        "https://internshala.com/internships/".to_string()
    } else {
        format!("https://internshala.com/{cleaned}")
    }
}

fn strip_prefix_noise(title: &str) -> String {
    let mut t = title.trim().to_string();
    for prefix in ["Actively hiring", "Hiring", "New"] {
        if let Some(rest) = t.strip_prefix(prefix) {
            let rest = rest.trim();
            if !rest.is_empty() {
                t = rest.to_string();
            }
        }
    }
    t
}

fn first_text(card: &scraper::ElementRef<'_>, sel: &Selector) -> String {
    card.select(sel)
        .next()
        .map(|el| collapse_whitespace(&el.text().collect::<String>()))
        .unwrap_or_default()
}

fn all_text_joined(card: &scraper::ElementRef<'_>, sel: &Selector) -> String {
    let values: Vec<String> = card
        .select(sel)
        .map(|el| collapse_whitespace(&el.text().collect::<String>()))
        .filter(|s| !s.is_empty())
        .collect();
    values.join(", ")
}

// ── LinkedIn (public job search HTML) ──────────────────────────────────────

async fn scrape_linkedin(client: &reqwest::Client, db: &DbPool) -> Result<(), BoxError> {
    let url = env_or("LINKEDIN_JOBS_URL", LINKEDIN_DEFAULT_URL);
    let Some(html) = fetch_text(client, &url).await? else {
        tracing::info!(source = "linkedin", "scrape: LinkedIn returned no content (public search may be rate-limited)");
        return Ok(());
    };
    let items = parse_linkedin(&html);
    if items.is_empty() {
        tracing::info!(source = "linkedin", "scrape: no parseable LinkedIn cards (blocked or empty)");
        return Ok(());
    }
    let written = upsert_opportunities(db, "linkedin", &items).await?;
    tracing::info!(source = "linkedin", fetched = items.len(), written, "scrape: linkedin done");
    Ok(())
}

/// Parse LinkedIn's public guest job-search HTML fragment.
pub fn parse_linkedin(html: &str) -> Vec<ScrapedOpportunity> {
    let doc = Html::parse_document(html);
    let card_sel = Selector::parse("div.base-search-card, div.base-card")
        .expect("valid linkedin card selector");
    let title_sel = Selector::parse(".base-search-card__title, h3").expect("valid title selector");
    let company_sel =
        Selector::parse(".base-search-card__subtitle, h4").expect("valid company selector");
    let location_sel =
        Selector::parse(".job-search-card__location, .job-search-card__location-wrapper")
            .expect("valid location selector");
    let time_sel = Selector::parse("time, .job-search-card__listdate")
        .expect("valid time selector");
    let link_sel =
        Selector::parse("a.base-card__full-link, a[href*=\"/jobs/view/\"]").expect("valid link selector");

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for card in doc.select(&card_sel) {
        let title = first_text(&card, &title_sel);
        if title.is_empty() {
            continue;
        }
        let href = card
            .select(&link_sel)
            .next()
            .and_then(|el| el.value().attr("href"))
            .unwrap_or("")
            .trim()
            .to_string();
        let source_url = if href.starts_with("http") {
            href.split('?').next().unwrap_or("").to_string()
        } else if href.starts_with('/') {
            format!(
                "https://www.linkedin.com{}",
                href.split('?').next().unwrap_or("")
            )
        } else if href.is_empty() {
            "https://www.linkedin.com/jobs/".to_string()
        } else {
            href
        };
        if !seen.insert(source_url.clone()) {
            continue;
        }

        let company = first_text(&card, &company_sel);
        let location = first_text(&card, &location_sel);
        let posted = card
            .select(&time_sel)
            .next()
            .and_then(|el| el.value().attr("datetime"))
            .unwrap_or("")
            .trim()
            .to_string();
        // LinkedIn `time[datetime]` is the posting date — useful as a deadline hint only
        // when the listing explicitly says so; keep deadline empty.
        let _ = posted;

        let mut parts: Vec<String> = Vec::new();
        if !company.is_empty() {
            parts.push(format!("Company: {company}"));
        }
        if !location.is_empty() {
            parts.push(format!("Location: {location}"));
        }
        if parts.is_empty() {
            parts.push("Listing from LinkedIn public jobs search.".to_string());
        }
        let description = truncate_chars(&parts.join(" · "), 480);

        out.push(ScrapedOpportunity {
            opportunity_type: infer_type(&title, &description, "internship"),
            title: truncate_chars(&title, 180),
            description,
            source_url,
            deadline: String::new(),
            min_cgpa: 0.0,
            eligible_branches: "ALL".to_string(),
            eligible_years: "1,2,3,4".to_string(),
        });
    }

    // Raw guest API fragments often render cards as <li> without a wrapper div.
    if out.is_empty() {
        let li_sel = Selector::parse("li").expect("valid li selector");
        for card in doc.select(&li_sel) {
            let title = first_text(&card, &title_sel);
            if title.is_empty() {
                continue;
            }
            let href = card
                .select(&link_sel)
                .next()
                .and_then(|el| el.value().attr("href"))
                .unwrap_or("")
                .trim()
                .to_string();
            if href.is_empty() {
                continue;
            }
            let source_url = href.split('?').next().unwrap_or("").to_string();
            if !seen.insert(source_url.clone()) {
                continue;
            }
            let company = first_text(&card, &company_sel);
            let location = first_text(&card, &location_sel);
            let mut parts: Vec<String> = Vec::new();
            if !company.is_empty() {
                parts.push(format!("Company: {company}"));
            }
            if !location.is_empty() {
                parts.push(format!("Location: {location}"));
            }
            if parts.is_empty() {
                parts.push("Listing from LinkedIn public jobs search.".to_string());
            }
            let description = truncate_chars(&parts.join(" · "), 480);
            out.push(ScrapedOpportunity {
                opportunity_type: infer_type(&title, &description, "internship"),
                title: truncate_chars(&title, 180),
                description,
                source_url,
                deadline: String::new(),
                min_cgpa: 0.0,
                eligible_branches: "ALL".to_string(),
                eligible_years: "1,2,3,4".to_string(),
            });
        }
    }

    out
}

// ── College placement-cell RSS ─────────────────────────────────────────────

async fn scrape_placement_cell(client: &reqwest::Client, db: &DbPool) -> Result<(), BoxError> {
    let url = match std::env::var("PLACEMENT_RSS_URL") {
        Ok(v) if !v.trim().is_empty() => v.trim().to_string(),
        _ => {
            tracing::info!(
                source = "placement_cell",
                "scrape: PLACEMENT_RSS_URL not configured, skipping"
            );
            return Ok(());
        }
    };
    let Some(xml) = fetch_text(client, &url).await? else {
        return Ok(());
    };
    let items = parse_rss(&xml, Some(&url));
    let written = upsert_opportunities(db, "placement_cell", &items).await?;
    tracing::info!(source = "placement_cell", fetched = items.len(), written, "scrape: placement_cell done");
    Ok(())
}

#[derive(Debug, Default)]
struct RawRssItem {
    title: String,
    link: String,
    description: String,
    pub_date: String,
}

/// Parse an RSS 2.0 / Atom feed into normalized opportunities.
pub fn parse_rss(xml: &str, source_url: Option<&str>) -> Vec<ScrapedOpportunity> {
    let mut reader = quick_xml::Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut items: Vec<ScrapedOpportunity> = Vec::new();
    let mut current: Option<RawRssItem> = None;
    let mut tag = String::new();
    let mut in_item = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.name().as_ref().to_ascii_lowercase();
                match name.as_str() {
                    "item" | "entry" => {
                        in_item = true;
                        current = Some(RawRssItem::default());
                        tag.clear();
                    }
                    "link" if in_item => {
                        if let Some(href) = attr_value(&e, "href") {
                            if let Some(item) = current.as_mut() {
                                if item.link.is_empty() {
                                    item.link = href;
                                }
                            }
                        }
                        tag = name;
                    }
                    _ => {
                        if in_item {
                            tag = name;
                        }
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name().as_ref().to_ascii_lowercase();
                if in_item && name == "link" {
                    if let Some(href) = attr_value(&e, "href") {
                        if let Some(item) = current.as_mut() {
                            if item.link.is_empty() {
                                item.link = href;
                            }
                        }
                    }
                }
            }
            Ok(Event::Text(t)) => {
                if in_item {
                    if let Some(item) = current.as_mut() {
                        append_tag_text(item, &tag, &t.into_inner());
                    }
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if in_item {
                    let name = r.into_inner().into_owned();
                    let resolved = match name.as_str() {
                        "amp" => "&",
                        "lt" => "<",
                        "gt" => ">",
                        "quot" => "\"",
                        "apos" => "'",
                        _ => "",
                    };
                    if !resolved.is_empty() {
                        if let Some(item) = current.as_mut() {
                            append_tag_text(item, &tag, resolved);
                        }
                    }
                }
            }
            Ok(Event::CData(c)) => {
                if in_item {
                    if let Some(item) = current.as_mut() {
                        let text = c.into_inner().into_owned();
                        append_tag_text(item, &tag, &text);
                    }
                }
            }
            Ok(Event::End(e)) => {
                let name = e.name().as_ref().to_ascii_lowercase();
                if name == "item" || name == "entry" {
                    if let Some(raw) = current.take() {
                        if let Some(opp) = rss_item_to_opportunity(raw, source_url) {
                            items.push(opp);
                        }
                    }
                    in_item = false;
                    tag.clear();
                } else if in_item && tag == name {
                    tag.clear();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    items
}

fn attr_value(e: &quick_xml::events::BytesStart<'_>, key: &str) -> Option<String> {
    for attr in e.attributes().with_checks(false).flatten() {
        if attr.key.as_ref().eq_ignore_ascii_case(key) {
            let value = attr.value.trim().to_string();
            return Some(value);
        }
    }
    None
}

fn append_tag_text(item: &mut RawRssItem, tag: &str, text: &str) {
    match tag {
        "title" => item.title.push_str(text),
        "link" => {
            if item.link.is_empty() {
                let t = text.trim();
                if !t.is_empty() {
                    item.link.push_str(t);
                }
            }
        }
        "description" | "summary" | "content" | "content:encoded" => item.description.push_str(text),
        "pubdate" | "published" | "updated" => item.pub_date.push_str(text),
        _ => {}
    }
}

fn rss_item_to_opportunity(
    raw: RawRssItem,
    source_url: Option<&str>,
) -> Option<ScrapedOpportunity> {
    let title = strip_html(&raw.title);
    let title = collapse_whitespace(&title);
    if title.is_empty() {
        return None;
    }

    let link = raw.link.trim().to_string();
    let effective_url = if link.starts_with("http://") || link.starts_with("https://") {
        link.split(['?', '#']).next().unwrap_or("").to_string()
    } else {
        source_url?.to_string()
    };

    let description = truncate_chars(&collapse_whitespace(&strip_html(&raw.description)), 480);
    let deadline = parse_deadline(&format!("{title} {description}"))
        .or_else(|| parse_deadline(&raw.pub_date))
        .unwrap_or_default();

    let description = if description.is_empty() {
        format!("Listing from placement cell feed ({}).", raw.pub_date.trim())
    } else {
        description
    };

    Some(ScrapedOpportunity {
        opportunity_type: infer_type(&title, &description, "internship"),
        title: truncate_chars(&title, 180),
        description,
        source_url: effective_url,
        deadline,
        min_cgpa: 0.0,
        eligible_branches: "ALL".to_string(),
        eligible_years: "1,2,3,4".to_string(),
    })
}

/// Naively strip HTML tags (RSS descriptions often contain escaped markup).
fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out
}

// ── Shared helpers ─────────────────────────────────────────────────────────

/// Infer an opportunity type from its title/description keywords.
pub fn infer_type(title: &str, description: &str, default: &str) -> String {
    let haystack = format!("{title} {description}").to_ascii_lowercase();
    let kind = if haystack.contains("scholarship") || haystack.contains("fellowship grant") {
        "scholarship"
    } else if haystack.contains("hackathon") {
        "hackathon"
    } else if haystack.contains("fellowship")
        || haystack.contains("ambassador")
        || haystack.contains("summer of code")
    {
        "fellowship"
    } else if haystack.contains("intern") {
        "internship"
    } else if haystack.contains("placement") || haystack.contains("hiring") || haystack.contains("job") {
        "job"
    } else {
        default
    };
    kind.to_string()
}

/// Extract a `YYYY-MM-DD` deadline date from free text, if one is present.
pub fn parse_deadline(raw: &str) -> Option<String> {
    let text = collapse_whitespace(raw);
    if text.is_empty() {
        return None;
    }
    let lower = text.to_ascii_lowercase();

    let mut window = text.as_str();
    for marker in ["apply by", "last date", "deadline", "apply before", "closes on", "closing date"] {
        if let Some(idx) = lower.find(marker) {
            let rest = &text[idx + marker.len()..];
            let rest = rest.trim_start_matches(|c: char| c == ':' || c == '-' || c.is_whitespace());
            // Keep a short window after the marker.
            let mut end = rest.len().min(40);
            while end > 0 && !rest.is_char_boundary(end) {
                end -= 1;
            }
            window = &rest[..end];
            break;
        }
    }

    parse_date_candidate(window).or_else(|| parse_date_candidate(&text)).map(|d| d.format("%Y-%m-%d").to_string())
}

fn parse_date_candidate(input: &str) -> Option<NaiveDate> {
    let cleaned = collapse_whitespace(input).replace([',', '|', ';'], " ");
    let tokens: Vec<&str> = cleaned.split_whitespace().collect();
    if tokens.is_empty() {
        return None;
    }
    for start in 0..tokens.len() {
        for len in 1..=3 {
            if start + len > tokens.len() {
                break;
            }
            let candidate = strip_ordinals(&tokens[start..start + len].join(" "));
            for fmt in [
                "%d %b %Y",
                "%d %B %Y",
                "%b %d %Y",
                "%B %d %Y",
                "%Y-%m-%d",
                "%Y/%m/%d",
                "%d-%m-%Y",
                "%d/%m/%Y",
            ] {
                if let Ok(date) = NaiveDate::parse_from_str(&candidate, fmt) {
                    return Some(date);
                }
            }
        }
    }
    None
}

/// Turn "21st Jan 2027" into "21 Jan 2027" so chrono can parse it.
fn strip_ordinals(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch.is_ascii_alphabetic() {
            let mut word = String::new();
            word.push(ch);
            while let Some(&next) = chars.peek() {
                if next.is_ascii_alphabetic() {
                    word.push(next);
                    chars.next();
                } else {
                    break;
                }
            }
            let lower = word.to_ascii_lowercase();
            let after_digits = out
                .chars()
                .last()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false);
            if after_digits && matches!(lower.as_str(), "st" | "nd" | "rd" | "th") {
                // drop ordinal suffix
            } else if lower == "sept" {
                out.push_str("Sep");
            } else {
                out.push_str(&word);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

// ── DB upsert ──────────────────────────────────────────────────────────────

/// Upsert scraped items into `opportunities` (idempotent by deterministic id).
pub async fn upsert_opportunities(
    db: &DbPool,
    source: &str,
    items: &[ScrapedOpportunity],
) -> Result<usize, BoxError> {
    let prefix = format!("opp-{}", source.replace('_', "-"));
    let mut written = 0usize;
    for item in items {
        let key = format!(
            "{}|{}",
            item.title.to_ascii_lowercase().trim(),
            item.source_url.trim()
        );
        let id = stable_id(&prefix, &key);
        db.execute(
            "INSERT INTO opportunities (id, title, description, opportunity_type, source_url, deadline, min_cgpa, eligible_branches, eligible_years) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
             ON CONFLICT(id) DO UPDATE SET \
                title = excluded.title, \
                description = excluded.description, \
                opportunity_type = excluded.opportunity_type, \
                source_url = excluded.source_url, \
                deadline = excluded.deadline",
            libsql::params![
                id,
                item.title.clone(),
                item.description.clone(),
                item.opportunity_type.clone(),
                item.source_url.clone(),
                item.deadline.clone(),
                item.min_cgpa,
                item.eligible_branches.clone(),
                item.eligible_years.clone()
            ],
        )
        .await?;
        written += 1;
    }
    Ok(written)
}

/// Days until a `YYYY-MM-DD` deadline (negative when already passed).
#[cfg(test)]
pub fn days_until(deadline: &str, today: NaiveDate) -> Option<i64> {
    let date = NaiveDate::parse_from_str(deadline.trim(), "%Y-%m-%d").ok()?;
    Some((date - today).num_days())
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTERNSHALA_HTML: &str = r##"
    <html><body>
      <div class="container-fluid individual_internship">
        <div class="company_and_premium">
          <a class="link_display_like_text" href="/company/acme">Acme Labs</a>
          <span class="company-name">Acme Labs</span>
        </div>
        <h3 class="heading_6"><a class="job-title-href" href="/internship/detail/web-dev-acme?utm=1">Web Development Internship</a></h3>
        <div class="locations"><a href="#">Work from home</a></div>
        <div class="stipend"><span class="stipend">₹ 15,000 /month</span></div>
        <div class="deadline">Apply by 21st Jan 2027</div>
      </div>
      <div class="internship_meta individual_internship">
        <h3><a href="https://internshala.com/internship/detail/data-analyst">Data Analyst Intern</a></h3>
        <span class="company_name">Beta Corp</span>
        <span class="stipend">₹ 10,000 /month</span>
      </div>
    </body></html>
    "##;

    #[test]
    fn parses_internshala_cards() {
        let items = parse_internshala(INTERNSHALA_HTML);
        assert_eq!(items.len(), 2, "items: {items:?}");
        let first = &items[0];
        assert_eq!(first.title, "Web Development Internship");
        assert_eq!(first.opportunity_type, "internship");
        assert_eq!(first.source_url, "https://internshala.com/internship/detail/web-dev-acme");
        assert!(first.description.contains("Company: Acme Labs"), "{}", first.description);
        assert!(first.description.contains("Location: Work from home"), "{}", first.description);
        assert!(first.description.contains("Stipend: ₹ 15,000 /month"), "{}", first.description);
        assert_eq!(first.deadline, "2027-01-21");

        let second = &items[1];
        assert_eq!(second.title, "Data Analyst Intern");
        assert_eq!(second.source_url, "https://internshala.com/internship/detail/data-analyst");
        assert!(second.description.contains("Company: Beta Corp"));
        assert_eq!(second.deadline, "");
    }

    #[test]
    fn parses_linkedin_cards() {
        let html = r#"
        <ul>
          <li>
            <div class="base-card base-search-card">
              <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/12345?ref=guest">
                <h3 class="base-search-card__title">Software Engineer Intern</h3>
              </a>
              <h4 class="base-search-card__subtitle"><a href="/company/gamma">Gamma Tech</a></h4>
              <span class="job-search-card__location">Bengaluru, Karnataka</span>
              <time datetime="2026-12-01">2 days ago</time>
            </div>
          </li>
        </ul>
        "#;
        let items = parse_linkedin(html);
        assert_eq!(items.len(), 1, "items: {items:?}");
        assert_eq!(items[0].title, "Software Engineer Intern");
        assert_eq!(items[0].source_url, "https://www.linkedin.com/jobs/view/12345");
        assert!(items[0].description.contains("Gamma Tech"));
        assert!(items[0].description.contains("Bengaluru"));
        assert_eq!(items[0].opportunity_type, "internship");
    }

    #[test]
    fn parses_rss_into_opportunities() {
        let xml = r#"<?xml version="1.0"?>
        <rss version="2.0"><channel>
          <title>Placement Cell</title>
          <item>
            <title>Google Summer of Code 2027</title>
            <link>https://placements.example.edu/gsoc-2027?ref=rss</link>
            <description>&lt;p&gt;Open source fellowship. Last date to apply: 02 Apr 2027&lt;/p&gt;</description>
            <pubDate>Mon, 01 Jan 2027 10:00:00 GMT</pubDate>
          </item>
          <item>
            <title>TCS Placement Drive</title>
            <link>https://placements.example.edu/tcs</link>
            <description>Campus hiring for final year students.</description>
          </item>
        </channel></rss>"#;
        let items = parse_rss(xml, Some("https://placements.example.edu/feed.xml"));
        assert_eq!(items.len(), 2, "items: {items:?}");
        assert_eq!(items[0].title, "Google Summer of Code 2027");
        assert_eq!(items[0].opportunity_type, "fellowship");
        assert_eq!(items[0].deadline, "2027-04-02");
        assert_eq!(items[0].source_url, "https://placements.example.edu/gsoc-2027");
        assert_eq!(items[1].opportunity_type, "job");
        assert_eq!(items[1].deadline, "");
    }

    #[test]
    fn deadline_parsing_handles_common_formats() {
        assert_eq!(parse_deadline("Apply by 31 Jan 2027").as_deref(), Some("2027-01-31"));
        assert_eq!(parse_deadline("Last date: 21/03/2027").as_deref(), Some("2027-03-21"));
        assert_eq!(parse_deadline("Deadline 2027-06-15").as_deref(), Some("2027-06-15"));
        assert_eq!(parse_deadline("Sept 5, 2027").as_deref(), Some("2027-09-05"));
        assert_eq!(parse_deadline("no dates here"), None);
    }

    #[test]
    fn type_inference_picks_keywords() {
        assert_eq!(infer_type("Scholarship 2027", "", "internship"), "scholarship");
        assert_eq!(infer_type("Hackathon", "", "internship"), "hackathon");
        assert_eq!(infer_type("Student Ambassador", "", "internship"), "fellowship");
        assert_eq!(infer_type("Campus Hiring Drive", "", "internship"), "job");
        assert_eq!(infer_type("Random gig", "", "internship"), "internship");
    }

    #[test]
    fn days_until_handles_dates() {
        let today = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
        assert_eq!(days_until("2027-01-31", today), Some(30));
        assert_eq!(days_until("2026-12-31", today), Some(-1));
        assert_eq!(days_until("not-a-date", today), None);
    }
}
