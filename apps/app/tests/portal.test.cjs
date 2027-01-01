const test = require('node:test');
const assert = require('node:assert/strict');
const { mount, flush, source } = require('./offline.cjs');

const token = 'demo-session';
const user = { id: 'owner', portal_user_id: 'AppID' };
const password = 'synthetic-only';
const keys = ['campusgear_token', 'campusgear_user'];

async function provider(saved = [], disconnect = async () => ({ cleared: true })) {
  const store = new Map(saved);
  const storage = {
    getItem: async key => store.get(key),
    multiSet: async entries => entries.forEach(([key, value]) => store.set(key, value)),
    multiRemove: async names => names.forEach(key => store.delete(key)),
  };
  const calls = [];
  const render = mount('lib/auth.tsx', {
    '@react-native-async-storage/async-storage': storage,
    './api': {
      portalConnect: async body => {
        calls.push(body);
        return { access_token: token, user: { ...user, password, extra: 'ignored' } };
      },
      portalDisconnect: disconnect,
    },
  }, 'AuthProvider');
  render();
  await flush();
  return { auth: () => render().value, store, calls };
}

test('opt-out keeps only an in-memory session and removes old session keys', async () => {
  const { auth, store, calls } = await provider([[keys[0], 'old'], [keys[1], JSON.stringify(user)]]);
  await auth().portalConnect(' AppID ', password, false, true);
  assert.equal(store.size, 0);
  assert.equal(auth().token, token);
  assert.deepEqual(auth().user, user);
  assert.deepEqual(calls[0], { portal_user_id: 'AppID', password, stay_logged_in: false, consent: true });
  assert.equal(auth().portalLink.mode, 'temporary');
});

test('saved sessions whitelist profile fields, and sign-out never disconnects CUIMS', async () => {
  let disconnects = 0;
  const { auth, store } = await provider([], async () => { disconnects++; return { cleared: true }; });
  await auth().portalConnect('AppID', password, true, true);
  assert.equal(store.get(keys[0]), token);
  assert.deepEqual(JSON.parse(store.get(keys[1])), user);
  assert.equal(store.size, 2);
  await auth().signOut();
  assert.equal(auth().token, null);
  assert.equal(store.size, 0);
  assert.equal(disconnects, 0);
  assert.match(source('app/(tabs)/index.tsx'), /signOut\(/);
});

test('incomplete, malformed or synthetic saved identities cannot restore a bearer alone', async () => {
  for (const profile of [undefined, '{', '{}', JSON.stringify({ ...user, id: 'demo@cuims.campusgear.local' })]) {
    const { auth } = await provider([[keys[0], token], [keys[1], profile]]);
    assert.equal(auth().ready, true);
    assert.equal(auth().token, null);
    assert.equal(auth().user, null);
  }
});

test('credential removal is independent from the session and reports failure', async () => {
  for (const success of [true, false]) {
    const { auth, store } = await provider([], async () => {
      if (!success) throw new Error('Removal failed');
      return { cleared: true };
    });
    await auth().portalConnect('AppID', password, true, true);
    if (success) await auth().portalDisconnect();
    else await assert.rejects(auth().portalDisconnect(), /Removal failed/);
    assert.equal(auth().token, token);
    assert.equal(store.get(keys[0]), token);
  }
});

test('unconfirmed removal does not claim success or clear the app session', async () => {
  const { auth } = await provider([], async () => ({ cleared: false }));
  await auth().portalConnect('AppID', password, true, true);
  await assert.rejects(auth().portalDisconnect(), /removal/i);
  assert.equal(auth().token, token);
  assert.equal(auth().portalLink.mode, 'saved');
});

function controls(render) {
  const find = (key, pattern) => render().props.find(p => typeof p[key] === 'string' && pattern.test(p[key]));
  const button = pattern => find('title', pattern);
  const field = pattern => find('placeholder', pattern);
  const check = pattern => find('label', pattern);
  function choose(pattern, enabled) {
    const checkbox = check(pattern);
    assert.ok(checkbox, `Missing checkbox: ${pattern}`);
    if (checkbox.checked !== enabled) checkbox.onToggle();
  }
  return { render, button, field, check, choose };
}

test('account requires affirmative consent, preserves server errors and clears password', async () => {
  const calls = [];
  const auth = { ready: true, portalConnect: async (...args) => { calls.push(args); throw new Error('Consent denied'); } };
  const ui = controls(mount('app/account.tsx', { '../lib/auth': { useAuth: () => auth }, '../lib/api': {} }));
  ui.field(/21CS001/).onChangeText('AppID');
  ui.field(/•/).onChangeText(password);
  assert.equal(ui.check(/consent/i)?.checked, false);
  assert.equal(ui.button(/^Connect$/).disabled, true);
  ui.choose(/consent/i, true);
  ui.choose(/stay signed in/i, false);
  await ui.button(/^Connect$/).onPress();
  assert.deepEqual(calls, [['AppID', password, false, true]]);
  assert.equal(ui.field(/•/).value, '');
  assert.match(ui.render().text, /Consent denied/);
});

test('account ignores revoked sign-in handlers and simultaneous repeated taps', async () => {
  let calls = 0;
  const auth = { ready: true, portalConnect: async () => { calls++; } };
  const ui = controls(mount('app/account.tsx', { '../lib/auth': { useAuth: () => auth }, '../lib/api': {} }));
  ui.field(/21CS001/).onChangeText('AppID');
  ui.field(/•/).onChangeText(password);
  ui.choose(/consent/i, true);
  const stale = ui.button(/^Connect$/).onPress;
  ui.choose(/consent/i, false);
  await stale();
  assert.equal(calls, 0);
  ui.choose(/consent/i, true);
  const connect = ui.button(/^Connect$/).onPress;
  await Promise.all([connect(), connect()]);
  assert.equal(calls, 1);
});

const rejected = { automated: false, sync_status: 'captcha_required', message: 'Login rejected', scraped_count: 0 };
async function feeder(overrides = {}) {
  const calls = [], links = [];
  let images = 0, reads = 0;
  const auth = {
    token, user, ready: true, portalLink: null,
    setPortalLink: link => { auth.portalLink = link; },
    portalDisconnect: async () => { auth.portalLink = null; },
  };
  const api = {
    portalStatus: async () => ({ message: 'Manual login required' }),
    getPortalSnapshot: async () => {
      reads++;
      return { account: { id: 'portal', portal_user_id: 'Linked', sync_status: 'manual' },
        snapshots: [{ id: 's', snapshot_type: 'marks', payload: 'saved history' }] };
    },
    portalConnectLegacy: async (...args) => { links.push(args); return { portal_account_id: 'portal', synced: args[1].stay_logged_in }; },
    portalCaptcha: async () => ({ captcha_image: 'data:image/png;base64,AA==', captcha_nonce: `nonce-${++images}` }),
    portalSyncCaptcha: async () => rejected,
    ...overrides,
  };
  const submit = api.portalSyncCaptcha;
  api.portalSyncCaptcha = async (...args) => { calls.push(args); return submit(...args); };
  const ui = controls(mount('app/modules/portal-feeder.tsx', { '../../lib/api': api, '../../lib/auth': { useAuth: () => auth } }));
  ui.render();
  await flush();
  const consent = () => { if (ui.check(/consent/i)) ui.choose(/consent/i, true); };
  const connect = async remember => {
    ui.field(/^CUIMS user ID/).onChangeText(' Linked ');
    ui.field(/^CUIMS password/).onChangeText(password);
    ui.choose(/remember|save CUIMS/i, remember);
    consent();
    await ui.button(/^Connect$/).onPress();
  };
  const stage = async () => {
    consent();
    await ui.button(/^Get CAPTCHA image$/).onPress();
    const answer = ui.field(/Enter the CAPTCHA/);
    assert.equal(answer?.value, '');
    answer.onChangeText(' manual ');
    return ui.button(/^Sync via CAPTCHA$/).onPress;
  };
  return { ...ui, auth, api, calls, links, connect, stage, reads: () => reads, images: () => images };
}

test('feeder sends the actual retention and consent, clears password even on link failure', async () => {
  const ui = await feeder();
  await ui.connect(false);
  assert.deepEqual(ui.links, [[token, { portal_user_id: 'Linked', password, stay_logged_in: false, consent: true }]]);
  assert.equal(ui.field(/^CUIMS password/).value, '');
  assert.equal(ui.check(/remember|save CUIMS/i).checked, false);
  ui.api.portalConnectLegacy = async () => { throw new Error('Link rejected'); };
  await ui.connect(true);
  assert.equal(ui.field(/^CUIMS password/).value, '');
  assert.match(ui.render().text, /Link rejected/);
});

test('revoking feeder consent stops previously captured link and image requests', async () => {
  const ui = await feeder();
  ui.field(/^CUIMS user ID/).onChangeText('Linked');
  ui.field(/^CUIMS password/).onChangeText(password);
  ui.choose(/consent/i, true);
  const connect = ui.button(/^Connect$/).onPress;
  const requestImage = ui.button(/^Get CAPTCHA image$/).onPress;
  ui.choose(/consent/i, false);
  await requestImage();
  await connect();
  assert.equal(ui.images(), 0);
  assert.equal(ui.links.length, 0);
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
});

test('a captured connect action cannot opt back into retention after the user opts out', async () => {
  const ui = await feeder();
  ui.field(/^CUIMS user ID/).onChangeText('Linked');
  ui.field(/^CUIMS password/).onChangeText(password);
  ui.choose(/remember/i, true);
  ui.choose(/consent/i, true);
  const remember = ui.button(/^Connect$/).onPress;
  ui.choose(/remember/i, false);
  await remember();
  assert.equal(ui.links.length, 0);
  await ui.button(/^Connect$/).onPress();
  assert.equal(ui.links[0][1].stay_logged_in, false);
});

test('a new temporary session resets an already-mounted feeder retention choice', async () => {
  const ui = await feeder();
  ui.choose(/remember/i, true);
  ui.auth.token = 'temporary-session';
  ui.auth.portalLink = { portalUserId: 'Linked', mode: 'temporary' };
  ui.render();
  await flush();
  assert.equal(ui.check(/remember/i).checked, false);
});

test('temporary challenge uses linked identity once, and semantic rejection requires reconnect', async () => {
  const ui = await feeder();
  await ui.connect(false);
  const submit = await ui.stage();
  assert.equal(ui.calls.length, 0);
  await Promise.all([submit(), submit()]);
  assert.deepEqual(ui.calls, [[token, { portal_user_id: 'Linked', captcha_nonce: 'nonce-1', captcha_answer: 'manual', consent: true }]]);
  assert.match(ui.render().text, /Login rejected.*reconnect/i);
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  assert.equal(ui.button(/^Get CAPTCHA image$/).disabled, true);
  assert.equal(ui.images(), 1);
});

test('invalid image data or an out-of-contract nonce cannot stage an answer', async () => {
  const valid = { captcha_image: 'data:image/png;base64,AA==', captcha_nonce: 'nonce' };
  for (const invalid of [{ captcha_image: 'data:image/png;base64,' }, { captcha_nonce: 'a'.repeat(65) }, { captcha_nonce: 42 }]) {
    const ui = await feeder({ portalCaptcha: async () => ({ ...valid, ...invalid }) });
    ui.choose(/consent/i, true);
    await ui.button(/^Get CAPTCHA image$/).onPress();
    assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
    assert.match(ui.render().text, /incomplete|invalid/i);
  }
});

test('a missing nonce or revoked consent while loading never leaves a usable image', async () => {
  const image = { captcha_image: 'data:image/png;base64,AA==' };
  const ui = await feeder({ portalCaptcha: async () => image });
  ui.choose(/consent/i, true);
  await ui.button(/^Get CAPTCHA image$/).onPress();
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  assert.match(ui.render().text, /incomplete|invalid/i);
  let resolve;
  ui.api.portalCaptcha = () => new Promise(done => { resolve = done; });
  const pending = ui.button(/^Get CAPTCHA image$/).onPress();
  ui.choose(/consent/i, false);
  resolve({ ...image, captcha_nonce: 'old' });
  await pending;
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  assert.equal(ui.calls.length, 0);
});

test('snapshot alone does not prove credentials; a missing link requires reconnect', async () => {
  const ui = await feeder({ portalCaptcha: async () => {
    throw Object.assign(new Error('Connect your CUIMS credentials first.'), { status: 400 });
  } });
  ui.choose(/consent/i, true);
  await ui.button(/^Get CAPTCHA image$/).onPress();
  assert.equal(ui.button(/^Get CAPTCHA image$/).disabled, true);
  assert.match(ui.render().text, /reconnect/i);
  assert.match(ui.render().text, /saved history/);
});

test('both success indicators are required before history is refreshed', async () => {
  for (const result of [{ ...rejected, automated: true }, { ...rejected, sync_status: 'synced' }]) {
    const ui = await feeder({ portalSyncCaptcha: async () => result });
    const before = ui.reads();
    await (await ui.stage())();
    assert.equal(ui.reads(), before);
    assert.match(ui.render().text, /Login rejected.*fresh/i);
  }
});

test('saved link can request a fresh image after rejection, success with zero records refreshes history', async () => {
  let result = rejected;
  const ui = await feeder({ portalSyncCaptcha: async () => result });
  await ui.connect(true);
  await (await ui.stage())();
  assert.match(ui.render().text, /Login rejected.*fresh/i);
  assert.equal(ui.images(), 1);
  assert.equal(ui.button(/^Get CAPTCHA image$/).disabled, false);
  result = { automated: true, sync_status: 'synced', scraped_count: 0, message: 'Verified' };
  const before = ui.reads();
  await (await ui.stage())();
  assert.equal(ui.reads(), before + 1);
  assert.match(ui.render().text, /Verified/);
  assert.deepEqual(ui.calls.map(c => c[1].captcha_nonce), ['nonce-1', 'nonce-2']);
});

test('failed refresh, identity edits, relink and disconnect clear staged answers without deleting history', async () => {
  const ui = await feeder();
  const old = await ui.stage();
  const stage = ui.api.portalCaptcha;
  ui.api.portalCaptcha = async () => { throw new Error('Expired'); };
  await ui.button(/^Refresh$/).onPress();
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  await old();
  assert.equal(ui.calls.length, 0);
  ui.api.portalCaptcha = stage;
  await ui.stage();
  ui.field(/^CUIMS user ID/).onChangeText('Other');
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  await ui.connect(true);
  await ui.stage();
  await ui.connect(true);
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  await ui.stage();
  await ui.button(/Disconnect|Remove credentials/i).onPress();
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  assert.match(ui.render().text, /saved history/);
});

test('revoked consent and manual identity edits invalidate previously captured handlers', async () => {
  const ui = await feeder();
  assert.equal(ui.button(/^Get CAPTCHA image$/).disabled, true);
  assert.equal(ui.button(/^Connect$/).disabled, true);
  const first = await ui.stage();
  ui.choose(/consent/i, false);
  await first();
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  const second = await ui.stage();
  ui.field(/^Portal user ID/).onChangeText('Different');
  await second();
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  assert.equal(ui.calls.length, 0);
});

test('temporary sign-in remains one-use even if the editable retention choice changes', async () => {
  const ui = await feeder();
  ui.auth.portalLink = { portalUserId: 'Linked', mode: 'temporary' };
  ui.choose(/remember|save CUIMS/i, true);
  await (await ui.stage())();
  assert.equal(ui.calls[0][1].portal_user_id, 'Linked');
  assert.equal(ui.button(/^Get CAPTCHA image$/).disabled, true);
  assert.match(ui.render().text, /reconnect/i);
});

test('uncertain submission consumes the challenge, and stale session responses are ignored', async () => {
  const ui = await feeder({ portalSyncCaptcha: async () => { throw new Error('Network failed'); } });
  await (await ui.stage())();
  assert.match(ui.render().text, /Network failed/);
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
  let resolve;
  ui.api.portalCaptcha = () => new Promise(done => { resolve = done; });
  const pending = ui.button(/^Get CAPTCHA image$/).onPress();
  ui.auth.token = 'new-session';
  ui.render();
  resolve({ captcha_image: 'data:image/png;base64,AA==', captcha_nonce: 'old' });
  await pending;
  assert.equal(ui.field(/Enter the CAPTCHA/), undefined);
});
