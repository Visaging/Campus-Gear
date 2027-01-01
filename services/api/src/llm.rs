//! Multi-provider LLM abstraction.
//! Supports Gemini (Google) and OpenRouter (free models only).
//! OpenRouter is the primary provider and uses a server-side model fallback
//! chain: `particle-ai/particle-1:free` → `openrouter/free`. If the whole
//! OpenRouter call fails at runtime the same prompt is retried on Gemini when
//! `GEMINI_API_KEY` is configured.
//! Reads API keys from env; gracefully degrades when none are configured.

use reqwest::Client;
use serde_json::{json, Value};

/// Built-in Gemini model fallback chain, tried in order until one answers.
/// Google retires model names regularly (`gemini-2.0-flash` is shut down),
/// so a single hardcoded model is guaranteed to rot. All entries are
/// multimodal (text + image) and work on the free tier.
const GEMINI_MODEL_CHAIN: [&str; 4] = [
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-flash-latest",
];
const GEMINI_BASE_URL: &str = "https://generativelanguage.googleapis.com/v1beta/models";

/// Ordered Gemini model candidates: `GEMINI_MODEL` env (if set) first, then
/// the built-in fallback chain (deduplicated). Callers walk the list and move
/// to the next model on 404 / rate-limit / server errors, so a retired model
/// name never breaks the feature.
pub fn gemini_model_candidates() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Ok(m) = std::env::var("GEMINI_MODEL") {
        let m = m.trim().to_string();
        if !m.is_empty() {
            out.push(m);
        }
    }
    for m in GEMINI_MODEL_CHAIN {
        if !out.iter().any(|x| x == m) {
            out.push(m.to_string());
        }
    }
    out
}

/// OpenRouter model fallback chain (free variants only — requests never bill
/// credits). OpenRouter tries each model in order and moves to the next when
/// one fails (rate limit, upstream error, downtime); the response's `model`
/// field reports which model actually answered.
const OPENROUTER_MODELS: [&str; 2] = ["particle-ai/particle-1:free", "openrouter/free"];
/// Client timeout for the whole OpenRouter call. One HTTP request can span two
/// model attempts server-side (particle-1 then openrouter/free), so this is
/// larger than a single-model timeout.
const OPENROUTER_TIMEOUT_SECS: u64 = 30;
const OPENROUTER_BASE_URL: &str = "https://openrouter.ai/api/v1/chat/completions";

/// Gemini provider — tries each candidate model in order until one answers.
#[derive(Clone)]
pub struct Gemini {
    client: Client,
    api_key: String,
    models: Vec<String>,
}

impl Gemini {
    pub fn new() -> Option<Self> {
        let api_key = std::env::var("GEMINI_API_KEY").ok()?;
        if api_key.trim().is_empty() {
            return None;
        }
        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()?;
        Some(Self { client, api_key, models: gemini_model_candidates() })
    }

    pub fn is_available(&self) -> bool {
        !self.api_key.trim().is_empty()
    }

    pub async fn generate_json(&self, prompt: &str) -> Option<Value> {
        let payload = json!({
            "contents": [{ "parts": [{ "text": prompt }] }],
            "generationConfig": { "temperature": 0.5, "responseMimeType": "application/json" }
        });

        for model in &self.models {
            let url = format!("{}/{}:generateContent", GEMINI_BASE_URL, model);
            let resp = match self
                .client
                .post(&url)
                .header("x-goog-api-key", self.api_key.trim())
                .json(&payload)
                .send()
                .await
            {
                Ok(r) => r,
                Err(e) => {
                    tracing::warn!(model = %model, error = %e, "Gemini request failed; trying next model");
                    continue;
                }
            };
            let status = resp.status();
            if !status.is_success() {
                tracing::warn!(model = %model, status = %status, "Gemini returned an error; trying next model");
                // 401/403 means the API key itself is bad — no other model will work.
                if matches!(status.as_u16(), 401 | 403) {
                    return None;
                }
                continue;
            }
            let body: Value = match resp.json().await {
                Ok(b) => b,
                Err(e) => {
                    tracing::warn!(model = %model, error = %e, "Gemini returned unreadable JSON; trying next model");
                    continue;
                }
            };

            let text = body
                .pointer("/candidates/0/content/parts/0/text")
                .and_then(|v| v.as_str())
                .unwrap_or("{}");

            if let Ok(parsed) = serde_json::from_str::<Value>(text) {
                return Some(parsed);
            }
            tracing::warn!(model = %model, "Gemini response was not valid JSON");
            return None;
        }
        None
    }
}

impl Default for Gemini {
    fn default() -> Self {
        Self::new().unwrap_or(Gemini {
            client: Client::new(),
            api_key: String::new(),
            models: gemini_model_candidates(),
        })
    }
}

/// Request body for the OpenRouter chat completions call. Uses the `models`
/// fallback array (priority order) instead of a single `model` field, so
/// OpenRouter itself moves to the next model when one fails.
fn openrouter_payload(prompt: &str) -> Value {
    json!({
        "models": OPENROUTER_MODELS,
        "messages": [{ "role": "user", "content": prompt }],
        "temperature": 0.5,
        "response_format": { "type": "json_object" }
    })
}

/// OpenRouter provider — OpenAI-compatible chat completions API.
/// Uses the free-model fallback chain in `OPENROUTER_MODELS`; only `:free`
/// variants are ever listed, so no paid model can be selected.
#[derive(Clone)]
pub struct OpenRouter {
    client: Client,
    api_key: String,
}

impl OpenRouter {
    pub fn new() -> Option<Self> {
        let api_key = std::env::var("OPENROUTER_API_KEY").ok()?;
        if api_key.trim().is_empty() {
            return None;
        }
        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(OPENROUTER_TIMEOUT_SECS))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()?;
        Some(Self { client, api_key })
    }

    pub fn is_available(&self) -> bool {
        !self.api_key.trim().is_empty()
    }

    pub async fn generate_json(&self, prompt: &str) -> Option<Value> {
        let payload = openrouter_payload(prompt);

        let resp = self.client
            .post(OPENROUTER_BASE_URL)
            .header("Authorization", format!("Bearer {}", self.api_key.trim()))
            .header("Content-Type", "application/json")
            .json(&payload)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: Value = resp.json().await.ok()?;

        if let Some(model) = body.get("model").and_then(|v| v.as_str()) {
            tracing::info!(model, "OpenRouter response served");
        }

        let text = body
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or("{}");

        serde_json::from_str::<Value>(text).ok()
    }
}

/// Unified LLM entry point.
///
/// Provider order:
/// 1. OpenRouter (`OPENROUTER_API_KEY`) — primary; server-side model fallback
///    chain: `particle-ai/particle-1:free` → `openrouter/free`
/// 2. Gemini (`GEMINI_API_KEY`) — fallback
///
/// Fallback is a *runtime* fallback only: when the OpenRouter request fails
/// (network error, non-2xx status, or unparseable JSON) the same prompt is
/// retried on Gemini. A slow-but-successful OpenRouter response is never
/// abandoned early — each provider keeps its own full timeout.
#[allow(clippy::upper_case_acronyms)]
#[derive(Clone)]
pub struct LLM {
    openrouter: Option<OpenRouter>,
    gemini: Option<Gemini>,
}

impl LLM {
    /// Build from environment variables. Both providers are constructed when
    /// their keys are present so Gemini can act as a runtime fallback.
    pub fn from_env() -> Self {
        Self {
            openrouter: OpenRouter::new(),
            gemini: Gemini::new(),
        }
    }

    pub fn is_available(&self) -> bool {
        self.openrouter.as_ref().is_some_and(|o| o.is_available())
            || self.gemini.as_ref().is_some_and(|g| g.is_available())
    }

    pub async fn generate_json(&self, prompt: &str) -> Option<Value> {
        if let Some(or) = &self.openrouter {
            if let Some(v) = or.generate_json(prompt).await {
                return Some(v);
            }
            if self.gemini.is_some() {
                tracing::warn!("OpenRouter generation failed; retrying with Gemini fallback");
            }
        }
        if let Some(g) = &self.gemini {
            return g.generate_json(prompt).await;
        }
        None
    }

    /// Generate a JSON array. Accepts a bare array or an object wrapping an
    /// array under a common key ("items", "quests", "questions", ...).
    pub async fn generate_json_array(&self, prompt: &str) -> Option<Vec<Value>> {
        let v = self.generate_json(prompt).await?;
        match v {
            Value::Array(arr) => Some(arr),
            Value::Object(obj) => {
                for key in ["items", "quests", "questions", "data", "results"] {
                    if let Some(Value::Array(arr)) = obj.get(key) {
                        return Some(arr.clone());
                    }
                }
                for (_k, val) in obj.iter() {
                    if let Value::Array(arr) = val {
                        return Some(arr.clone());
                    }
                }
                None
            }
            _ => None,
        }
    }
}

impl Default for LLM {
    fn default() -> Self {
        LLM::from_env()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Serializes tests that read/write API-key env vars.
    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn llm_disabled_without_keys() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::remove_var("GEMINI_API_KEY");
        std::env::remove_var("OPENROUTER_API_KEY");
        let llm = LLM::from_env();
        assert!(!llm.is_available());
        assert!(llm.openrouter.is_none());
        assert!(llm.gemini.is_none());
    }

    #[test]
    fn gemini_without_key_is_none() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::remove_var("GEMINI_API_KEY");
        assert!(Gemini::new().is_none());
    }

    #[test]
    fn openrouter_without_key_is_none() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::remove_var("OPENROUTER_API_KEY");
        assert!(OpenRouter::new().is_none());
    }

    #[test]
    fn llm_keeps_gemini_as_fallback_when_both_keys_set() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("OPENROUTER_API_KEY", "test-openrouter-key");
        std::env::set_var("GEMINI_API_KEY", "test-gemini-key");
        let llm = LLM::from_env();
        assert!(llm.is_available());
        assert!(llm.openrouter.is_some());
        assert!(llm.gemini.is_some());
        std::env::remove_var("OPENROUTER_API_KEY");
        std::env::remove_var("GEMINI_API_KEY");
    }

    #[test]
    fn openrouter_payload_uses_free_model_fallback_chain() {
        let payload = openrouter_payload("hello");
        let models: Vec<&str> = payload["models"]
            .as_array()
            .expect("models array")
            .iter()
            .map(|v| v.as_str().expect("model string"))
            .collect();
        assert_eq!(models, vec!["particle-ai/particle-1:free", "openrouter/free"]);
        assert!(models.iter().all(|m| m.ends_with(":free") || *m == "openrouter/free"));
        assert!(payload.get("model").is_none(), "must use models array, not single model");
        assert_eq!(payload["response_format"]["type"], "json_object");
    }

    #[test]
    fn gemini_model_candidates_env_first_then_defaults() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::remove_var("GEMINI_MODEL");
        let defaults = gemini_model_candidates();
        assert_eq!(defaults[0], "gemini-3.5-flash-lite");
        assert!(defaults.len() >= 2, "must include a fallback chain");

        std::env::set_var("GEMINI_MODEL", "my-custom-model");
        let with_env = gemini_model_candidates();
        assert_eq!(with_env[0], "my-custom-model");
        assert!(with_env.contains(&"gemini-3.5-flash-lite".to_string()));
        std::env::remove_var("GEMINI_MODEL");
    }

    #[test]
    fn shut_down_gemini_model_is_not_a_default() {
        let _guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::remove_var("GEMINI_MODEL");
        // gemini-2.0-flash was shut down by Google; it must not be in the chain.
        assert!(!gemini_model_candidates().iter().any(|m| m == "gemini-2.0-flash"));
    }
}
