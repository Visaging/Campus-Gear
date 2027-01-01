// Node 24, offline: exercise the real form handlers and API client without Next or a DOM.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { setImmediate: flush } = require('node:timers/promises');
const ts = require('typescript');
const { renderToStaticMarkup } = require('react-dom/server');

process.env.NODE_ENV = 'development';
delete process.env.NEXT_PUBLIC_API_BASE;
global.fetch = () => { throw new Error('Unexpected fetch'); };

function compile(file) {
  const fileName = path.resolve(__dirname, '..', file);
  const { outputText } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const run = compileFunction(outputText, ['require', 'exports'], { filename: fileName });
  return (imports = {}) => {
    const exports = {};
    run(name => imports[name] ?? require(name), exports);
    return exports;
  };
}
const api = compile('lib/api.ts')();
const ui = compile('app/components/modules/_ui.tsx')({ '@/lib/api': api });
const loadOracle = compile('app/components/modules/PyqOracle.tsx');

// The site has no DOM test renderer. Keep hook state across explicit renders; only
// the initial course-list effect runs (the token never changes in these tests).
function formRenderer() {
  const slots = [], effects = [];
  let cursor;
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (i === slots.length) slots.push(typeof initial === 'function' ? initial() : initial);
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef: value => hooks.useState({ current: value })[0],
    useCallback: fn => fn,
    useEffect(fn) { if (!slots[cursor++]) { slots.push(true); effects.push(fn); } },
  };
  const Oracle = loadOracle({ react: hooks, '@/lib/api': api, './_ui': ui }).default;
  const render = () => {
    cursor = 0;
    const tree = Oracle({ token: 'fixture', user: { id: 'student' } });
    for (const effect of effects.splice(0)) effect();
    return tree;
  };
  function* nodes(node) {
    if (Array.isArray(node)) { for (const child of node) yield* nodes(child); }
    else if (node?.props) { yield node; yield* nodes(node.props.children); }
  }
  const all = type => [...nodes(render())].filter(n => n.type === type).map(n => n.props);
  const field = id => all('input').find(p => p.id === id);
  const button = (label, i = 0) => all('button').filter(p => label.test(p.children))[i];
  return {
    render, field, button,
    shares: () => all(ui.ShareBlock),
    html: () => renderToStaticMarkup(render()),
    click: (label, i) => button(label, i).onClick(),
    set: (id, value) => field(id).onChange({ target: { value } }),
    select: async (id, file) => {
      field(id).onChange({ target: { files: [file], value: file.name } });
      await flush();
    },
    submitButton: () => all('button').find(p => p.type === 'submit'),
    submit: () => all('form')[0].onSubmit({ preventDefault() {} }),
    titles: () => all('input').filter(p => p.id?.startsWith('batch-paper-title-')).map(p => p.value),
  };
}

const syllabus = 'batch-syllabus-file';
const first = 'batch-paper-0';
const file = (name, data = name) => ({ name, type: 'text/plain', size: data.length, data });
const course = { id: 'course-7', name: 'Systems', code: 'OS' };
const batch = { course_id: course.id, syllabus_id: 's', papers_created: 1, questions_added: 7, topics_created: 2 };
const saved = { course_id: course.id, paper_id: 'p', questions_added: 3, topics_created: 0 };

async function setup(count = 1, papers = [], questions = []) {
  const posts = [], reads = [], replies = [];
  global.fetch = async (url, init) => {
    const route = new URL(url).pathname;
    if (init.method === 'POST') {
      posts.push({ route, body: JSON.parse(init.body) });
      const [body, status = 200] = replies.shift() ?? [{ error: 'Unexpected upload' }, 500];
      return Response.json(body, { status });
    }
    reads.push(route);
    if (route === '/pyq') return Response.json({ courses: [] });
    if (route === `/pyq/${course.id}`) return Response.json({ course, questions, topics: [], papers });
    throw new Error(`Unexpected GET ${route}`);
  };
  global.FileReader = class {
    readAsDataURL(f) {
      const finish = () => {
        if (f.fail) return this.onerror();
        this.result = `data:${f.type};base64,${Buffer.from(f.data).toString('base64')}`;
        this.onload();
      };
      if (f.delay) f.finish = finish;
      else finish();
    }
  };
  const form = formRenderer();
  form.render();
  await flush();
  form.click(/Upload syllabus/);
  form.set('batch-course-name', ' Systems ');
  form.set('batch-course-code', ' OS ');
  await form.select(syllabus, file('syllabus.txt'));
  for (let i = 0; i < count; i++) {
    if (i) form.click(/Add another paper/);
    await form.select(`batch-paper-${i}`, file('same.txt', `paper ${i}`));
    form.set(`batch-paper-title-${i}`, `Title ${i}`);
    form.set(`batch-paper-year-${i}`, String(2020 + i));
    form.set(`batch-paper-exam-${i}`, `Exam ${i}`);
  }
  return { ...form, reads, posts, replies };
}

const question = (id, outside = false) => ({ id, question_text: id, out_of_syllabus: outside });

async function courseDetail(questions) {
  const form = await setup(1, [], questions);
  form.replies.push([batch]);
  await form.submit();
  return form.html().split('<details');
}

test('course detail shows syllabus questions after 21 outside questions and keeps all outside questions accessible', async () => {
  const outside = Array.from({ length: 21 }, (_, i) => question(`Outside ${i + 1}`, true));
  const [main, extra] = await courseDetail([...outside, question('Inside 1')]);
  assert.deepEqual(main.match(/(?:Inside|Outside) \d+/g), ['Inside 1']);
  assert.doesNotMatch(main, /more syllabus-tagged/);
  assert.match(extra, /<summary[^>]*>.*Out of syllabus.*>21<.*<\/summary>/);
  assert.deepEqual(extra.match(/(?:Inside|Outside) \d+/g), outside.map(q => q.question_text));
});

test('course detail shows the first 20 syllabus questions and counts only omitted syllabus questions', async () => {
  const inside = Array.from({ length: 23 }, (_, i) => question(`Inside ${i + 1}`));
  const [main] = await courseDetail([inside[0], question('Outside 1', true), ...inside.slice(1)]);
  assert.match(main, /24 questions/);
  assert.match(main, /3 more syllabus-tagged questions/);
  assert.deepEqual(main.match(/(?:Inside|Outside) \d+/g), inside.slice(0, 20).map(q => q.question_text));
});

test('mock paper sharing requires a paper and never targets the course', async () => {
  for (const papers of [[], [{ id: 'paper' }]]) {
    const form = await setup(1, papers);
    form.replies.push([batch]);
    await form.submit();
    assert.ok(form.button(/Back to courses/));
    assert.deepEqual(form.shares().map(({ shareType, refId, ownerId }) => [shareType, refId, ownerId]),
      papers.length ? [['mock_paper', 'paper', 'student']] : []);
  }
});

test('partial batch: show saved counts and reasons, retry only failed indices on the saved course', async () => {
  const form = await setup(4);
  form.replies.push([{ ...batch, failures: [
    { index: 0, file_name: 'same.txt', reason: 'no_content' },
    { index: 2, file_name: 'same.txt', reason: 'timeout' },
    { index: 3, file_name: 'same.txt', reason: 'provider_unavailable' },
  ] }]);
  await form.submit();
  assert.equal(form.posts[0].route, '/pyq/batch-upload');
  assert.deepEqual(form.titles(), ['Title 0', 'Title 2', 'Title 3']);
  assert.ok(!form.reads.includes('/pyq/course-7'));
  const html = form.html();
  assert.match(html, /1 paper/);
  assert.match(html, /7 questions/);
  assert.match(html, /3 (?:papers? )?failed/i);
  assert.match(html, /no readable questions/i);
  assert.match(html, /timed out/i);
  assert.match(html, /unavailable/i);
  assert.doesNotMatch(html, /batch upload complete/i);
  assert.match(form.submitButton().children, /retry/i);
  assert.equal(form.field(syllabus), undefined);
  for (const id of ['batch-course-name', 'batch-course-code']) {
    assert.ok(form.field(id).disabled || form.field(id).readOnly);
  }

  form.replies.push([saved], [{ error: 'Reader still busy' }, 503], [saved]);
  await form.submit();
  const expected = i => ({ route: '/pyq/upload-file', body: {
    course_name: 'Systems', course_code: 'OS', ...form.posts[0].body.papers[i],
  } });
  assert.deepEqual(form.posts.slice(1), [expected(0), expected(2), expected(3)]);
  assert.deepEqual(form.titles(), ['Title 2']);
  assert.match(form.html(), /Reader still busy/);
  form.replies.push([saved]);
  await form.submit();
  assert.deepEqual(form.posts.slice(4), [expected(2)]);
  assert.equal(form.reads.at(-1), '/pyq/course-7');
  assert.equal(form.submitButton(), undefined);
});

test('all retries rejected: no empty library or false success, and failed files remain retryable', async () => {
  const form = await setup(3);
  form.replies.push([{ ...batch, failures: [
    { index: 0, file_name: 'same.txt', reason: 'timeout' },
    { index: 2, file_name: 'same.txt', reason: 'no_content' },
  ] }], [{ detail: 'Reader busy' }, 503], [{ error: 'Unreadable scan' }, 422]);
  await form.submit();
  assert.ok(!form.html().includes('No PYQ papers yet'));
  await form.submit();
  assert.deepEqual(form.titles(), ['Title 0', 'Title 2']);
  const html = form.html();
  assert.match(html, /Reader busy/);
  assert.match(html, /Unreadable scan/);
  assert.match(html, /2 papers failed/i);
  assert.doesNotMatch(html, /success-text|saved 0 papers/i);
  form.replies.push([saved], [saved]);
  await form.submit();
  assert.deepEqual(form.posts.slice(3), form.posts.slice(1, 3));
  assert.equal(form.reads.at(-1), '/pyq/course-7');
});

test('retry validates all retained papers before sending any and accepts a corrected file', async () => {
  const form = await setup(3);
  form.replies.push([{ ...batch, failures: [
    { index: 1, file_name: 'same.txt', reason: 'timeout' },
    { index: 2, file_name: 'same.txt', reason: 'no_content' },
  ] }]);
  await form.submit();
  assert.deepEqual(form.titles(), ['Title 1', 'Title 2']);
  assert.ok(!form.button(/Add another paper/) || form.button(/Add another paper/).disabled);
  const replacement = { ...file('fixed.txt', 'corrected'), delay: true };
  await form.select('batch-paper-1', replacement);
  await form.submit();
  assert.equal(form.posts.length, 1);
  replacement.finish();
  await flush();
  assert.doesNotMatch(form.html(), /no readable questions/i);
  form.set('batch-paper-year-1', '2101');
  await form.submit();
  assert.equal(form.posts.length, 1);
  form.set('batch-paper-year-1', '2025');
  form.replies.push([saved], [saved]);
  await form.submit();
  assert.equal(form.posts.length, 3);
  assert.deepEqual(form.posts[2], { route: '/pyq/upload-file', body: {
    course_name: 'Systems', course_code: 'OS', title: 'Title 2', year: 2025, exam_type: 'Exam 2',
    file_name: 'fixed.txt', content_type: 'text/plain', data_base64: Buffer.from('corrected').toString('base64'),
  } });
});

test('canceling a partial upload clears retry mode and detaches pending reads', async () => {
  const form = await setup(2);
  form.replies.push([{ ...batch, failures: [{ index: 0, file_name: 'same.txt', reason: 'timeout' }] }]);
  await form.submit();
  assert.deepEqual(form.titles(), ['Title 0']);
  const old = { ...file('late.txt'), delay: true };
  await form.select(first, old);
  form.click(/Cancel/);
  await flush();
  form.click(/Upload syllabus/);
  old.finish();
  await flush();
  assert.deepEqual(form.titles(), ['']);
  assert.equal(form.field('batch-course-name').value, '');
  assert.ok(!form.field('batch-course-name').disabled);
  assert.ok(form.field(syllabus));
  assert.doesNotMatch(form.html(), /late\.txt|timed out|paper failed/i);
  assert.ok(form.reads.filter(route => route === '/pyq').length >= 2);
});

test('rejected batch keeps all inputs; full success without failures opens the course', async () => {
  const form = await setup(2);
  form.replies.push([{ error: 'No readable questions' }, 422], [{ ...batch, papers_created: 2 }]);
  await form.submit();
  assert.match(form.html(), /No readable questions/);
  assert.deepEqual(form.titles(), ['Title 0', 'Title 1']);
  await form.submit();
  assert.deepEqual(form.posts[1], form.posts[0]);
  assert.equal(form.reads.at(-1), '/pyq/course-7');
  assert.equal(form.submitButton(), undefined);
});

for (const id of [syllabus, first]) {
  test(`${id}: pending or failed replacement cannot submit old bytes`, async () => {
    const form = await setup();
    const replacement = { ...file('bad.txt'), delay: true, fail: true };
    await form.select(id, replacement);
    assert.equal(form.submitButton().disabled, true);
    await form.submit(); // exercise the handler even when the button is disabled
    assert.equal(form.posts.length, 0);
    replacement.finish();
    await flush();
    assert.match(form.html(), /couldn(?:'|&#x27;)t read that file/i);
    await form.submit();
    assert.equal(form.posts.length, 0);
  });

  test(`${id}: late reads cannot replace a newer selection`, async () => {
    const form = await setup();
    const old = { ...file('old.txt'), delay: true };
    await form.select(id, old);
    await form.select(id, file('new.txt'));
    old.finish();
    await flush();
    form.replies.push([batch]);
    await form.submit();
    const body = form.posts[0].body;
    assert.equal(id === syllabus ? body.syllabus_file_name : body.papers[0].file_name, 'new.txt');
  });
}

test('removing a preparing draft cannot change its neighbour', async () => {
  const form = await setup(2);
  const removed = { ...file('removed.txt'), delay: true };
  await form.select(first, removed);
  form.click(/Remove paper/, 0);
  removed.finish();
  await flush();
  form.replies.push([batch]);
  await form.submit();
  assert.equal(form.posts[0].body.papers[0].title, 'Title 1');
  assert.equal(form.posts[0].body.papers[0].file_name, 'same.txt');
});

test('a blank or unreadable extra paper blocks the whole batch until corrected or removed', async () => {
  const form = await setup();
  form.click(/Add another paper/);
  await form.submit();
  assert.equal(form.posts.length, 0);
  assert.match(form.html(), /paper 2/i);
  await form.select('batch-paper-1', { ...file('error.txt'), fail: true });
  await form.submit();
  assert.equal(form.posts.length, 0);
  form.click(/Remove paper/, 1);
  form.replies.push([batch]);
  await form.submit();
  assert.equal(form.posts[0].body.papers.length, 1);
});

test('one through ten drafts; name, code, metadata and year boundaries match the Python schema', async () => {
  const form = await setup(10);
  assert.equal(form.field('batch-course-code').maxLength, 32);
  assert.ok(form.button(/Add another paper/).disabled);
  form.click(/Add another paper/);
  assert.equal(form.titles().length, 10);
  for (const [id, limit] of [['batch-course-name', 120], ['batch-course-code', 32],
    ['batch-paper-title-0', 200], ['batch-paper-exam-0', 40]]) {
    form.set(id, 'a'.repeat(limit + 1));
    await form.submit();
    assert.equal(form.posts.length, 0, id);
    form.set(id, 'a'.repeat(limit));
  }
  for (const year of ['1949', '2101', '-1', '2024.5', 'invalid']) {
    form.set('batch-paper-year-0', year);
    await form.submit();
    assert.equal(form.posts.length, 0, year);
  }
  ['1950', '2100', '0', ''].forEach((year, i) => form.set(`batch-paper-year-${i}`, year));
  form.replies.push([{ ...batch, papers_created: 10 }]);
  await form.submit();
  const papers = form.posts[0].body.papers;
  assert.equal(papers.length, 10);
  assert.deepEqual(papers.slice(0, 4).map(p => p.year ?? 0), [1950, 2100, 0, 0]);
});

test('batch limit is 25 MiB of JSON including the syllabus and UTF-8 metadata', async () => {
  const form = await setup(2);
  const mib = 1024 * 1024;
  const paper = file('same.txt', 'x'.repeat(6 * mib));
  await form.select(first, paper);
  await form.select('batch-paper-1', paper);
  // Leave 800 bytes for metadata after base64 encoding all three files.
  await form.select(syllabus, file('syllabus.txt', 'x'.repeat(6.75 * mib - 600)));
  form.set('batch-paper-title-0', '界'.repeat(200));
  await form.submit();
  assert.equal(form.posts.length, 0);
  assert.match(form.html(), /25 MiB/);

  form.set('batch-paper-title-0', 'a'.repeat(200));
  form.replies.push([{ ...batch, papers_created: 2 }]);
  await form.submit();
  assert.equal(form.posts.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(form.posts[0].body)) <= 25 * mib);
});

test('both file selections require a trimmed 1–200 character name and 1 byte through 7 MiB', async () => {
  const form = await setup();
  const limit = 7 * 1024 * 1024;
  for (const id of [syllabus, first]) {
    for (const invalid of [file('   ', 'x'), file('x'.repeat(201)),
      { ...file('empty.txt'), size: 0 }, { ...file('large.txt'), size: limit + 1 }]) {
      await form.select(id, invalid);
      await form.submit();
      assert.equal(form.posts.length, 0, id);
    }
    await form.select(id, { ...file('x'.repeat(200), 'x'), size: limit });
  }
  form.replies.push([batch]);
  await form.submit();
  assert.equal(form.posts.length, 1);
});
