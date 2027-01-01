const test = require('node:test');
const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const { client, root, source } = require('./offline.cjs');

const token = 'test-session';
const user = { id: 'owner', portal_user_id: 'Demo' };
const input = { portal_user_id: 'Demo', password: 'synthetic-only', stay_logged_in: false, consent: true };
const legacy = [401, { detail: 'Missing or invalid Authorization token.' }];
const session = { access_token: token, refresh_token: 'test-refresh' };
const link = { portal_account_id: 'account', synced: false };

test('share sends the session header and the exact owner and reference', async () => {
  const { api, calls } = client({ slug: 'public', url: '/s/public' });
  const body = { share_type: 'gap_report', ref_id: 'report', owner_id: user.id };
  assert.equal((await api.createShare(token, body)).slug, 'public');
  assert.equal(calls[0].route, '/share');
  assert.equal(calls[0].headers.Authorization, `Bearer ${token}`);
  assert.deepEqual(calls[0].body, body);
  await assert.rejects(async () => api.createShare('', body), { status: 401 });
  assert.equal(calls.length, 1);
});

test('all module share actions guard the session and preserve existing owner and target', () => {
  const expected = {
    sprint_card: 'sprintId', guessr_challenge: 'user.id', cal_card: 'user.id', campus_map: 'user.id',
    resume: 'resume.id', gap_report: 'report.report_id', gig_card: 'profileId', opp_list: 'user.id',
    mock_paper: 'paperId', quest_card: 'user.id', streak_card: 'user.id',
    pass_card: 'user.id', toast_card: 'result.session_id', viva_card: 'grade.session_id',
  };
  const seen = {};
  for (const file of readdirSync(path.join(root, 'app/modules')).filter(f => f.endsWith('.tsx'))) {
    const code = source(`app/modules/${file}`);
    for (const match of code.matchAll(/createShare\s*\(([^)]*)\)/g)) {
      const handler = code.slice(code.lastIndexOf('const share', match.index), match.index);
      assert.match(handler, /if \([^)]*!token[^)]*\) return;/, file);
      assert.match(match[1], /^token,\s*\{/, file);
      assert.match(match[1], /owner_id:\s*user\.id\b/, file);
      seen[/share_type:\s*"([^"]+)"/.exec(match[1])[1]] = /ref_id:\s*([^,]+)/.exec(match[1])[1];
    }
  }
  assert.deepEqual(seen, expected);
});

test('direct and authenticated links require consent before sending any credentials', async () => {
  const { api, calls } = client({ ...session, user });
  for (const consent of [false, undefined]) {
    await assert.rejects(async () => api.portalConnect({ ...input, consent }), { status: 403 });
    await assert.rejects(async () => api.portalConnectLegacy(token, { ...input, consent }), { status: 403 });
  }
  assert.equal(calls.length, 0);
});

test('direct sign-in preserves both retention values, trims ID, and requires an owner', async () => {
  for (const stay_logged_in of [true, false]) {
    const { api, calls } = client({ ...session, user });
    const result = await api.portalConnect({ ...input, portal_user_id: ' Demo ', stay_logged_in });
    assert.deepEqual(calls[0].body, { ...input, stay_logged_in });
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.deepEqual(result.user, user);
  }
  await assert.rejects(client(session).api.portalConnect(input), { status: 502 });
});

test('direct sign-in uses the server-normalized portal ID, not the entered alias', async () => {
  const { api } = client({ ...session, user });
  const result = await api.portalConnect({ ...input, portal_user_id: 'Demo@cuims.campusgear.local' });
  assert.deepEqual(result.user, user);
});

test('legacy login errors do not trigger registration', async () => {
  for (const status of [400, 401, 404]) {
    const { api, calls } = client(legacy, [status, { detail: 'Login unavailable' }]);
    await assert.rejects(api.portalConnect(input), { status, message: 'Login unavailable' });
    assert.deepEqual(calls.map(c => c.route), ['/portal/connect', '/auth/login']);
  }
});

test('refuse invalid tokens, synthetic owners and incomplete link acknowledgements', async () => {
  const { api, calls } = client(link);
  await assert.rejects(async () => api.portalConnectLegacy('', input), { status: 401 });
  assert.equal(calls.length, 0);
  await assert.rejects(client({ access_token: ' ', user }).api.portalConnect(input), { status: 502 });
  await assert.rejects(client({ ...session, user: { ...user, id: 'demo@cuims.campusgear.local' } }).api.portalConnect(input), { status: 502 });
  await assert.rejects(client(legacy, session, {}, user).api.portalConnect(input), { status: 502 });
});

test('validation, login, consent and server errors never start the legacy bridge', async () => {
  for (const status of [400, 401, 403, 500]) {
    const { api, calls } = client([status, { detail: 'Rejected' }]);
    await assert.rejects(api.portalConnect(input), { status, message: 'Rejected' });
    assert.equal(calls.length, 1);
  }
});

test('legacy login forwards the identical opted-out link and uses /auth/me for ownership', async () => {
  const { api, calls } = client(legacy, session, link, user);
  const result = await api.portalConnect(input);
  assert.deepEqual(result.user, user);
  assert.deepEqual(calls.map(c => c.route), ['/portal/connect', '/auth/login', '/portal/connect', '/auth/me']);
  assert.deepEqual(calls[0].body, input);
  assert.deepEqual(calls[2].body, input);
  assert.equal(calls[2].headers.Authorization, `Bearer ${token}`);
  assert.equal(calls[3].headers.Authorization, `Bearer ${token}`);
});

test('legacy login, link and profile failures are not reported as sessions', async () => {
  const denied = [403, { detail: 'Denied' }];
  for (const steps of [[denied], [session, denied], [session, link, denied]]) {
    await assert.rejects(client(legacy, ...steps).api.portalConnect(input), { status: 403, message: 'Denied' });
  }
  await assert.rejects(client(legacy, session, link, { email: 'not-an-id' }).api.portalConnect(input), { status: 502 });
});

test('CAPTCHA GET encodes only the optional portal name, never a request body', async () => {
  const image = { captcha_nonce: 'one', captcha_image: 'data:image/png;base64,AA==' };
  const { api, calls } = client(image, image);
  await api.portalCaptcha(token, { portal_name: 'A & B' });
  await api.portalCaptcha(token);
  assert.deepEqual(calls.map(c => c.route), ['/portal/captcha?portal_name=A%20%26%20B', '/portal/captcha']);
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.body, undefined);
    assert.equal(call.headers.Authorization, `Bearer ${token}`);
  }
});

test('CAPTCHA submit whitelists staged fields and never sends a password', async () => {
  const { api, calls } = client({ automated: false, sync_status: 'captcha_required' });
  const body = { portal_user_id: 'Demo', captcha_nonce: 'one', captcha_answer: 'manual', consent: true };
  await api.portalSyncCaptcha(token, { ...body, password: 'must-not-send' });
  assert.deepEqual(calls[0].body, body);
  await assert.rejects(async () => api.portalSyncCaptcha(token, { ...body, consent: false }), { status: 403 });
  assert.equal(calls.length, 1);
});

const course = { course_name: 'Testing', course_code: 'T' };
const file = { ...course, file_name: 'demo.txt', content_type: 'text/plain', data_base64: 'QQ==' };
const saved = { course_id: 'course', topics_created: 0 };
const paper = { ...saved, questions_added: 1, paper_id: 'paper' };
const syllabus = { ...saved, syllabus_id: 'unit' };

test('PYQ file calls allow extraction (52s) plus transfer and DB, then clear the timer', async () => {
  for (const [fn, route, body, reply] of [
    ['uploadPyqFile', '/pyq/upload-file', { ...file, title: 'Exam', year: 2024, exam_type: 'final' }, paper],
    ['uploadPyqSyllabusFile', '/pyq/syllabus-file', file, syllabus],
  ]) {
    const { api, calls, timers } = client(reply);
    const result = api[fn](token, body);
    assert.ok([...timers.values()][0] >= 75_000);
    assert.ok(calls[0].signal instanceof AbortSignal);
    assert.equal(calls[0].route, route);
    assert.deepEqual(calls[0].body, body);
    assert.equal(calls[0].headers.Authorization, `Bearer ${token}`);
    assert.deepEqual(await result, reply);
    assert.equal(timers.size, 0);
  }
});

test('PYQ timeout aborts an unfinished upload and reports a distinct error', async () => {
  const { api, timers } = client(({ signal }) => new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const request = api.uploadPyqFile(token, file);
  assert.equal(timers.size, 1);
  [...timers.keys()][0]();
  await assert.rejects(request, /timed out/i);
  assert.equal(timers.size, 0);
});

test('PYQ deadline covers response reading and clears on network and HTTP errors', async () => {
  for (const [response, status] of [[[400, { detail: 'Invalid paper' }], 400], [() => { throw new Error('offline'); }, 0]]) {
    const { api, timers } = client(response);
    const request = api.uploadPyqFile(token, file);
    const rejected = assert.rejects(request, { status });
    assert.deepEqual([...timers.values()], [120_000]);
    await rejected;
    assert.equal(timers.size, 0);
  }
  const { api, timers } = client(({ signal }) => ({ ok: true, text: () => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }) }));
  const pending = api.uploadPyqSyllabusFile(token, file);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.size, 1);
  [...timers.keys()][0]();
  await assert.rejects(pending, /timed out/i);
  assert.equal(timers.size, 0);
});

test('manual PYQ paper, syllabus, course and topic shapes remain unchanged', async () => {
  const questions = [{ question_text: 'Demo?', marks: 1, topic_name: 'Testing' }];
  const topics = [{ name: 'Testing', unit_order: 1 }];
  const insight = { topic_id: 't', topic_name: 'Testing', pyq_count: 1, year_weights: [[2024, 1]], likelihood: 0.75, syllabus_covered: true };
  const { api, calls, timers } = client(paper, syllabus, { courses: [{ id: 'course', papers: 1, questions: 1 }] },
    { papers: [{ id: 'paper' }], questions, topics: [{ question_count: 1 }] }, { topics: [insight] });
  assert.deepEqual(await api.uploadPyq(token, { ...course, year: 2024, questions }), paper);
  assert.deepEqual(await api.uploadSyllabus(token, { ...course, topics }), syllabus);
  assert.deepEqual(calls[0].body.questions, questions);
  assert.deepEqual(calls[1].body.topics, topics);
  assert.equal((await api.listPyqCourses(token)).courses[0].papers, 1);
  assert.equal((await api.getPyqCourse(token, 'course')).topics[0].question_count, 1);
  assert.deepEqual((await api.getPyqTopics(token, 'course')).topics[0], insight);
  assert.deepEqual(calls.map(c => c.route), ['/pyq/upload', '/pyq/syllabus', '/pyq', '/pyq/course', '/pyq/topics/course']);
  assert.ok(calls.every(c => !c.signal));
  assert.equal(timers.size, 0);
});
