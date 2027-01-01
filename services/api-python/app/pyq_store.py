"""Owner-scoped PYQ reads, clustering and ordered transaction construction."""

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from threading import Lock
from uuid import uuid4

from fastapi import HTTPException

from . import db, streak
from .pyq_extract import Question

# Course names and syllabus topics have no uniqueness constraint. Serialize the
# lookup + batch within this process, never holding a lock during provider work.
_locks = [Lock() for _ in range(64)]


@dataclass
class Paper:
    title: str
    year: int
    exam_type: str
    questions: list[Question]
    file_name: str = ''
    file_type: str = ''
    id: str = field(default_factory=lambda: str(uuid4()))


def current_year() -> int:
    return datetime.now(timezone.utc).year


def _find(user: str, name: str) -> dict | None:
    return db.fetch_one("""SELECT id FROM courses WHERE user_id=? AND name=? COLLATE NOCASE
                           AND id NOT LIKE 'portal-sync-%' ORDER BY created_at, rowid LIMIT 1""", [user, name])


def _course(user: str, cid: str) -> dict:
    course = db.fetch_one("""SELECT id,name,code FROM courses WHERE user_id=? AND id=?
                             AND id NOT LIKE 'portal-sync-%'""", [user, cid])
    if not course:
        raise HTTPException(404, 'Course not found.')
    return course


def _topics(cid: str) -> list[dict]:
    return db.records('''SELECT t.id,t.name FROM topics t JOIN syllabi s ON s.id=t.syllabus_id
                         WHERE s.course_id=? ORDER BY t.name COLLATE NOCASE,t.rowid''', [cid])


def known_topics(user: str, name: str) -> list[str]:
    course = _find(user, name)
    return [r['name'] for r in _topics(course['id'])] if course else []


def save(user: str, name: str, code: str, names: list[str], papers: list[Paper],
         *, syllabus: bool = False) -> dict:
    """Only explicit manual labels or supplied syllabus names may create topics."""
    with _locks[hash(user) % len(_locks)]:
        statements: list[tuple[str, list]] = []
        course = _find(user, name)
        cid = course['id'] if course else str(uuid4())
        if not course:
            statements.append(('INSERT INTO courses(id,user_id,name,code) VALUES(?,?,?,?)',
                               [cid, user, name, code]))
        unit = db.fetch_one('''SELECT id FROM syllabi WHERE course_id=?
                               ORDER BY unit_order,rowid LIMIT 1''', [cid]) if course else None
        sid = unit['id'] if unit else str(uuid4())
        if not unit:
            statements.append(("INSERT INTO syllabi(id,course_id,unit_name,unit_order) VALUES(?,?,'General',0)",
                               [sid, cid]))
        topics = {r['name'].casefold(): r['id'] for r in _topics(cid)} if unit else {}
        created = 0
        for label in names:
            key = label.casefold()
            if key and key not in topics:
                topics[key] = str(uuid4())
                created += 1
                statements.append(('INSERT INTO topics(id,syllabus_id,name) VALUES(?,?,?)',
                                   [topics[key], sid, label]))

        for paper in papers:
            statements.append(('''INSERT INTO pyq_papers
                (id,course_id,title,year,exam_type,total_marks,file_name,file_type) VALUES(?,?,?,?,?,?,?,?)''',
                [paper.id, cid, paper.title, paper.year, paper.exam_type, sum(q.marks for q in paper.questions),
                 paper.file_name, paper.file_type]))
            for q in paper.questions:
                tid = topics.get(q.topic.casefold()) if q.topic and not q.outside else None
                statements.append(('''INSERT INTO questions
                    (id,pyq_paper_id,topic_id,question_text,marks,year_seen,topic_match_confidence,out_of_syllabus)
                    VALUES(?,?,?,?,?,?,?,?)''',
                    [str(uuid4()), paper.id, tid, q.text, q.marks, paper.year, q.confidence, int(q.outside)]))
        if papers:
            # Older uploads can have a topic ID even when marked outside the syllabus.
            statements.append(('''UPDATE topics SET pyq_count=(
                SELECT COUNT(*) FROM questions q JOIN pyq_papers p ON p.id=q.pyq_paper_id
                WHERE q.topic_id=topics.id AND p.course_id=? AND COALESCE(q.out_of_syllabus,0)=0)
                WHERE syllabus_id IN (SELECT id FROM syllabi WHERE course_id=?)''', [cid, cid]))
        if statements:
            db.batch(statements)
    if syllabus and created:
        # Follow the shared learning-reward policy (perk multiplier, post-commit only).
        streak.try_award_xp(user, 25)
    result = {'course_id': cid, 'topics_created': created}
    if syllabus:
        result['syllabus_id'] = sid
    if papers:
        result['questions_added'] = sum(len(p.questions) for p in papers)
        if syllabus:
            result['papers_created'] = len(papers)
        else:
            result['paper_id'] = papers[0].id
    return result


def courses(user: str) -> dict:
    rows = db.records("""SELECT c.id,c.name,c.code,
        (SELECT COUNT(*) FROM pyq_papers p WHERE p.course_id=c.id) AS papers,
        (SELECT COUNT(*) FROM questions q JOIN pyq_papers p ON p.id=q.pyq_paper_id
         WHERE p.course_id=c.id) AS questions
        FROM courses c WHERE c.user_id=? AND c.id NOT LIKE 'portal-sync-%'
        ORDER BY c.created_at DESC,c.rowid DESC""", [user])
    return {'courses': rows}


def topic_insights(user: str, cid: str) -> dict:
    course = _course(user, cid)
    year = current_year()
    weights = defaultdict(list)
    for row in db.records('''SELECT q.topic_id,COALESCE(q.year_seen,0) AS year,COUNT(*) AS n
            FROM questions q JOIN pyq_papers p ON q.pyq_paper_id=p.id
            WHERE p.course_id=? AND q.topic_id IS NOT NULL AND COALESCE(q.out_of_syllabus,0)=0
            GROUP BY q.topic_id,COALESCE(q.year_seen,0) ORDER BY year DESC''', [cid]):
        weights[row['topic_id']].append((row['year'], row['n']))
    topics = []
    for topic in _topics(cid):
        counts = weights[topic['id']]
        total = sum(n for _, n in counts)
        recent = sum(n for y, n in counts if y >= year - 2)
        topics.append({'topic_id': topic['id'], 'topic_name': topic['name'], 'syllabus_covered': True,
                       'pyq_count': total, 'year_weights': counts,
                       'likelihood': min(1.0, 0.6 + recent * 0.15) if total else 0.1})
    return {'course_id': cid, 'course_name': course['name'], 'current_year': year, 'topics': topics}


def _cluster(tid: str | None, name: str, questions: list[dict], year: int) -> dict:
    years = Counter(q['year_seen'] for q in questions)
    count = len(questions)
    frequency = min(count, 50) * 60 / 50
    recency = min(sum(n / (1 + abs(year - y)) for y, n in years.items()), 40)
    # Core scores are percentages; both clients expect a fraction here.
    return {'topic_id': tid, 'topic_name': name, 'question_count': count,
            'total_marks': sum(q['marks'] for q in questions), 'year_weights': years.most_common(),
            'likelihood': (frequency + recency) / 100 if count else 0.1, 'syllabus_covered': tid is not None}


def detail(user: str, cid: str) -> dict:
    course = _course(user, cid)
    papers = db.records('''SELECT p.id,p.title,COALESCE(p.year,0) AS year,COALESCE(p.exam_type,'') AS exam_type,
            COALESCE(p.total_marks,0) AS total_marks,COUNT(q.id) AS question_count
            FROM pyq_papers p LEFT JOIN questions q ON p.id=q.pyq_paper_id WHERE p.course_id=?
            GROUP BY p.id ORDER BY p.year DESC,p.created_at DESC,p.rowid DESC''', [cid])
    questions = db.records('''SELECT q.id,q.question_text,COALESCE(q.marks,0) AS marks,
            COALESCE(q.year_seen,0) AS year_seen,q.topic_id,q.out_of_syllabus
            FROM questions q JOIN pyq_papers p ON p.id=q.pyq_paper_id WHERE p.course_id=?
            ORDER BY q.year_seen DESC,q.created_at DESC,q.rowid''', [cid])
    names = {row['id']: row['name'] for row in _topics(cid)}
    groups = defaultdict(list)
    for q in questions:
        tid = q.pop('topic_id')
        q['out_of_syllabus'] = bool(q['out_of_syllabus'])
        if tid not in names or q['out_of_syllabus']:
            tid = None
        q['topic_name'] = names.get(tid, '')
        groups[tid].append(q)
    year = current_year()
    topics = [_cluster(tid, names.get(tid, 'Uncategorized'), rows, year) for tid, rows in groups.items()]
    topics.sort(key=lambda row: row['question_count'], reverse=True)
    topics.extend(_cluster(tid, name, [], year) for tid, name in names.items() if tid not in groups)
    return {'course': course, 'papers': papers, 'questions': questions, 'topics': topics}
