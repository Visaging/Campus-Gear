//! AI-powered topic matching for PYQ questions against a syllabus.
//!
//! The only AI step in the batch-upload pipeline: given an extracted question
//! text and a list of syllabus topic names, classify which topic it belongs
//! to, or flag it as out of syllabus. OpenRouter (free models) is primary,
//! Gemini is the runtime fallback. When no AI keys are configured, a
//! deterministic keyword matcher is used instead so the feature still works.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::Semaphore;

use crate::llm::LLM;

/// Result of matching a single question against a syllabus topic set.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopicMatch {
    /// The matched topic name, or "General"/empty if none matched.
    pub topic_name: String,
    /// Confidence score 0.0–1.0 from the model.
    pub confidence: f32,
    /// True when the question does not belong to any syllabus topic.
    pub out_of_syllabus: bool,
}

/// Deterministic keyword-based matcher (no AI keys required).
fn keyword_match(question: &str, topics: &[String]) -> TopicMatch {
    let ql = question.to_ascii_lowercase();
    for topic in topics {
        let tl = topic.to_ascii_lowercase();
        if tl.len() >= 3 && ql.contains(&tl) {
            return TopicMatch {
                topic_name: topic.clone(),
                confidence: 0.6,
                out_of_syllabus: false,
            };
        }
    }
    // Built-in keyword fallback (same map used by pyq_extract).
    // Only return a keyword match if the mapped topic is actually in the syllabus;
    // otherwise the question is out of syllabus.
    for (kw, mapped) in [
        ("deadlock", "Deadlocks"),
        ("paging", "Memory Management"),
        ("scheduling", "CPU Scheduling"),
        ("semaphore", "Synchronization"),
        ("normalization", "Normalization"),
        ("sql", "SQL & Queries"),
        ("binary tree", "Trees"),
        ("dijkstra", "Graphs"),
        ("recursion", "Recursion"),
        ("pointer", "Pointers"),
        ("sorting", "Sorting"),
        ("tcp", "Transport Layer"),
        ("http", "Application Layer"),
        ("matrix", "Matrices"),
        ("eigen", "Eigenvalues"),
        ("integral", "Calculus"),
        ("derivative", "Calculus"),
        ("quantum", "Quantum Mechanics"),
        ("laser", "Optics"),
    ] {
        if ql.contains(kw)
            && topics.iter().any(|t| t.eq_ignore_ascii_case(mapped))
        {
            return TopicMatch {
                topic_name: mapped.to_string(),
                confidence: 0.5,
                out_of_syllabus: false,
            };
        }
    }
    TopicMatch {
        topic_name: "General".to_string(),
        confidence: 0.3,
        out_of_syllabus: true,
    }
}

/// Match one question against syllabus topics using AI (with deterministic fallback).
pub async fn match_question(
    llm: &LLM,
    question_text: &str,
    topics: &[String],
) -> TopicMatch {
    if topics.is_empty() {
        return keyword_match(question_text, topics);
    }

    let topic_list = topics.join("\n- ");
    let prompt = format!(
        "You are matching an exam question to a syllabus topic list.\n\
         Question: \"{question_text}\"\n\
         Syllabus topics:\n- {topic_list}\n\n\
         Decide which topic this question belongs to. If none fit, mark it out of syllabus.\
         Return ONLY JSON: {{\"topic_name\": \"<exact topic name from list or \\\"General\\\">\", \"confidence\": <0.0-1.0>, \"out_of_syllabus\": <true/false>}}",
    );

    if let Some(Value::Object(obj)) = llm.generate_json(&prompt).await {
        let topic_name = obj
            .get("topic_name")
            .and_then(|v| v.as_str())
            .unwrap_or("General")
            .to_string();
        let confidence = obj
            .get("confidence")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.5) as f32;
        let out_of_syllabus = obj
            .get("out_of_syllabus")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        return TopicMatch {
            topic_name,
            confidence,
            out_of_syllabus,
        };
    }

    keyword_match(question_text, topics)
}

/// How many LLM matches to run concurrently — bounded so we don't hammer the
/// free tier while still running question matches in parallel. Override via
/// `PYQ_MATCH_CONCURRENCY`.
fn match_concurrency_cap() -> usize {
    std::env::var("PYQ_MATCH_CONCURRENCY")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .filter(|&n| n > 0)
        .unwrap_or(4)
}

/// Batch-match many questions in parallel, bounded by a semaphore to avoid
/// hammering the free LLM tier. Results are returned in input order.
pub async fn match_questions(
    llm: &LLM,
    questions: &[String],
    topics: &[String],
) -> Vec<TopicMatch> {
    let cap = match_concurrency_cap();
    let sem = Arc::new(Semaphore::new(cap));
    let mut handles = Vec::with_capacity(questions.len());
    for q in questions {
        let llm = llm.clone();
        let topics = topics.to_vec();
        let q = q.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.expect("semaphore closed");
            match_question(&llm, &q, &topics).await
        }));
    }
    let mut results = Vec::with_capacity(questions.len());
    for h in handles {
        match h.await {
            Ok(m) => results.push(m),
            Err(e) => {
                tracing::error!(error = %e, "matching task joined with error");
                results.push(TopicMatch {
                    topic_name: "General".to_string(),
                    confidence: 0.0,
                    out_of_syllabus: false,
                });
            }
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn keyword_match_flags_out_of_syllabus() {
        let llm = LLM::default(); // no keys -> deterministic fallback
        let topics = vec!["CPU Scheduling".to_string(), "Deadlocks".to_string()];
        let m = match_question(&llm, "What is a deadlock in operating systems?", &topics).await;
        assert!(!m.out_of_syllabus);
        assert_eq!(m.topic_name, "Deadlocks");

        let m2 = match_question(&llm, "Explain quantum entanglement.", &topics).await;
        assert!(m2.topic_name == "General" || m2.out_of_syllabus);
    }
}
