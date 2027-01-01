import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from libsql_client import LibsqlError

from app import config, db


class Migrations(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory(dir='.'))
        self.path = Path(os.path.relpath(folder)) / 'app.db'
        self.enterContext(patch.dict(os.environ, {
            'DATABASE_URL': 'file:' + self.path.as_posix(), 'TURSO_AUTH_TOKEN': '',
            'LIBSQL_AUTH_TOKEN': '', 'IDK_ENV': 'production',
        }))

    def test_repeatable_upgrade_from_worker_schema(self):
        with sqlite3.connect(self.path) as conn:
            for file in sorted((Path('../api/migrations')).glob('00[1-5]_*.sql')):
                conn.executescript(file.read_text(encoding='utf-8'))
            conn.execute("INSERT INTO users(id,email,password_hash) VALUES('s','existing@example.com','old')")
            conn.execute("INSERT INTO quests(id,user_id,title) VALUES('q','s','Keep this')")
        conn.close()
        db.migrate()
        db.migrate()
        self.assertEqual(db.fetch_one('SELECT title,source,level FROM quests'),
                         {'title': 'Keep this', 'source': 'legacy', 'level': 1})
        self.assertEqual(db.records('SELECT semester,password_hash FROM users'),
                         [{'semester': 0, 'password_hash': 'old'}])
        self.assertEqual(db.query('SELECT email FROM users')[0][0], 'existing@example.com')
        self.assertIsNone(db.fetch_one('SELECT id FROM questions'))
        indexes = {r[0] for r in db.query("SELECT name FROM sqlite_master WHERE type='index'")}
        self.assertTrue({'idx_questions_out_of_syllabus', 'idx_quests_user_track',
                         'idx_streak_checkins_user', 'idx_share_links_owner'} <= indexes)
        db.query('SELECT file_name,file_type FROM pyq_papers')
        db.query('SELECT topic_match_confidence,out_of_syllabus FROM questions')
        db.query('SELECT claimed_perks,freeze_tokens FROM streaks')

    def test_legacy_python_shares_are_preserved_without_granting_access(self):
        db.execute('''CREATE TABLE share_links(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,
                      user_id TEXT NOT NULL,share_type TEXT NOT NULL,payload TEXT,views INTEGER,
                      created_at TEXT NOT NULL,expires_at TEXT)''')
        db.execute("INSERT INTO share_links VALUES ('s','old','missing','resume','private',9,'2024-01-01',NULL)")
        db.migrate()
        db.migrate()
        self.assertEqual(db.fetch_one('SELECT slug,views,metadata FROM share_links'),
                         {'slug': 'old', 'views': 9, 'metadata': '{}'})
        self.assertEqual(db.query('SELECT payload FROM share_links_legacy_python')[0][0], 'private')
        db.execute("INSERT INTO share_links(id,slug,share_type,ref_id) VALUES ('n','new','campus_map','ref')")

    def test_fresh_database_and_atomic_rollback(self):
        db.migrate()
        write = ('INSERT INTO users(id,email,password_hash) VALUES(?,?,?)', ['s','s@example.com','hash'])
        with self.assertRaises((LibsqlError, sqlite3.IntegrityError)):
            db.batch([write, write])
        self.assertEqual(db.records('SELECT * FROM users'), [])

    def test_production_configuration_fails_closed_before_network_access(self):
        with patch.dict(os.environ, {'JWT_SECRET': '', 'PORTAL_CRED_KEY': '', 'DATABASE_URL': ''}):
            for fn in (config.jwt_secret, config.portal_cred_key, config.database_url):
                with self.assertRaises(RuntimeError):
                    fn()
        with patch.object(db, 'create_client_sync') as client:
            for scheme in ('libsql', 'https', 'wss'):
                url = scheme + '://test.invalid'
                with patch.dict(os.environ, {'DATABASE_URL': url, 'TURSO_AUTH_TOKEN': ' '}):
                    with self.assertRaises(RuntimeError):
                        db.create_client()
                    with patch.dict(os.environ, {'LIBSQL_AUTH_TOKEN': 'test-only'}):
                        db.create_client()
                    client.assert_called_once_with(url, auth_token='test-only')
                    client.reset_mock()

    def test_hosted_turso_uses_https_without_changing_database_or_token(self):
        host = 'example-org.aws-ap-south-1.turso.io'
        for address, key in ((host, 'TURSO_AUTH_TOKEN'), (host + ':443/?tls=1', 'LIBSQL_AUTH_TOKEN')):
            with self.subTest(address=address), patch.object(db, 'create_client_sync') as client:
                with patch.dict(os.environ, {'DATABASE_URL': 'libsql://' + address, key: 'test-only'}):
                    db.create_client()
                client.assert_called_once_with('https://' + address, auth_token='test-only')

    def test_key_bytes_match_existing_installations(self):
        for value, expected in [('ab' * 32, bytes.fromhex('ab' * 32)), ('a' * 32, b'a' * 32)]:
            with patch.dict(os.environ, {'PORTAL_CRED_KEY': value, 'JWT_SECRET': ' test value '}):
                self.assertEqual(config.portal_cred_key(), expected)
                self.assertEqual(config.jwt_secret(), b' test value ')
