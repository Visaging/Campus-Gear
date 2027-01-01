import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.auth import create_access_token
from app.db import execute
from app.main import app


class ApiCase(unittest.TestCase):
    """An isolated file shared by all connections for a single test."""

    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory(dir='.'))
        self.db_path = Path(os.path.relpath(temp)) / 'app.db'
        self.enterContext(patch.dict(os.environ, {
            'DATABASE_URL': 'file:' + self.db_path.as_posix(),
            'JWT_SECRET': 'test-signing-key-not-for-production',
            'PORTAL_CRED_KEY': 'ab' * 32,
            'OPENROUTER_API_KEY': '', 'GEMINI_API_KEY': '',
            'TURSO_AUTH_TOKEN': '', 'LIBSQL_AUTH_TOKEN': '',
        }))
        self.client = self.enterContext(TestClient(app))
        self.uid = 'student-1'
        for uid in (self.uid, 'student-2'):
            execute('INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)',
                    [uid, uid + '@example.com', 'Student', 'unused'])
        self.headers = self.auth(self.uid)

    @staticmethod
    def auth(uid):
        return {'Authorization': 'Bearer ' + create_access_token(uid)}
