// Run with Node 24. Compile the site's TS/TSX in memory, without starting Next or loading .env.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { fileURLToPath } = require('node:url');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.resolve(__dirname, '..');
registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@/')) name = path.join(root, name.slice(2));
    if (name.startsWith('.') || path.isAbsolute(name)) {
      const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), name);
      for (const ext of ['.ts', '.tsx']) {
        if (fs.existsSync(base + ext)) return next(base + ext, context);
      }
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (!/\.tsx?$/.test(url)) return next(url, context);
    const fileName = fileURLToPath(url);
    const { outputText } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
      fileName,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    });
    return { format: 'commonjs', source: outputText, shortCircuit: true };
  },
});

process.env.NODE_ENV = 'development';
delete process.env.NEXT_PUBLIC_API_BASE;
const offline = () => { throw new Error('Unexpected fetch'); };
global.fetch = offline;
const api = require('../lib/api');
const { fetchShare } = require('../lib/share');
const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
const user = { id: 'test', portal_user_id: 'ABC1' };
const input = { portal_user_id: 'abc1', password: 'synthetic only', consent: true, stay_logged_in: false };
const legacy = 'campusgear_portal_password';
const tokenKey = 'campusgear_token';

function storage() {
  const entries = new Map();
  return {
    entries,
    getItem(key) { assert.notEqual(key, legacy); return entries.get(key) ?? null; },
    setItem(key, value) { assert.notEqual(key, legacy); entries.set(key, value); },
    removeItem(key) { entries.delete(key); },
  };
}
beforeEach(() => {
  global.window = { localStorage: storage(), sessionStorage: storage() };
  global.fetch = offline;
});

// Responses are queued locally. Even a wrong URL can never reach the network.
function replies(...queue) {
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, path: new URL(url).pathname, auth: init.headers?.Authorization,
      body: init.body && JSON.parse(init.body), signal: init.signal });
    if (!queue.length) return offline();
    const [body, status = 200] = queue.shift();
    return Response.json(body, { status });
  };
  return calls;
}

test('both development defaults are local, including the public, anonymous share fetch', async () => {
  const calls = replies([{}], [{}]);
  await api.me('sample');
  await fetchShare('fixture');
  assert.deepEqual(calls.map(c => c.url), ['http://localhost:8080/auth/me', 'http://localhost:8080/share/fixture']);
  assert.equal(calls[1].auth, undefined);
});

test('shared mock papers show exam years once, never as appearance counts', () => {
  const { MockPaperRenderer } = require('../app/s/components/renderers/MockPaperRenderer');
  const payload = {
    year: 2026,
    questions: [
      { question_text: 'Explain BFS.', marks: 8, topic_name: 'Graphs', year_seen: 2026 },
      { question_text: 'Compare sorts.', year_seen: 2025 },
      { question_text: 'Define a tree.', year_seen: 0 },
    ],
  };
  const html = render(MockPaperRenderer, { share: { share_type: 'mock_paper', payload } });
  assert.doesNotMatch(html, /Appeared|\d{4}×/);
  assert.equal(html.match(/2026/g)?.length, 1);
  assert.match(html, /8 marks · Graphs/);
  assert.match(html, /Exam year: 2025/);
  assert.doesNotMatch(html, /Exam year: 0/);
});

test('fallback shares recover the application owner, retaining paper IDs and filling owner references', async () => {
  api.setToken('student', false);
  for (const [share_type, ref_id] of [['mock_paper', 'paper'], ['portal_card', ''], ['streak_card', '']]) {
    const calls = replies([{ id: user.id }], [{ slug: 'shared' }]);
    const result = await api.createShare({ share_type, ref_id, owner_id: '' });
    assert.equal(result.slug, 'shared');
    assert.deepEqual(calls.map(c => c.path), ['/auth/me', '/share']);
    assert.ok(calls.every(c => c.auth === 'Bearer student'));
    assert.deepEqual(calls[1].body, { share_type, ref_id: ref_id || user.id, owner_id: user.id });
  }
});

test('an unresolved owner or missing artifact never reaches /share', async () => {
  const body = { share_type: 'mock_paper', ref_id: 'paper', owner_id: ' ' };
  const anonymous = replies();
  await assert.rejects(api.createShare(body));
  assert.equal(anonymous.length, 0);
  api.setToken('student', true);
  for (const reply of [[{ id: ' ' }], [{ id: {} }], [{ id: 'abc1@cuims.campusgear.local' }], [{ detail: 'Offline' }, 503]]) {
    const calls = replies(reply);
    await assert.rejects(api.createShare(body));
    assert.deepEqual(calls.map(c => c.path), ['/auth/me']);
  }
  const calls = replies([user]);
  await assert.rejects(api.createShare({ ...body, ref_id: '' }));
  assert.ok(!calls.some(c => c.path === '/share'));
});

test('known owners need no profile lookup, including anonymous public shares', async () => {
  const calls = replies([{ slug: 'public' }], [{ slug: 'private' }]);
  const map = { share_type: 'campus_map', owner_id: user.id, ref_id: user.id };
  const report = { share_type: 'gap_report', owner_id: user.id, ref_id: 'report' };
  await api.createShare(map);
  api.setToken('student', true);
  await api.createShare(report);
  assert.deepEqual(calls.map(c => [c.path, c.auth, c.body]), [
    ['/share', undefined, map], ['/share', 'Bearer student', report],
  ]);
});

test('legacy browser password is erased on initial page load without reading it or disturbing preferences', () => {
  const localStorage = window.localStorage;
  localStorage.entries.set(legacy, 'obsolete');
  localStorage.entries.set('campusgear_theme', 'light');
  const layout = fs.readFileSync(path.join(root, 'app/layout.tsx'), 'utf8');
  const bootstrap = layout.match(/const \w+Bootstrap = `([^`]+)`/)[1];
  runInNewContext(bootstrap, { localStorage, document: { documentElement: { classList: { add() {} } } } });
  assert.deepEqual([...localStorage.entries], [['campusgear_theme', 'light']]);
  assert.equal(api.getPortalPassword, undefined);
  assert.equal(api.setPortalPassword, undefined);
});

test('a tab-only session replaces a persistent session and vice versa; logout clears both', () => {
  api.setToken('old', true);
  api.setToken('tab', false);
  assert.equal(window.localStorage.getItem(tokenKey), null);
  assert.equal(window.sessionStorage.getItem(tokenKey), 'tab');
  assert.equal(api.getToken(), 'tab');
  api.setToken('persistent', true);
  assert.equal(window.sessionStorage.getItem(tokenKey), null);
  assert.equal(window.localStorage.getItem(tokenKey), 'persistent');
  api.logout();
  assert.equal(api.getToken(), null);
});

test('consent must be explicitly granted before sending credentials or signing in', async () => {
  const calls = replies([{ access_token: 'unexpected' }]);
  for (const consent of [false, undefined]) {
    await assert.rejects(api.portalConnect({ ...input, consent }), /consent/i);
  }
  assert.equal(calls.length, 0);
});

const bridgeRequired = [{ detail: 'Missing or invalid Authorization token.' }, 401];
for (const remember of [false, true]) {
  const body = { ...input, stay_logged_in: remember };
  test(`direct sign-in forwards consent and retention=${remember} without another student's token`, async () => {
    api.setToken('other', false);
    const calls = replies([{ ...user, portal_user_id: 'OTHER' }], [{ access_token: 'new' }]);
    const result = await api.portalConnect({ ...body, portal_user_id: ' abc1 ' });
    assert.equal(result.access_token, 'new');
    assert.equal(calls[1].auth, undefined);
    assert.deepEqual(calls[1].body, body);
  });
  test(`existing session link forwards consent and retention=${remember}`, async () => {
    api.setToken('existing', true);
    const calls = replies([user], [{ portal_account_id: 'item', synced: remember }]);
    assert.equal((await api.portalConnect(body)).access_token, 'existing');
    assert.equal(calls[1].auth, 'Bearer existing');
    assert.deepEqual(calls[1].body, body);
  });
  test(`legacy login link forwards consent and retention=${remember}`, async () => {
    const calls = replies(bridgeRequired, [{ access_token: 'bridge' }], [{ portal_account_id: 'item', synced: remember }]);
    assert.equal((await api.portalConnect(body)).access_token, 'bridge');
    assert.deepEqual(calls.map(c => c.path), ['/portal/connect', '/auth/login', '/portal/connect']);
    assert.equal(calls.at(-1).auth, 'Bearer bridge');
    assert.deepEqual(calls.at(-1).body, body);
    assert.deepEqual(calls[0].body, body);
  });
}

test('failed legacy login never registers a bridge email or retries credentials', async () => {
  for (const status of [400, 401, 404]) {
    const calls = replies(bridgeRequired, [{ detail: 'Login unavailable' }, status]);
    await assert.rejects(api.portalConnect(input), { status, message: 'Login unavailable' });
    assert.deepEqual(calls.map(c => c.path), ['/portal/connect', '/auth/login']);
  }
});

test('authenticated CUIMS linking and removal require server confirmation', async () => {
  api.setToken('student', true);
  for (const link of [{}, { portal_account_id: ' ', synced: false }, { portal_account_id: 'account' }]) {
    replies([user], [link]);
    await assert.rejects(api.portalConnect(input), { status: 502 });
  }
  for (const result of [{ ok: true }, { cleared: false }]) {
    replies([result]);
    await assert.rejects(api.portalDisconnect('student'), { status: 502 });
  }
  assert.equal(api.getToken(), 'student');
});

for (const mode of ['direct', 'existing', 'bridge']) {
  test(`${mode} link rejection is surfaced without another sign-in attempt`, async () => {
    if (mode === 'existing') api.setToken('existing', true);
    const setup = mode === 'existing' ? [[user]] : mode === 'bridge' ? [bridgeRequired, [{ access_token: 'bridge' }]] : [];
    const calls = replies(...setup, [{ detail: 'Portal link declined.' }, 403]);
    await assert.rejects(api.portalConnect(input), { status: 403, message: 'Portal link declined.' });
    assert.equal(calls.length, setup.length + 1);
  });
}

test('a Python invalid-password response does not try legacy registration', async () => {
  const calls = replies([{ detail: 'Invalid user ID or password.' }, 401]);
  await assert.rejects(api.portalConnect(input), { status: 401 });
  assert.equal(calls.length, 1);
});

test('CAPTCHA-required beats generic success; only the staged nonce and user answer are submitted with consent', async () => {
  const calls = replies([{ sync_status: 'captcha_required', automated: true }], [{ sync_status: 'captcha_required', automated: false }]);
  const answer = { captcha_nonce: 'fixture', captcha_answer: 'manual', consent: true };
  const result = await api.portalSyncCaptcha({ ...answer, password: 'must not be forwarded' }, 'current');
  assert.deepEqual(calls[0].body, answer);
  assert.equal(calls[0].auth, 'Bearer current');
  assert.equal(api.portalSyncSucceeded(result), false);
  assert.equal(api.portalSyncSucceeded(await api.portalAttemptSync('current')), false);
  assert.equal(api.portalSyncSucceeded({ sync_status: 'synced', scraped_count: 0 }), true);
  assert.equal(api.portalSyncSucceeded({}), false);
});

test('denied CAPTCHA consent never sends an answer; legacy success cannot override a failure', async () => {
  const calls = replies([{}]);
  await assert.rejects(api.portalSyncCaptcha({ consent: false, captcha_nonce: 'fixture', captcha_answer: 'manual' }, 'sample'), /consent/i);
  assert.equal(calls.length, 0);
  assert.equal(api.portalSyncSucceeded({ automated: true, sync_status: 'failed' }), false);
  assert.equal(api.portalSyncSucceeded({ sync_status: 'success' }), true);
  assert.equal(api.portalSyncSucceeded({ sync_status: 'ok' }), true);
});

test('connect and reconnect require consent and offer only optional credential saving', () => {
  const Form = require('../app/components/PortalConnectForm').default;
  for (const persistent of [false, true]) {
    const html = render(Form, { onConnected() {}, persistent });
    const boxes = html.match(/<input type="checkbox"[^>]*>/g);
    assert.equal(boxes.length, 2);
    assert.match(boxes[0], /required/);
    assert.doesNotMatch(boxes[1], /required/);
    assert.doesNotMatch(html, /\schecked=|stay signed in/i);
    assert.match(html, /I agree.*CUIMS.*store/i);
    assert.match(html, /encrypted.*server/i);
    assert.match(html, /<button type="submit"[^>]*disabled/);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'app/portal-connect/page.tsx'), 'utf8'), /forgot/i);
});

// Run the component's own effects and button handlers without mounting Next or its children.
function portalView(t, Component, props = {}) {
  const slots = [];
  let cursor;
  t.mock.method(React, 'useState', initial => {
    const i = cursor++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
  });
  t.mock.method(React, 'useRef', value => slots[cursor++] ??= { current: value });
  t.mock.method(React, 'useEffect', (fn, deps) => {
    const i = cursor++;
    if (slots[i] && deps.every((d, j) => d === slots[i].deps[j])) return;
    slots[i]?.cleanup?.();
    slots[i] = { deps, cleanup: fn() };
  });
  return () => {
    cursor = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      nodes.push(node);
      visit(node.props.children);
    }
    visit(Component(props));
    return (type, label) => nodes.find(n => n.type === type && (!label ||
      (type === 'input' ? n.props.type : n.props.children) === label))?.props;
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const Verification = require('../app/components/PortalVerification').default;
const image = { captcha_image: 'data:image/png;base64,QUJD', captcha_nonce: 'first' };

test('one automatic image, explicit refresh and manual submission without another checkbox', async t => {
  const calls = replies([image], [{ ...image, captcha_nonce: 'fresh' }], [{ sync_status: 'synced' }]);
  const onSynced = t.mock.fn();
  const view = portalView(t, Verification, { token: 'sample', onReconnect() {}, onSynced, saved: true });
  assert.equal(view()('button', 'Load CAPTCHA'), undefined);
  await tick();
  assert.equal(view()('img').src, image.captcha_image);
  assert.ok(view()('button', 'Reconnect CUIMS'));
  assert.equal(view()('input', 'checkbox'), undefined);
  assert.equal(view()('button', 'Sync records').disabled, true);
  await view()('button', 'Refresh image').onClick();
  assert.equal(view()('input').id, 'captcha-answer');
  view()('input').onChange({ target: { value: ' abc ' } });
  assert.equal(view()('button', 'Sync records').disabled, false);
  assert.deepEqual(calls.map(c => c.path), ['/portal/captcha', '/portal/captcha']);
  await view()('form').onSubmit({ preventDefault() {} });
  assert.deepEqual(calls[2].body, { captcha_nonce: 'fresh', captcha_answer: 'abc', consent: true });
  assert.equal(onSynced.mock.callCount(), 1);
  assert.equal(view()('form'), undefined);
  await tick();
  assert.equal(calls.length, 3);
});

test('failed automatic image does not loop and reconnect remains available', async t => {
  const calls = replies([{ error: 'Connect your CUIMS credentials first.' }, 400]);
  const view = portalView(t, Verification, { token: 'sample', onReconnect() {}, onSynced() {} });
  view();
  await tick();
  assert.ok(view()('button', 'Reconnect CUIMS'));
  assert.equal(view()('form'), undefined);
  await tick();
  assert.equal(calls.length, 1);
});

test('a rejected one-use attempt offers reconnect without requesting another image', async t => {
  const calls = replies([image], [{ sync_status: 'captcha_required' }]);
  const onSynced = t.mock.fn();
  const view = portalView(t, Verification, { token: 'sample', saved: false, onReconnect() {}, onSynced });
  view();
  await tick();
  view()('input').onChange({ target: { value: 'test' } });
  await view()('form').onSubmit({ preventDefault() {} });
  assert.equal(view()('button', 'Refresh image'), undefined);
  assert.equal(view()('button', 'Retry image'), undefined);
  assert.ok(view()('button', 'Reconnect CUIMS'));
  assert.equal(view()('form'), undefined);
  assert.equal(onSynced.mock.callCount(), 0);
  await tick();
  assert.equal(calls.length, 2);
});

test('saved credentials allow explicit image recovery, without retries on re-enable', async t => {
  const calls = replies([{ error: 'Unavailable' }, 502], [image]);
  const props = { token: 'sample', saved: true, disabled: true, onReconnect() {}, onSynced() {} };
  const view = portalView(t, Verification, props);
  view();
  await tick();
  assert.equal(calls.length, 0);
  props.disabled = false;
  view();
  await tick();
  props.disabled = true;
  view();
  props.disabled = false;
  view();
  await tick();
  assert.equal(calls.length, 1);
  await view()('button', 'Retry image').onClick();
  assert.equal(view()('img').src, image.captcha_image);
  assert.equal(calls.length, 2);
});

test('an old image cannot replace the challenge of a new account', async t => {
  const old = Promise.withResolvers();
  global.fetch = () => old.promise;
  const props = { token: 'old', saved: true, onReconnect() {}, onSynced() {} };
  const view = portalView(t, Verification, props);
  view();
  await tick();
  const calls = replies([image]);
  props.token = 'current';
  view();
  await tick();
  old.resolve(Response.json({ ...image, captcha_image: 'old-image' }));
  await tick();
  assert.equal(view()('img').src, image.captcha_image);
  assert.deepEqual(calls.map(c => c.auth), ['Bearer current']);
});

for (const persistent of [false, true]) {
  test(`portal shows account only and disconnect stops verification (persistent=${persistent})`, async t => {
    api.setToken('student', persistent);
    const account = { portal_user_id: 'ABC1', sync_status: 'manual' };
    const calls = replies([{ account, verification: 'saved' }], [{ cleared: true }],
      [{ account: { ...account, sync_status: 'idle' }, verification: 'reconnect' }]);
    const page = portalView(t, require('../app/portal/page').default);
    page();
    assert.equal(page()(Verification), undefined);
    await tick();
    assert.ok(page()(Verification));
    assert.equal(page()('h2', 'Academic records'), undefined);
    await page()('button', 'Disconnect').onClick();
    assert.equal(page()(Verification), undefined);
    await tick();
    assert.equal(page()(Verification), undefined);
    assert.ok(page()('button', 'Reconnect CUIMS'));
    assert.equal(api.getToken(), 'student');
    assert.equal(api.isPersistentSession(), persistent);
    assert.deepEqual(calls.map(c => c.path), ['/portal/status', '/portal/disconnect', '/portal/status']);
    assert.ok(calls.every(c => c.auth === 'Bearer student'));
  });
}

const marks = { subject: 'Algebra', marks: 0, max_marks: 50, grade: 'D' };
const dashboard = {
  source: 'captcha_sync', automated: true,
  profile: { full_name: 'Fixture', sgpa: [{ semester: 1, sgpa: 8 }], qualifications: [{ exam: 'Example' }] },
  records: [{ subject: 'Robotics', attendance_pct: 0, attended: 0, delivered: 12, marks: 8, max_marks: 10 }],
  marks: [marks],
};
async function snapshot(payload) {
  replies([{ snapshots: [{ id: 'd', snapshot_type: 'attendance', captured_at: '2026-01-01', payload }] }]);
  return (await api.getPortalSnapshot('sample')).snapshots[0];
}

test('Python snapshots preserve profile, nested rows, zeroes, and legacy aliases', async () => {
  const item = await snapshot(dashboard);
  assert.equal(item.created_at, '2026-01-01');
  assert.equal(item.type, 'attendance');
  assert.deepEqual(item.payload, dashboard);
  assert.equal((await snapshot(null)).payload, null);
  assert.equal((await snapshot([])).payload, null);
});

test('authenticated records display both sources of marks, counts and percentages; skip malformed or duplicate rows', async () => {
  const PortalRecords = require('../app/components/PortalRecords').default;
  const display = async payload => render(PortalRecords, { snapshot: await snapshot(payload) });
  const html = await display(dashboard);
  for (const label of [/Robotics/, /0%/, /0\s*\/\s*12/, /8\s*\/\s*10/, /Algebra/, /0\s*\/\s*50/, /\bD\b/]) assert.match(html, label);
  const pasted = await display({ records: [marks, { subject: 'Music', attendance_pct: 91.5 }], marks: [marks] });
  assert.equal(pasted.match(/Algebra/g)?.length, 1);
  assert.match(pasted, /91.5%/);
  const broken = await display({ records: [null, 1, { subject: {}, marks: {}, grade: [] }], marks: 'bad' });
  assert.doesNotMatch(broken, /NaN|undefined|\[object Object\]/);
});

test('authenticated snapshot lists show nested rows alongside legacy notes and dates', async () => {
  const { PortalSnapshotList } = require('../app/components/PortalRecords');
  const current = await snapshot(dashboard);
  const legacy = { id: 'old', type: 'marks', field_a: 'Course', field_b: 'Result', note: 'Archive', created_at: '2025-03-05' };
  const html = render(PortalSnapshotList, { snapshots: [current, legacy] });
  for (const label of [/attendance/, /Robotics/, /Algebra/, /2026/, /Course → Result/, /Archive/, /2025/]) assert.match(html, label);
});

test('Portal Feeder offers manual verification instead of a success notice on CAPTCHA-required responses', () => {
  const { SyncFeedback } = require('../app/components/modules/PortalFeeder');
  const feedback = result => render(SyncFeedback, { result });
  const prompt = feedback({ sync_status: 'captcha_required', automated: true, message: 'Sync complete.' });
  assert.match(prompt, /CAPTCHA/i);
  assert.match(prompt, /href="\/portal\/?"/);
  assert.doesNotMatch(prompt, /success-text|Sync complete|✓/);
  assert.doesNotMatch(feedback({ sync_status: 'failed' }), /success-text|✓/);
  assert.match(feedback({ sync_status: 'synced', scraped_count: 0 }), /success-text/);
});

test('public portal cards remain aggregate-only even if nested private rows are present', () => {
  const { PortalCardRenderer } = require('../app/s/components/renderers/PortalCardRenderer');
  const share = { share_type: 'portal_card', payload: { ...dashboard, snapshots: 2, portal_name: 'CUIMS' } };
  const html = render(PortalCardRenderer, { share });
  assert.match(html, /Snapshots/);
  assert.doesNotMatch(html, /Robotics|Algebra|Fixture|Example/);
});

test('unavailable private shares reveal no metadata or children, but valid and public shares still render', () => {
  const { ShareLayout } = require('../app/s/components/ShareLayout');
  const share = { share_type: 'resume', title: 'hidden-title', owner_name: 'hidden-owner', slug: 'hidden-slug',
    owner_id: 'hidden-id', ref_id: 'hidden-ref', views: 839 };
  const show = props => render(ShareLayout, { share: { ...share, ...props }, children: 'hidden-body' });
  for (const payload of [undefined, null, [], {}, 'bad']) {
    const html = show({ payload });
    assert.doesNotMatch(html, /hidden-|839|resume/i);
    assert.match(html, /older private links.*(?:shared again|re-shar)/i);
  }
  assert.match(show({ payload: { name: 'sample' } }), /hidden-body/);
  for (const share_type of ['cal_card', 'campus_map']) assert.doesNotMatch(show({ share_type }), /private links/i);
});

test('file uploads allow the 52s worker deadline plus database time, then abort; normal reads have no upload timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = [];
  global.fetch = (_, { signal }) => new Promise((resolve, reject) => {
    pending.push(signal);
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
  const uploads = [api.uploadPyqBatch, api.uploadPyqFile, api.uploadPyqSyllabusFile].map(fn => fn('sample', {}));
  const results = Promise.allSettled(uploads);
  t.mock.timers.tick(60_000);
  assert.ok(pending.every(signal => signal && !signal.aborted));
  t.mock.timers.tick(120_000);
  assert.ok(pending.every(signal => signal.aborted));
  for (const result of await results) assert.match(result.reason.message, /timed out/i);
  const calls = replies([user]);
  await api.me('sample');
  assert.equal(calls[0].signal, undefined);
});
