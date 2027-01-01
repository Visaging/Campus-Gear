"""VivaBot: owned PYQs, optional AI questions and deterministic rubric grading."""

import json
import math
import re
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StrictInt

from .ai import generate_json
from .auth import current_user
from .db import execute, fetch_one, query, records
from .streak import try_award_xp

router = APIRouter()


class StartSessionRequest(BaseModel):
    course_id: str | None = None
    topic_name: str | None = None
    mode: str | None = None
    count: StrictInt | None = None
    difficulty: str | None = None


class GradeRequest(BaseModel):
    session_id: str = ''
    answers: list[str]


TEMPLATES = {
    'easy': (
        'What is {t} in simple terms?',
        'Name two key ideas in {t}.',
        'Give one example of {t}.',
        'Why do students study {t} in practice?',
    ),
    'moderate': (
        'Explain {t} in your own words — cover the core idea and why it matters.',
        'Describe the key components or steps of {t} with a concrete example.',
        'What are the common mistakes students make in {t}, and how do you avoid them?',
        'Compare two approaches or techniques related to {t} and say when each is used.',
        'Walk through a real-world application of {t}.',
        'If you had to teach {t} to a junior in 2 minutes, what would you say?',
    ),
    'hard': (
        'Analyze the trade-offs involved in {t} and justify your stance.',
        'Derive or prove a central result of {t} step by step.',
        'Critique a common implementation of {t} and propose a better alternative.',
        'How does {t} interact with adjacent concepts — where does it break down?',
        'Design a small system or experiment around {t} and explain your choices.',
    ),
}


def _bank(user_id: str, course_id: str, topic: str, count: int) -> list[dict]:
    rows = query('''SELECT q.question_text,q.marks FROM questions q
                    JOIN pyq_papers p ON q.pyq_paper_id=p.id JOIN courses c ON p.course_id=c.id
                    LEFT JOIN topics t ON q.topic_id=t.id
                    WHERE c.user_id=? AND (?='' OR c.id=?) AND (?='' OR LOWER(t.name) LIKE ?)
                    ORDER BY RANDOM() LIMIT ?''',
                 [user_id, course_id, course_id, topic, f'%{topic.lower()}%', count])
    return [{'question_text': text, 'marks': max(1, marks or 0), 'source': 'pyq'}
            for text, marks in rows if text and text.strip()]


def _generate(topic: str, difficulty: str, needed: int) -> list[dict]:
    if not needed:
        return []
    result = generate_json(
        f'Generate {needed} concise oral-viva questions on the topic {json.dumps(topic)} at {difficulty} difficulty. '
        'Return ONLY a JSON object with a "questions" array of objects with keys '
        '"question_text" (string) and "marks" (integer 5-15).'
    )
    items = result.get('questions') if isinstance(result, dict) else None
    if not isinstance(items, list):
        return []
    questions = []
    for item in items[:needed]:
        if not isinstance(item, dict):
            continue
        text = item.get('question_text', item.get('question'))
        if not isinstance(text, str) or not 12 <= len(text.strip().encode('utf-8')) <= 360:
            continue
        marks = item.get('marks')
        if type(marks) is not int or not -(2**63) <= marks < 2**63:
            marks = 10
        questions.append({'question_text': text.strip(), 'marks': min(20, max(2, marks)), 'source': 'llm'})
    return questions


@router.post('/viva/session')
def start_session(req: StartSessionRequest, user_id: str = Depends(current_user)):
    if len(req.course_id or '') > 128:
        raise HTTPException(400, 'course_id must be at most 128 characters')
    if len(req.topic_name or '') > 200:
        raise HTTPException(400, 'topic_name must be at most 200 characters')
    if len(req.mode or '') > 16:
        raise HTTPException(400, "mode must be 'text' or 'voice'")
    if len(req.difficulty or '') > 16:
        raise HTTPException(400, "difficulty must be 'easy', 'moderate', or 'hard'")
    course_id = (req.course_id or '').strip()
    topic = (req.topic_name or '').strip()
    if not course_id and not topic:
        raise HTTPException(400, 'provide course_id or topic_name')
    if req.count is not None and req.count < 0:
        raise HTTPException(400, 'count must be non-negative')
    count = 3 if req.count is None else min(8, max(1, req.count))
    mode = 'voice' if req.mode == 'voice' else 'text'
    difficulty = req.difficulty if req.difficulty in ('easy', 'hard') else 'moderate'
    topic_name = topic
    if course_id:
        course = fetch_one('SELECT name FROM courses WHERE id=? AND user_id=?', [course_id, user_id])
        if not course:
            raise HTTPException(404, 'course not found')
        topic_name = topic or course['name']

    questions = _bank(user_id, course_id, topic, count)
    label = topic_name if topic_name.strip() else 'this topic'
    generated = _generate(label, difficulty, count - len(questions))
    generation_mode = ('pyq+' if questions else '') + ('llm' if generated else 'template')
    seen = {q['question_text'] for q in questions}
    for question in generated:
        if question['question_text'] not in seen:
            questions.append(question)
            seen.add(question['question_text'])
    for template in TEMPLATES[difficulty]:
        if len(questions) >= count:
            break
        text = template.format(t=label)
        if text not in seen:
            questions.append({'question_text': text, 'marks': 10, 'source': 'generated'})
            seen.add(text)
    session_id = str(uuid4())
    meta = {'topic_name': topic_name, 'difficulty': difficulty, 'generation_mode': generation_mode,
            'questions': questions}
    execute('''INSERT INTO viva_sessions (id,user_id,mode,score,transcript,feedback) VALUES (?,?,?,0,'',?)''',
            [session_id, user_id, mode, json.dumps(meta)])
    return {'session_id': session_id, 'mode': mode, **meta}


STOPWORDS = frozenset('''a an the and or but if then else of in on at to for with by from as is are was were
be been being it its this that these those what why how when where which who whom do does did explain describe
define discuss state write short note notes list compare comparison difference differences between give example
examples derive prove show draw neat diagram any two three following about into over under can could should would
will shall may might must not no yes also each their there they them use used using your you we our own words
detail brief briefly advantages disadvantages justify suitable'''.split())
LETTERS = ((90, 'A+'), (85, 'A'), (80, 'A-'), (75, 'B+'), (70, 'B'), (65, 'B-'),
           (60, 'C+'), (55, 'C'), (50, 'C-'), (40, 'D'))
ANSWER_FEEDBACK = ('Weak performance. Recommend relearning the topic.',
                   'Partial understanding. Significant revision needed.',
                   'Good grasp of fundamentals. Review weaker areas.',
                   'Strong understanding. Minor gaps to address.')
MOCK_FEEDBACK = ('Significant revision required.', 'Needs improvement. Focus on weak topics.',
                 'Good mock performance. Review missed questions.', 'Excellent mock performance!')


def _letter(score: float) -> str:
    return next((grade for threshold, grade in LETTERS if score >= threshold), 'F')


def _result(score: float, criteria: list[dict] | None = None) -> dict:
    feedback = ANSWER_FEEDBACK if criteria else MOCK_FEEDBACK
    band = sum(score >= threshold for threshold in (40, 60, 80))
    return {'total_score': score, 'max_score': 100, 'percentage': score, 'letter_grade': _letter(score),
            'criterion_scores': criteria or [], 'overall_feedback': feedback[band]}


def _tokens(text: str) -> list[str]:
    return [word.lower() for word in re.findall(r'[^\W_]+', text)]


def _grade_answer(question: str, answer: str) -> dict:
    terms = list(dict.fromkeys(w for w in _tokens(question) if len(w) >= 3 and w not in STOPWORDS))[:8]
    tokens = _tokens(answer)
    content = [w for w in tokens if len(w) >= 2 and w not in STOPWORDS]
    distinct = set(content)
    # Prefixes shorter than four characters only match the exact same short word.
    prefixes = {w[:4] for w in distinct}
    matched = [term for term in terms if term[:4] in prefixes]
    total, n = len(tokens), len(content)
    if not total:
        relevance, relevance_note = 0.0, 'No answer provided.'
    elif not terms:
        relevance, relevance_note = 6.0, f'No key terms to match against — answered in {total} words.'
    elif not matched:
        relevance, relevance_note = 0.0, f"None of the expected key terms appeared ({', '.join(terms)})."
    else:
        relevance = len(matched) / len(terms) * 10
        relevance_note = f"Covered {len(matched)}/{len(terms)} key terms: {', '.join(matched)}."
    depth = min(1.0, n / 25) * 10
    if not total:
        depth_note = 'No answer provided.'
    elif n >= 25:
        depth_note = f'Good depth ({n} content words).'
    else:
        depth_note = f'{n} content words — aim for 25+ with an example.'
    if total < 5:
        clarity, clarity_note = 0.0, 'Too brief — answer in full sentences.'
    else:
        clarity = 5 + 5 * len(distinct) / max(n, 1)
        clarity_note = f'{total} words, {len(distinct)} distinct content terms.'
    criteria = [
        {'name': 'Relevance', 'points_awarded': relevance, 'max_points': 10, 'feedback': relevance_note},
        {'name': 'Depth', 'points_awarded': depth, 'max_points': 10, 'feedback': depth_note},
        {'name': 'Clarity', 'points_awarded': clarity, 'max_points': 10, 'feedback': clarity_note},
    ]
    score = relevance * 4 + depth * 3.5 + clarity * 2.5
    graded = {'question_text': question, 'answer_text': answer, 'key_terms': terms,
              'matched_terms': matched, 'result': _result(score, criteria)}
    if score < 75:
        missing = ', '.join([t for t in terms if t not in matched][:3])
        graded['follow_up_prompt'] = (
            f'Follow-up: How do {missing} fit into your explanation? Answer in 2–3 sentences with an example.'
            if missing else f'Follow-up: Give one concrete example illustrating your answer to "{question[:100]}".'
        )
    return graded


def _metadata(raw: str) -> dict:
    try:
        meta = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return meta if isinstance(meta, dict) else {}


def _topic(meta: dict) -> str:
    return meta['topic_name'] if isinstance(meta.get('topic_name'), str) else 'General'


@router.post('/viva/grade')
def grade_session(req: GradeRequest, user_id: str = Depends(current_user)):
    if not 1 <= len(req.session_id) <= 128:
        raise HTTPException(400, 'session_id is required (max 128 characters)')
    if len(req.answers) > 20:
        raise HTTPException(400, 'answers must have at most 20 entries')
    row = fetch_one('SELECT mode,feedback FROM viva_sessions WHERE id=? AND user_id=?', [req.session_id, user_id])
    if not row:
        raise HTTPException(404, 'viva session not found')
    meta = _metadata(row['feedback'])
    questions = meta.get('questions')
    if not isinstance(questions, list) or not questions or not all(
        isinstance(q, dict) and isinstance(q.get('question_text'), str) and isinstance(q.get('source'), str)
        and type(q.get('marks')) is int for q in questions
    ):
        raise HTTPException(400, 'this session has no questions')
    if len(req.answers) != len(questions):
        raise HTTPException(400, f'expected {len(questions)} answers, got {len(req.answers)}')

    graded = [_grade_answer(q['question_text'], answer) for q, answer in zip(questions, req.answers)]
    score = math.floor(sum(g['result']['percentage'] for g in graded) / len(graded) + 0.5)
    transcript = '\n'.join(f"Q: {g['question_text']}\nA: {g['answer_text'].strip()}\n" for g in graded)
    results = [{'question_text': g['question_text'], 'score': g['result']['percentage'],
                'letter_grade': g['result']['letter_grade']} for g in graded]
    summary = {'topic_name': _topic(meta), 'questions': questions, 'results': results}
    execute('''UPDATE viva_sessions SET score=?,transcript=?,feedback=? WHERE id=? AND user_id=?''',
            [score, transcript, json.dumps(summary), req.session_id, user_id])
    try_award_xp(user_id, 15 + math.floor(score / 5 + 0.5))
    return {'session_id': req.session_id, 'topic_name': summary['topic_name'],
            'mode': 'voice' if row['mode'] == 'voice' else 'text', 'answers': graded,
            'overall': _result(score), 'next_difficulty': 'hard' if score >= 80 else 'moderate' if score >= 50 else 'easy'}


@router.get('/viva/sessions')
def list_sessions(user_id: str = Depends(current_user)):
    sessions = records('''SELECT id,mode,score,feedback,created_at FROM viva_sessions WHERE user_id=?
                          ORDER BY created_at DESC,rowid DESC LIMIT 20''', [user_id])
    for row in sessions:
        row['topic_name'] = _topic(_metadata(row.pop('feedback')))
        row['score'] = row['score'] or 0.0
        row['mode'] = row['mode'] or ''
        row['letter_grade'] = _letter(math.floor(row['score'] + 0.5))
    return {'sessions': sessions}
