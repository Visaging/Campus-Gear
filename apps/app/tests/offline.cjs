// No Metro, native runtime, network, or environment files needed.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
const compiled = new Map();
function load(file, imports, globals = {}) {
  if (!compiled.has(file)) {
    const { outputText } = ts.transpileModule(source(file), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    });
    compiled.set(file, new Function('exports', 'require', 'process', 'fetch', 'setTimeout', 'clearTimeout', outputText));
  }
  const exports = {};
  const env = { EXPO_PUBLIC_API_URL: 'https://api.invalid', EXPO_PUBLIC_SITE_URL: 'https://site.invalid' };
  compiled.get(file)(exports, name => {
    if (name === 'react/jsx-runtime') return require(name);
    assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
    return imports[name];
  }, { env }, globals.fetch, globals.setTimeout, globals.clearTimeout);
  return exports;
}

function client(...responses) {
  const calls = [], timers = new Map();
  const api = load('lib/api.ts', { 'react-native': { Platform: { OS: 'ios' } } }, {
    setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; },
    clearTimeout: fn => timers.delete(fn),
    fetch: async (url, options) => {
      const route = url.slice('https://api.invalid'.length);
      calls.push({ route, ...options, body: options.body && JSON.parse(options.body) });
      const response = responses.shift();
      assert.ok(response, `Unexpected request: ${route}`);
      if (typeof response === 'function') return response(options);
      const [status, body] = Array.isArray(response) ? response : [200, response];
      return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) };
    },
  });
  return { api, calls, timers };
}

// Shallow-render the screen's own handlers with stateful hooks, not native widgets.
function mount(file, imports, component = 'default') {
  let cursor, effects;
  const slots = [];
  const hooks = {
    createContext: () => ({ Provider: 'Provider' }),
    useMemo: fn => fn(),
    useCallback(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !deps?.every((d, j) => Object.is(d, slots[i].deps[j]))) slots[i] = { fn, deps };
      return slots[i].fn;
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useRef(value) { return slots[cursor++] ??= { current: value }; },
    useEffect(fn, deps) {
      const i = cursor++;
      if (slots[i] && deps?.every((d, j) => Object.is(d, slots[i].deps[j]))) return;
      effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
    },
  };
  const widgets = new Proxy({ useTheme: () => ({}) }, { get: (obj, key) => obj[key] ?? key });
  const portalForm = load('lib/usePortalForm.ts', { react: hooks });
  const Screen = load(file, { react: hooks, 'react-native': widgets, 'expo-router': { useRouter: () => ({ back() {} }) },
    '../lib/usePortalForm': portalForm, '../../lib/usePortalForm': portalForm,
    '../components/design-system': widgets, './components/design-system': widgets, ...imports })[component];
  return () => {
    cursor = 0;
    effects = [];
    const tree = Screen({});
    effects.forEach(fn => fn());
    const props = [], text = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (node?.props) { props.push(node.props); visit(node.props.children); }
      else if (typeof node === 'string') text.push(node);
    }
    visit(tree);
    return { props, text: text.join(' '), value: tree.props.value };
  };
}

module.exports = { client, mount, source, root, flush: () => new Promise(resolve => setImmediate(resolve)) };
