const test = require('node:test');
const assert = require('node:assert/strict');
const { client, mount, flush } = require('./offline.cjs');

const course = { id: 'course', name: 'Systems', code: 'OS' };
const list = { courses: [{ ...course, papers: 1, questions: 1 }] };
const detail = { course, papers: [], questions: [], topics: [] };
const saved = { course_id: course.id, paper_id: 'paper', questions_added: 1, topics_created: 0 };

async function screen(...responses) {
  const { api, calls } = client(list, ...responses);
  const render = mount('app/modules/pyq-oracle.tsx', {
    '../../lib/api': api,
    '../../lib/auth': { useAuth: () => ({ ready: true, token: 'fixture', user: { id: 'student' } }) },
  });
  render();
  await flush();
  const button = title => render().props.find(p => p.title === title);
  const set = (placeholder, value) => render().props.find(p => p.placeholder === placeholder).onChangeText(value);
  return { calls, render, button, set };
}

async function upload(year, file) {
  const ui = await screen(saved, list, detail);
  ui.button('+ Add PYQ paper').onPress();
  ui.set('e.g. Operating Systems', course.name);
  ui.set('2024', year);
  if (file) {
    ui.set('paper.pdf', 'paper.txt');
    ui.set('Paste base64 here', 'QQ==');
    ui.button('Import pasted paper file').onPress();
  } else {
    ui.set('Question text', 'Explain scheduling.');
    ui.set('e.g. Scheduling', 'Scheduling');
    await ui.button('Upload paper').onPress();
  }
  await flush();
  return ui;
}

for (const file of [false, true]) {
  const route = file ? '/pyq/upload-file' : '/pyq/upload';
  test(`${route} accepts zero, default and inclusive year bounds`, async () => {
    for (const year of ['0', '', '1950', ' 1989 ', '2024', '2100']) {
      const { calls } = await upload(year, file);
      assert.equal(calls[1]?.route, route, `year: ${year}`);
      assert.equal(calls[1].body.year ?? (file && !year ? 0 : undefined), Number(year), `year: ${year}`);
    }
  });

  test(`${route} rejects invalid years visibly without uploading`, async () => {
    for (const year of ['1949', '2101', '-1', '2024.5', '2024abc', '2e3', 'invalid']) {
      const { calls, render } = await upload(year, file);
      assert.deepEqual(calls.map(c => c.route), ['/pyq'], year);
      assert.match(render().text, /year.*1950.*2100/i, year);
    }
  });
}

test('empty courses have no mock paper to share', async () => {
  const { button, calls } = await screen(detail);
  await button('Open').onPress();
  assert.ok(button('← Back to courses'));
  assert.equal(button('Share mock paper'), undefined);
  assert.deepEqual(calls.map(c => c.route), ['/pyq', '/pyq/course']);
});

test('sharing targets a real paper and leaves no action or old link in Topics', async () => {
  const { button, render, calls } = await screen({ ...detail, papers: [{ id: 'paper' }] },
    { slug: 'shared' }, { course_id: course.id, course_name: course.name, topics: [] });
  await button('Open').onPress();
  await button('Share mock paper').onPress();
  assert.equal(calls[2].route, '/share');
  assert.equal(calls[2].headers.Authorization, 'Bearer fixture');
  assert.deepEqual(calls[2].body, { share_type: 'mock_paper', ref_id: 'paper', owner_id: 'student' });
  assert.match(render().text, /Share link ready/);
  button('← Back to courses').onPress();
  await button('Topics').onPress();
  assert.ok(button('← Back to courses'));
  assert.doesNotMatch(render().text, /Share link ready|\/s\/shared/);
  assert.equal(button('Share mock paper'), undefined);
});
