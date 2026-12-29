//! PYQ clustering module.
//! Groups PYQ questions by topic and computes year-frequency weights
//! used by PYQ Oracle to predict likely questions.

use serde::{Deserialize, Serialize};

/// A PYQ question row from the database.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Question {
    pub id: String,
    pub pyq_paper_id: String,
    pub topic_id: Option<String>,
    pub question_text: String,
    pub marks: i32,
    pub year_seen: i32,
}

/// A cluster of questions grouped by topic with year frequency weights.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cluster {
    pub topic_id: Option<String>,
    pub topic_name: String,
    pub question_count: usize,
    pub year_weights: Vec<(i32, usize)>, // (year, count) pairs
    pub total_marks: i32,
}

/// Cluster a list of PYQ questions by topic and year frequency.
///
/// Returns clusters sorted by question_count descending (most tested topics first).
pub fn cluster_pyqs(questions: &[Question], topic_names: &std::collections::HashMap<String, String>) -> Vec<Cluster> {
    let mut topic_map: std::collections::HashMap<Option<String>, Vec<&Question>> = std::collections::HashMap::new();

    for q in questions {
        topic_map.entry(q.topic_id.clone()).or_default().push(q);
    }

    let mut clusters: Vec<Cluster> = topic_map
        .into_iter()
        .map(|(topic_id, qs)| {
            let mut year_counts: std::collections::HashMap<i32, usize> = std::collections::HashMap::new();
            let mut total_marks = 0;
            for q in &qs {
                *year_counts.entry(q.year_seen).or_insert(0) += 1;
                total_marks += q.marks;
            }
            let mut year_weights: Vec<(i32, usize)> = year_counts.into_iter().collect();
            year_weights.sort_by_key(|w| std::cmp::Reverse(w.1)); // sort by count descending

            let topic_name = topic_id
                .as_ref()
                .and_then(|id| topic_names.get(id).cloned())
                .unwrap_or_else(|| "Uncategorized".to_string());

            Cluster {
                topic_id,
                topic_name,
                question_count: qs.len(),
                year_weights,
                total_marks,
            }
        })
        .collect();

    clusters.sort_by_key(|c| std::cmp::Reverse(c.question_count));
    clusters
}

/// Given a cluster and the current year, compute a "likelihood score" (0-100)
/// for questions from this topic appearing in the next exam.
pub fn likelihood_score(cluster: &Cluster, current_year: i32) -> f32 {
    if cluster.question_count == 0 {
        return 0.0;
    }

    // Base score from question frequency
    let freq_score = (cluster.question_count as f32).min(50.0) / 50.0 * 60.0; // max 60 points

    // Recency bonus: questions seen in recent years weigh more
    let recency_score: f32 = cluster
        .year_weights
        .iter()
        .map(|(year, count)| {
            let age = (current_year - year).abs() as f32;
            let decay = 1.0 / (1.0 + age); // decays with age
            (*count as f32) * decay
        })
        .sum::<f32>()
        .min(40.0); // cap recency at 40 points

    (freq_score + recency_score).min(100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_questions() -> Vec<Question> {
        vec![
            Question {
                id: "q1".into(),
                pyq_paper_id: "p1".into(),
                topic_id: Some("t1".into()),
                question_text: "OS scheduling".into(),
                marks: 10,
                year_seen: 2023,
            },
            Question {
                id: "q2".into(),
                pyq_paper_id: "p1".into(),
                topic_id: Some("t1".into()),
                question_text: "Memory management".into(),
                marks: 10,
                year_seen: 2023,
            },
            Question {
                id: "q3".into(),
                pyq_paper_id: "p2".into(),
                topic_id: Some("t1".into()),
                question_text: "Deadlock".into(),
                marks: 15,
                year_seen: 2024,
            },
            Question {
                id: "q4".into(),
                pyq_paper_id: "p2".into(),
                topic_id: Some("t2".into()),
                question_text: "SQL joins".into(),
                marks: 10,
                year_seen: 2022,
            },
        ]
    }

    #[test]
    fn test_cluster_pyqs_groups_by_topic() {
        let qs = sample_questions();
        let topic_names: std::collections::HashMap<String, String> = [
            ("t1".into(), "Operating Systems".into()),
            ("t2".into(), "Databases".into()),
        ]
        .into_iter()
        .collect();

        let clusters = cluster_pyqs(&qs, &topic_names);
        assert_eq!(clusters.len(), 2);

        let os_cluster = clusters.iter().find(|c| c.topic_id.as_deref() == Some("t1")).unwrap();
        assert_eq!(os_cluster.topic_name, "Operating Systems");
        assert_eq!(os_cluster.question_count, 3);
        assert_eq!(os_cluster.total_marks, 35);

        let db_cluster = clusters.iter().find(|c| c.topic_id.as_deref() == Some("t2")).unwrap();
        assert_eq!(db_cluster.question_count, 1);
    }

    #[test]
    fn test_clusters_sorted_by_count_descending() {
        let qs = sample_questions();
        let topic_names: std::collections::HashMap<String, String> = [
            ("t1".into(), "OS".into()),
            ("t2".into(), "DB".into()),
        ]
        .into_iter()
        .collect();

        let clusters = cluster_pyqs(&qs, &topic_names);
        assert!(clusters[0].question_count >= clusters[1].question_count);
    }

    #[test]
    fn test_likelihood_score_range() {
        let qs = sample_questions();
        let topic_names: std::collections::HashMap<String, String> = [("t1".into(), "OS".into())].into_iter().collect();
        let clusters = cluster_pyqs(&qs, &topic_names);
        let os_cluster = &clusters[0];

        let score = likelihood_score(os_cluster, 2025);
        assert!((0.0..=100.0).contains(&score));
    }

    #[test]
    fn test_empty_input() {
        let clusters = cluster_pyqs(&[], &std::collections::HashMap::new());
        assert!(clusters.is_empty());
    }
}
