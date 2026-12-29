//! Weightage math module.
//! Computes topic weightage scores (0-100) based on syllabus coverage
//! and PYQ frequency, used by GapMap for prioritization.

use serde::{Deserialize, Serialize};

/// A syllabus topic with PYQ frequency data.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopicWeightageInput {
    pub topic_id: String,
    pub topic_name: String,
    pub unit_order: i32,
    pub pyq_count: i32,
    pub total_topics_in_unit: i32,
}

/// Computed weightage result for a topic.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopicWeightage {
    pub topic_id: String,
    pub topic_name: String,
    pub weightage_score: f32, // 0-100
    pub pyq_count: i32,
    pub priority: Priority,
}

/// Priority level for a topic.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum Priority {
    High,    // 70-100
    Medium,  // 40-69
    Low,     // 0-39
}

/// Compute weightage scores for all topics.
///
/// Score formula:
/// - PYQ frequency: 0-60 points (capped at 30 PYQs = 60 points)
/// - Unit position bonus: 0-20 points (earlier units get slight boost for foundational)
/// - Coverage penalty: if pyq_count == 0 but topic is in syllabus, base score of 10
pub fn compute_weightage(inputs: &[TopicWeightageInput]) -> Vec<TopicWeightage> {
    inputs
        .iter()
        .map(|inp| {
            // PYQ frequency component (0-60)
            let pyq_score = (inp.pyq_count as f32).min(30.0) / 30.0 * 60.0;

            // Unit position component (0-20): earlier units slightly higher
            let unit_score = (1.0 / (inp.unit_order as f32 + 1.0)).min(1.0) * 20.0;

            // Base coverage score (0-20): every syllabus topic gets at least some weight
            let coverage_score = if inp.pyq_count > 0 { 20.0 } else { 10.0 };

            let raw = pyq_score + unit_score + coverage_score;
            let score = raw.min(100.0);

            let priority = if score >= 70.0 {
                Priority::High
            } else if score >= 40.0 {
                Priority::Medium
            } else {
                Priority::Low
            };

            TopicWeightage {
                topic_id: inp.topic_id.clone(),
                topic_name: inp.topic_name.clone(),
                weightage_score: score,
                pyq_count: inp.pyq_count,
                priority,
            }
        })
        .collect()
}

/// Sort topics by weightage descending for GapMap display.
pub fn sort_by_weightage(mut topics: Vec<TopicWeightage>) -> Vec<TopicWeightage> {
    topics.sort_by(|a, b| b.weightage_score.partial_cmp(&a.weightage_score).unwrap_or(std::cmp::Ordering::Equal));
    topics
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_weightage_pyq_heavy() {
        let inputs = vec![TopicWeightageInput {
            topic_id: "t1".into(),
            topic_name: "OS".into(),
            unit_order: 1,
            pyq_count: 30,
            total_topics_in_unit: 5,
        }];
        let results = compute_weightage(&inputs);
        assert_eq!(results.len(), 1);
        assert!(results[0].weightage_score >= 70.0, "High PYQ count should give high score, got {}", results[0].weightage_score);
        assert_eq!(results[0].priority, Priority::High);
    }

    #[test]
    fn test_compute_weightage_no_pyqs() {
        let inputs = vec![TopicWeightageInput {
            topic_id: "t2".into(),
            topic_name: "New Topic".into(),
            unit_order: 3,
            pyq_count: 0,
            total_topics_in_unit: 5,
        }];
        let results = compute_weightage(&inputs);
        assert!(results[0].weightage_score < 40.0, "No PYQs should give low score, got {}", results[0].weightage_score);
        assert_eq!(results[0].priority, Priority::Low);
    }

    #[test]
    fn test_sort_by_weightage_descending() {
        let inputs = vec![
            TopicWeightageInput { topic_id: "a".into(), topic_name: "A".into(), unit_order: 1, pyq_count: 5, total_topics_in_unit: 5 },
            TopicWeightageInput { topic_id: "b".into(), topic_name: "B".into(), unit_order: 1, pyq_count: 20, total_topics_in_unit: 5 },
        ];
        let results = sort_by_weightage(compute_weightage(&inputs));
        assert!(results[0].weightage_score >= results[1].weightage_score);
        assert_eq!(results[0].topic_id, "b");
    }

    #[test]
    fn test_score_capped_at_100() {
        let inputs = vec![TopicWeightageInput {
            topic_id: "t".into(),
            topic_name: "T".into(),
            unit_order: 1,
            pyq_count: 1000,
            total_topics_in_unit: 1,
        }];
        let results = compute_weightage(&inputs);
        assert!(results[0].weightage_score <= 100.0);
    }
}
