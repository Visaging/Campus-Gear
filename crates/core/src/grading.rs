//! Grading module.
//! Grades viva answers and mock attempt answers against a rubric.
//! Output: score (0-100) + structured feedback.

use serde::{Deserialize, Serialize};

/// A rubric criterion with weight and max points.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RubricCriterion {
    pub name: String,
    pub weight: f32,          // 0-1, sum of all weights should be 1.0
    pub max_points: f32,      // max points for this criterion
}

/// A single criterion's evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CriterionScore {
    pub name: String,
    pub points_awarded: f32,
    pub max_points: f32,
    pub feedback: String,
}

/// Grading result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GradeResult {
    pub total_score: f32,     // 0-100
    pub max_score: f32,       // usually 100
    pub percentage: f32,      // 0-100
    pub letter_grade: String, // A+ / A / B+ / etc.
    pub criterion_scores: Vec<CriterionScore>,
    pub overall_feedback: String,
}

/// Letter grade thresholds.
fn letter_grade(percentage: f32) -> &'static str {
    match percentage {
        p if p >= 90.0 => "A+",
        p if p >= 85.0 => "A",
        p if p >= 80.0 => "A-",
        p if p >= 75.0 => "B+",
        p if p >= 70.0 => "B",
        p if p >= 65.0 => "B-",
        p if p >= 60.0 => "C+",
        p if p >= 55.0 => "C",
        p if p >= 50.0 => "C-",
        p if p >= 40.0 => "D",
        _ => "F",
    }
}

/// Grade an answer against a rubric.
///
/// `scores` is a list of (criterion_index, points_awarded, feedback) tuples.
/// Returns a GradeResult with weighted total.
pub fn grade(
    rubric: &[RubricCriterion],
    scores: &[(usize, f32, String)],
) -> GradeResult {
    let mut criterion_scores = Vec::new();
    let mut total_weighted = 0.0;
    let mut total_max = 0.0;

    for (idx, points_awarded, feedback) in scores {
        let criterion = &rubric[*idx];
        let clamped_points = points_awarded.min(criterion.max_points).max(0.0);
        let weight = criterion.weight;

        total_weighted += (clamped_points / criterion.max_points) * weight * 100.0;
        total_max += weight * 100.0;

        criterion_scores.push(CriterionScore {
            name: criterion.name.clone(),
            points_awarded: clamped_points,
            max_points: criterion.max_points,
            feedback: feedback.clone(),
        });
    }

    let percentage = if total_max > 0.0 {
        (total_weighted / total_max * 100.0).clamp(0.0, 100.0)
    } else {
        0.0
    };

    let letter_grade = letter_grade(percentage);

    let overall_feedback = if percentage >= 80.0 {
        "Strong understanding. Minor gaps to address.".into()
    } else if percentage >= 60.0 {
        "Good grasp of fundamentals. Review weaker areas.".into()
    } else if percentage >= 40.0 {
        "Partial understanding. Significant revision needed.".into()
    } else {
        "Weak performance. Recommend relearning the topic.".into()
    };

    GradeResult {
        total_score: percentage,
        max_score: 100.0,
        percentage,
        letter_grade: letter_grade.to_string(),
        criterion_scores,
        overall_feedback,
    }
}

/// Grade a mock attempt: score / total_marks converted to percentage.
pub fn grade_mock_attempt(score: i32, total_marks: i32) -> GradeResult {
    let percentage = if total_marks > 0 {
        (score as f32 / total_marks as f32 * 100.0).clamp(0.0, 100.0)
    } else {
        0.0
    };

    GradeResult {
        total_score: percentage,
        max_score: 100.0,
        percentage,
        letter_grade: letter_grade(percentage).to_string(),
        criterion_scores: vec![],
        overall_feedback: if percentage >= 80.0 {
            "Excellent mock performance!".into()
        } else if percentage >= 60.0 {
            "Good mock performance. Review missed questions.".into()
        } else if percentage >= 40.0 {
            "Needs improvement. Focus on weak topics.".into()
        } else {
            "Significant revision required.".into()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_grade_perfect_score() {
        let rubric = vec![
            RubricCriterion { name: "Content".into(), weight: 0.5, max_points: 10.0 },
            RubricCriterion { name: "Clarity".into(), weight: 0.5, max_points: 10.0 },
        ];
        let scores = vec![(0, 10.0, "Great".into()), (1, 10.0, "Clear".into())];

        let result = grade(&rubric, &scores);
        assert_eq!(result.percentage, 100.0);
        assert_eq!(result.letter_grade, "A+");
    }

    #[test]
    fn test_grade_partial_score() {
        let rubric = vec![
            RubricCriterion { name: "Content".into(), weight: 0.5, max_points: 10.0 },
            RubricCriterion { name: "Clarity".into(), weight: 0.5, max_points: 10.0 },
        ];
        let scores = vec![(0, 5.0, "Ok".into()), (1, 8.0, "Good".into())];

        let result = grade(&rubric, &scores);
        // Content: 5/10 * 0.5 * 100 = 25. Clarity: 8/10 * 0.5 * 100 = 40. Total = 65.
        assert!((result.percentage - 65.0).abs() < 0.01);
        assert_eq!(result.letter_grade, "B-");
    }

    #[test]
    fn test_grade_clamps_points() {
        let rubric = vec![RubricCriterion { name: "Content".into(), weight: 1.0, max_points: 10.0 }];
        let scores = vec![(0, 15.0, "Too many points".into())];

        let result = grade(&rubric, &scores);
        assert_eq!(result.percentage, 100.0); // clamped to max_points
    }

    #[test]
    fn test_grade_mock_attempt() {
        let result = grade_mock_attempt(35, 50);
        assert!((result.percentage - 70.0).abs() < 0.01);
        assert_eq!(result.letter_grade, "B");
    }

    #[test]
    fn test_grade_mock_attempt_zero_total() {
        let result = grade_mock_attempt(0, 0);
        assert_eq!(result.percentage, 0.0);
    }

    #[test]
    fn test_letter_grade_boundaries() {
        assert_eq!(letter_grade(90.0), "A+");
        assert_eq!(letter_grade(85.0), "A");
        assert_eq!(letter_grade(80.0), "A-");
        assert_eq!(letter_grade(40.0), "D");
        assert_eq!(letter_grade(39.0), "F");
    }
}
