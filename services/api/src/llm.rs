//! Multi-provider LLM abstraction.
//! Supports Gemini (Google) and OpenRouter (free tier router).
//! Reads API keys from env; gracefully degrades when none are configured.

use reqwest::Client;
use serde_json::{json, Value};

const GEMINI_MODEL: &str = "gemini-2.0-flash";
const GEMINI_BASE_URL: &str = "https://generativelanguage.googleapis.com/v1beta/models";

const OPENROUTER_MODEL: &str = "openrouter/free";
const OPENROUTER_BASE_URL: &str = "https://openrouter.ai/api/v1/chat/completions";

/// Gemini provider — original implementation, unchanged interface.
pub struct Gemini {
    client: Client,
    api_key: String,
    model: String,
}

impl Gemini {
    pub fn new() -> Option<Self> {
        let api_key = std::env::var("GEMINI_API_KEY").ok()?;
        if api_key.trim().is_empty() {
            return None;
        }
        let model = std::env::var("GEMINI_MODEL").unwrap_or_else(|_| GEMINI_MODEL.to_string());
        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()?;
        Some(Self { client, api_key, model })
    }

    pub fn is_available(&self) -> bool {
        !self.api_key.trim().is_empty()
    }

    pub async fn generate_json(&self, prompt: &str) -> Option<Value> {
        let url = format!("{}/{}:generateContent", GEMINI_BASE_URL, self.model.trim());
        let payload = json!({
            "contents": [{ "parts": [{ "text": prompt }] }],
            "generationConfig": { "temperature": 0.5, "responseMimeType": "application/json" }
        });

        let resp = self.client.post(&url).header("x-goog-api-key", self.api_key.trim()).json(&payload).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: Value = resp.json().await.ok()?;

        let text = body
            .pointer("/candidates/0/content/parts/0/text")
            .and_then(|v| v.as_str())
            .unwrap_or("{}");

        serde_json::from_str::<Value>(text).ok()
    }

    pub async fn generate_text(&self, prompt: &str) -> Option<String> {
        let url = format!("{}/{}:generateContent", GEMINI_BASE_URL, self.model.trim());
        let payload = json!({
            "contents": [{ "parts": [{ "text": prompt }] }],
            "generationConfig": { "temperature": 0.5 }
        });

        let resp = self.client.post(&url).header("x-goog-api-key", self.api_key.trim()).json(&payload).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: Value = resp.json().await.ok()?;

        body.pointer("/candidates/0/content/parts/0/text")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    }
}

impl Default for Gemini {
    fn default() -> Self {
        Self::new().unwrap_or(Gemini {
            client: Client::new(),
            api_key: String::new(),
            model: GEMINI_MODEL.to_string(),
        })
    }
}

/// OpenRouter provider — OpenAI-compatible chat completions API.
pub struct OpenRouter {
    client: Client,
    api_key: String,
    model: String,
}

impl OpenRouter {
    pub fn new() -> Option<Self> {
        let api_key = std::env::var("OPENROUTER_API_KEY").ok()?;
        if api_key.trim().is_empty() {
            return None;
        }
        let model = std::env::var("OPENROUTER_MODEL").unwrap_or_else(|_| OPENROUTER_MODEL.to_string());
        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()?;
        Some(Self { client, api_key, model })
    }

    pub fn is_available(&self) -> bool {
        !self.api_key.trim().is_empty()
    }

    pub async fn generate_json(&self, prompt: &str) -> Option<Value> {
        let payload = json!({
            "model": self.model.trim(),
            "messages": [{ "role": "user", "content": prompt }],
            "temperature": 0.5,
            "response_format": { "type": "json_object" }
        });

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

        let text = body
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or("{}");

        serde_json::from_str::<Value>(text).ok()
    }

    pub async fn generate_text(&self, prompt: &str) -> Option<String> {
        let payload = json!({
            "model": self.model.trim(),
            "messages": [{ "role": "user", "content": prompt }],
            "temperature": 0.5
        });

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

        body.pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    }
}

/// Unified LLM entry point. Tries providers in priority order:
/// 1. OpenRouter (if OPENROUTER_API_KEY is set)
/// 2. Gemini (if GEMINI_API_KEY is set)
/// 3. Disabled (no keys configured)
pub enum LLM {
    OpenRouter(OpenRouter),
    Gemini(Gemini),
    Disabled,
}

impl LLM {
    /// Select the first available provider from environment variables.
    pub fn from_env() -> Self {
        if let Some(or) = OpenRouter::new() {
            return LLM::OpenRouter(or);
        }
        if let Some(g) = Gemini::new() {
            return LLM::Gemini(g);
        }
        LLM::Disabled
    }

    pub fn is_available(&self) -> bool {
        match self {
            LLM::OpenRouter(o) => o.is_available(),
            LLM::Gemini(g) => g.is_available(),
            LLM::Disabled => false,
        }
    }

    pub async fn generate_json(&self, prompt: &str) -> Option<Value> {
        match self {
            LLM::OpenRouter(o) => o.generate_json(prompt).await,
            LLM::Gemini(g) => g.generate_json(prompt).await,
            LLM::Disabled => None,
        }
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

    pub async fn generate_text(&self, prompt: &str) -> Option<String> {
        match self {
            LLM::OpenRouter(o) => o.generate_text(prompt).await,
            LLM::Gemini(g) => g.generate_text(prompt).await,
            LLM::Disabled => None,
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

    #[test]
    fn llm_disabled_without_keys() {
        std::env::remove_var("GEMINI_API_KEY");
        std::env::remove_var("OPENROUTER_API_KEY");
        assert!(matches!(LLM::from_env(), LLM::Disabled));
        assert!(!LLM::from_env().is_available());
    }

    #[test]
    fn gemini_without_key_is_none() {
        std::env::remove_var("GEMINI_API_KEY");
        assert!(Gemini::new().is_none());
    }

    #[test]
    fn openrouter_without_key_is_none() {
        std::env::remove_var("OPENROUTER_API_KEY");
        assert!(OpenRouter::new().is_none());
    }
}
