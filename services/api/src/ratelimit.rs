//! Lightweight in-memory rate limiting (Phase I).
//!
//! Fixed-window limiter keyed by client IP, wrapped around routes via
//! `axum::middleware::from_fn_with_state`. Two limiters are wired in
//! `lib.rs`: a global per-IP limit and a stricter one on credential
//! endpoints (`/auth/register`, `/auth/login`, `/auth/me`).
//!
//! Notes:
//! - State is per-process — fine for a single API instance. If the API is
//!   ever scaled horizontally, swap the map for a shared store (e.g. Redis
//!   or the database).
//! - The client key prefers reverse-proxy headers (`X-Forwarded-For` /
//!   `X-Real-IP`) because Render and Caddy/nginx terminate connections, then
//!   falls back to the TCP peer address (`ConnectInfo<SocketAddr>`), and
//!   finally "unknown" (unit/integration tests). Never expose the API port
//!   directly to the internet without a proxy that overwrites these headers.

use axum::{
    body::Body,
    extract::{ConnectInfo, State},
    http::{header, HeaderMap, Request, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// Rate limit settings for one middleware instance.
#[derive(Debug, Clone)]
pub struct RateLimitConfig {
    /// Max requests allowed per client key inside one window.
    pub max_requests: u32,
    /// Window length.
    pub window: Duration,
    /// When false the middleware is a pass-through.
    pub enabled: bool,
}

impl RateLimitConfig {
    pub fn new(max_requests: u32, window: Duration) -> Self {
        Self { max_requests, window, enabled: true }
    }

    /// Global default: 240 requests per minute per IP.
    pub fn global_default() -> Self {
        Self::new(240, Duration::from_secs(60))
    }

    /// Stricter default for credential endpoints: 20 requests per minute per IP.
    pub fn auth_default() -> Self {
        Self::new(20, Duration::from_secs(60))
    }

    /// Pass-through limiter (used by integration tests and trusted setups).
    pub fn disabled() -> Self {
        Self { max_requests: u32::MAX, window: Duration::from_secs(60), enabled: false }
    }
}

#[derive(Debug)]
struct Window {
    started_at: Instant,
    count: u32,
}

/// Shared limiter state (one bucket per client key).
pub struct RateLimiter {
    config: RateLimitConfig,
    buckets: Mutex<HashMap<String, Window>>,
}

impl RateLimiter {
    pub fn new(config: RateLimitConfig) -> Arc<Self> {
        Arc::new(Self { config, buckets: Mutex::new(HashMap::new()) })
    }

    /// Returns `Ok(())` when the request is allowed, or
    /// `Err(retry_after_secs)` when the client key is over its limit.
    fn check(&self, key: &str) -> Result<(), u64> {
        if !self.config.enabled {
            return Ok(());
        }
        let now = Instant::now();
        let mut map = self.buckets.lock().unwrap_or_else(|e| e.into_inner());

        // Opportunistic cleanup so the map cannot grow without bound.
        if map.len() > 4096 {
            let window = self.config.window;
            map.retain(|_, w| now.duration_since(w.started_at) < window);
        }

        let entry = map
            .entry(key.to_string())
            .or_insert_with(|| Window { started_at: now, count: 0 });
        if now.duration_since(entry.started_at) >= self.config.window {
            entry.started_at = now;
            entry.count = 0;
        }
        if entry.count >= self.config.max_requests {
            let elapsed = now.duration_since(entry.started_at);
            let remaining = self.config.window.saturating_sub(elapsed);
            return Err(remaining.as_secs().max(1));
        }
        entry.count += 1;
        Ok(())
    }
}

/// Middleware enforcing a [`RateLimiter`]. Responds `429 Too Many Requests`
/// with a JSON error body + `Retry-After` header when a client is over limit.
pub async fn enforce(
    State(limiter): State<Arc<RateLimiter>>,
    req: Request<Body>,
    next: Next,
) -> Response {
    if !limiter.config.enabled {
        return next.run(req).await;
    }

    let key = client_key(&req);
    match limiter.check(&key) {
        Ok(()) => next.run(req).await,
        Err(retry_after) => {
            tracing::warn!("rate limit exceeded for {key}");
            (
                StatusCode::TOO_MANY_REQUESTS,
                [(header::RETRY_AFTER, retry_after.to_string())],
                Json(json!({ "error": "too many requests — please slow down and try again shortly" })),
            )
                .into_response()
        }
    }
}

/// Best-effort client identifier: proxy headers first, then TCP peer.
///
/// Behind Render / Caddy / nginx the TCP peer is the proxy itself, so using
/// `ConnectInfo` first would put every client in one shared bucket.
fn client_key<B>(req: &Request<B>) -> String {
    let headers: &HeaderMap = req.headers();
    if let Some(ip) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return ip.to_string();
    }
    if let Some(ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let ip = ip.trim();
        if !ip.is_empty() {
            return ip.to_string();
        }
    }
    if let Some(ConnectInfo(addr)) = req.extensions().get::<ConnectInfo<SocketAddr>>() {
        return addr.ip().to_string();
    }
    "unknown".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_up_to_limit_then_blocks() {
        let limiter = RateLimiter::new(RateLimitConfig::new(3, Duration::from_secs(60)));
        assert!(limiter.check("1.2.3.4").is_ok());
        assert!(limiter.check("1.2.3.4").is_ok());
        assert!(limiter.check("1.2.3.4").is_ok());
        let retry = limiter.check("1.2.3.4").unwrap_err();
        assert!((1..=60).contains(&retry));
        // Different client keys have independent buckets.
        assert!(limiter.check("5.6.7.8").is_ok());
    }

    #[test]
    fn window_resets() {
        let limiter = RateLimiter::new(RateLimitConfig::new(1, Duration::from_millis(30)));
        assert!(limiter.check("k").is_ok());
        assert!(limiter.check("k").is_err());
        std::thread::sleep(Duration::from_millis(40));
        assert!(limiter.check("k").is_ok());
    }

    #[test]
    fn disabled_limiter_never_blocks() {
        let limiter = RateLimiter::new(RateLimitConfig::disabled());
        for _ in 0..1000 {
            assert!(limiter.check("k").is_ok());
        }
    }

    #[test]
    fn client_key_prefers_proxy_headers_over_peer() {
        let mut req = Request::builder().uri("/").body(Body::empty()).unwrap();
        req.headers_mut().insert(
            "x-forwarded-for",
            "203.0.113.7, 10.0.0.1".parse().unwrap(),
        );
        req.extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 1234))));
        assert_eq!(client_key(&req), "203.0.113.7");
    }

    #[test]
    fn client_key_falls_back_to_peer_then_unknown() {
        let mut req = Request::builder().uri("/").body(Body::empty()).unwrap();
        req.extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 5000))));
        assert_eq!(client_key(&req), "127.0.0.1");

        let empty = Request::builder().uri("/").body(Body::empty()).unwrap();
        assert_eq!(client_key(&empty), "unknown");
    }
}
