//! Gap analysis module.
//! Compares user's internal marks against syllabus coverage to produce
//! a gap report: weak topics, strong topics, and a fix plan.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// A topic with the user's internal marks and syllabus weightage.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopicCoverage {
    pub topic_id: String,
    pub topic_name: String,
    pub internal_marks: Option<f32>,    // marks obtained (None = not assessed)
    pub max_marks: Option<f32>,          // max possible marks
    pub weightage_score: f32,            // 0-100 from weightage module
    pub pyq_count: i32,                  // how many PYQs for this topic
}

/// Gap analysis result for a course.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GapReport {
    pub course_id: String,
    pub course_name: String,
    pub weak_topics: Vec<WeakTopic>,
    pub strong_topics: Vec<StrongTopic>,
    pub overall_coverage_pct: f32,
    pub fix_plan: Vec<FixStep>,
}

/// A weak topic that needs attention.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WeakTopic {
    pub topic_id: String,
    pub topic_name: String,
    pub marks_pct: f32,          // 0-100 (0 if not assessed)
    pub weightage_score: f32,    // 0-100
    pub pyq_count: i32,
    pub priority: Priority,      // derived from weightage + marks
}

/// A strong topic.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StrongTopic {
    pub topic_id: String,
    pub topic_name: String,
    pub marks_pct: f32,
    pub weightage_score: f32,
}

/// A fix plan step.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FixStep {
    pub topic_id: String,
    pub topic_name: String,
    pub action: String,          // e.g. "Revise PYQs from last 3 years"
    pub estimated_hours: f32,
    pub order: i32,
}

/// Priority level for a weak topic.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum Priority {
    Critical,  // high weightage + low marks
    High,      // high weightage or low marks
    Medium,    // moderate
    Low,       // low weightage, decent marks
}

/// Analyze gaps for a course given topic coverage data.
///
/// Thresholds:
/// - marks_pct < 50% → weak
/// - marks_pct >= 75% → strong
/// - 50-75% → adequate (not in either list)
pub fn analyze_gaps(
    course_id: &str,
    course_name: &str,
    topics: &[TopicCoverage],
) -> GapReport {
    let mut weak_topics = Vec::new();
    let mut strong_topics = Vec::new();
    let mut total_marks_pct = 0.0;
    let mut assessed_count = 0;

    for topic in topics {
        let marks_pct = match (topic.internal_marks, topic.max_marks) {
            (Some(m), Some(max)) if max > 0.0 => m / max * 100.0,
            _ => 0.0, // not assessed
        };

        if topic.internal_marks.is_some() {
            total_marks_pct += marks_pct;
            assessed_count += 1;
        }

        let priority = if marks_pct < 50.0 && topic.weightage_score >= 70.0 {
            Priority::Critical
        } else if marks_pct < 50.0 || topic.weightage_score >= 70.0 {
            Priority::High
        } else if marks_pct < 75.0 {
            Priority::Medium
        } else {
            Priority::Low
        };

        if marks_pct < 50.0 && topic.internal_marks.is_some() {
            weak_topics.push(WeakTopic {
                topic_id: topic.topic_id.clone(),
                topic_name: topic.topic_name.clone(),
                marks_pct,
                weightage_score: topic.weightage_score,
                pyq_count: topic.pyq_count,
                priority,
            });
        } else if marks_pct >= 75.0 && topic.internal_marks.is_some() {
            strong_topics.push(StrongTopic {
                topic_id: topic.topic_id.clone(),
                topic_name: topic.topic_name.clone(),
                marks_pct,
                weightage_score: topic.weightage_score,
            });
        }
    }

    let overall_coverage_pct = if assessed_count > 0 {
        total_marks_pct / assessed_count as f32
    } else {
        0.0
    };

    // Sort weak topics: Critical first, then by weightage desc
    weak_topics.sort_by(|a, b| {
        let pa = match a.priority { Priority::Critical => 4, Priority::High => 3, Priority::Medium => 2, Priority::Low => 1 };
        let pb = match b.priority { Priority::Critical => 4, Priority::High => 3, Priority::Medium => 2, Priority::Low => 1 };
        pb.cmp(&pa).then_with(|| b.weightage_score.partial_cmp(&a.weightage_score).unwrap_or(std::cmp::Ordering::Equal))
    });

    // Build fix plan from weak topics (top 5)
    let fix_plan: Vec<FixStep> = weak_topics
        .iter()
        .take(5)
        .enumerate()
        .map(|(i, wt)| FixStep {
            topic_id: wt.topic_id.clone(),
            topic_name: wt.topic_name.clone(),
            action: match wt.priority {
                Priority::Critical => format!("Immediate: Revise {} PYQs & notes", wt.topic_name),
                Priority::High => format!("Focus: Review {} concepts & solve PYQs", wt.topic_name),
                Priority::Medium => format!("Practice: Solve {} questions from past papers", wt.topic_name),
                Priority::Low => format!("Maintain: Quick review of {}", wt.topic_name),
            },
            estimated_hours: match wt.priority {
                Priority::Critical => 4.0,
                Priority::High => 3.0,
                Priority::Medium => 2.0,
                Priority::Low => 1.0,
            },
            order: i as i32 + 1,
        })
        .collect();

    GapReport {
        course_id: course_id.to_string(),
        course_name: course_name.to_string(),
        weak_topics,
        strong_topics,
        overall_coverage_pct,
        fix_plan,
    }
}

/// Build a fix plan map keyed by course (for multiple courses).
pub fn analyze_gaps_multi(
    courses: &[(&str, &str, Vec<TopicCoverage>)],
) -> HashMap<String, GapReport> {
    let mut result = HashMap::new();
    for (course_id, course_name, topics) in courses {
        let report = analyze_gaps(course_id, course_name, topics);
        result.insert(course_id.to_string(), report);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_analyze_gaps_identifies_weak_and_strong() {
        let topics = vec![
            TopicCoverage {
                topic_id: "t1".into(),
                topic_name: "OS".into(),
                internal_marks: Some(20.0),
                max_marks: Some(50.0), // 40% → weak
                weightage_score: 80.0,
                pyq_count: 10,
            },
            TopicCoverage {
                topic_id: "t2".into(),
                topic_name: "DB".into(),
                internal_marks: Some(45.0),
                max_marks: Some(50.0), // 90% → strong
                weightage_score: 60.0,
                pyq_count: 5,
            },
            TopicCoverage {
                topic_id: "t3".into(),
                topic_name: "CN".into(),
                internal_marks: None,
                max_marks: None, // not assessed
                weightage_score: 50.0,
                pyq_count: 3,
            },
        ];

        let report = analyze_gaps("c1", "OS Course", &topics);

        assert_eq!(report.weak_topics.len(), 1);
        assert_eq!(report.weak_topics[0].topic_id, "t1");
        assert_eq!(report.weak_topics[0].priority, Priority::Critical);

        assert_eq!(report.strong_topics.len(), 1);
        assert_eq!(report.strong_topics[0].topic_id, "t2");

        assert!((report.overall_coverage_pct - 65.0).abs() < 0.01); // (40+90)/2
    }

    #[test]
    fn test_fix_plan_limited_to_5() {
        let topics: Vec<TopicCoverage> = (0..7)
            .map(|i| TopicCoverage {
                topic_id: format!("t{}", i),
                topic_name: format!("Topic {}", i),
                internal_marks: Some(30.0),
                max_marks: Some(100.0), // 30% → weak
                weightage_score: 80.0,
                pyq_count: 10,
            })
            .collect();

        let report = analyze_gaps("c1", "Course", &topics);
        assert_eq!(report.fix_plan.len(), 5);
        assert_eq!(report.fix_plan[0].order, 1);
        assert_eq!(report.fix_plan[4].order, 5);
    }

    #[test]
    fn test_no_assessed_topics() {
        let topics = vec![TopicCoverage {
            topic_id: "t1".into(),
            topic_name: "New".into(),
            internal_marks: None,
            max_marks: None,
            weightage_score: 50.0,
            pyq_count: 0,
        }];
        let report = analyze_gaps("c1", "Course", &topics);
        assert_eq!(report.overall_coverage_pct, 0.0);
        assert!(report.weak_topics.is_empty());
        assert!(report.strong_topics.is_empty());
    }

    #[test]
    fn test_priority_critical() {
        let topics = vec![TopicCoverage {
            topic_id: "t1".into(),
            topic_name: "Hard Topic".into(),
            internal_marks: Some(20.0),
            max_marks: Some(100.0), // 20%
            weightage_score: 90.0,
            pyq_count: 15,
        }];
        let report = analyze_gaps("c1", "Course", &topics);
        assert_eq!(report.weak_topics[0].priority, Priority::Critical);
    }
}
