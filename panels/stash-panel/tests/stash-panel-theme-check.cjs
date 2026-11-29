// Offline rendered-tree regression: executes actual TSX, never calls device APIs.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert/strict');
const ts = require('typescript');
const root = process.env.STASH_PANEL_SOURCE || path.resolve(__dirname, '../src');
const jsx = (type, props) => ({ type, props: props || {} });
const failIO = () => { throw Error('Device/network access forbidden in theme regression'); };
const scripting = new Proxy({
  Path: { join: path.join }, Script: { directory: '/synthetic-script' },
  AppIntentManager: { register: spec => args => ({ name: spec.name, args }) },
  AppIntentProtocol: { AppIntent: 'AppIntent' }, fetch: failIO,
  Widget: { isTransparentMode: false, isBlurMode: false, isTransparentBackground: false },
}, { get: (target, name) => name in target ? target[name] : String(name) });
const context = vm.createContext({ console, Date, Math, Set, Map, URL,
  Storage: { get: () => null, set: failIO, remove: failIO },
  Keychain: { get: () => null, set: failIO, remove: failIO },
  fetch: failIO, encodeURIComponent, decodeURIComponent });
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} }; cache.set(file, module);
  let source = fs.readFileSync(file, 'utf8');
  // Expose only the error component in this VM; never start widget data loading.
  if (file === path.join(root, 'widget.tsx')) {
    assert(/\nmain\(\)\s*$/.test(source), 'Widget entry changed: review offline test isolation');
    source = source.replace(/\nmain\(\)\s*$/, '\nexport { ErrorView }\n');
  }
  const out = ts.transpileModule(source, {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, jsxImportSource: 'scripting' }
  }).outputText;
  const localRequire = name => {
    if (name === 'scripting') return scripting;
    if (name === 'scripting/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
    assert(name.startsWith('.'), 'Unexpected dependency: ' + name);
    const base = path.resolve(path.dirname(file), name);
    const found = [base + '.ts', base + '.tsx', path.join(base, 'index.tsx')].find(fs.existsSync);
    assert(found, 'Missing local module: ' + base);
    return load(found);
  };
  vm.runInContext('(function(require,module,exports){' + out + '\n})', context, { filename: file })(localRequire, module, module.exports);
  return module.exports;
}
// Exercise both automatic-JSX absent children and a host normalizing them to [].
// This is an adversarial runtime contract, not a claim to emulate native layout.
let emptyChildren = false;
const renderedComponents = [];
function render(v) {
  if (Array.isArray(v)) return v.map(render);
  if (!v || typeof v !== 'object') return v;
  if (typeof v.type === 'function') {
    renderedComponents.push(v.type.name);
    return render(v.type(emptyChildren && v.props.children === undefined ? { ...v.props, children: [] } : v.props));
  }
  if (v.type && v.props) return { type: v.type, props: Object.fromEntries(Object.entries(v.props).map(([k, p]) => [k, render(p)])) };
  return Object.fromEntries(Object.entries(v).map(([k, p]) => [k, render(p)]));
}
function nodes(v, out = []) {
  if (!v || typeof v !== 'object') return out;
  if (v.type && v.props) out.push(v);
  Object.values(v).forEach(x => nodes(x, out));
  return out;
}
const { makeTheme, Root, Num } = load(path.join(root, 'ui.tsx'));
const { ReferenceStyle, EngineStyle, mmddhhmm, formatEngineFooterVersion } = load(path.join(root, 'styles/board.tsx'));
const { resolveStyle, paramOf } = load(path.join(root, 'styles/index.tsx'));
const { DEFAULT_LOOK, getPrefs } = load(path.join(root, 'settings.ts'));
const plain = makeTheme(DEFAULT_LOOK);
const ctxFor = (th, inApp = false, stash = null) => ({ th, inApp, stash, size: 'm',
  subs: [], prefs: getPrefs(), stashErr: '', all: {}, nat: null, events: [] });
const resolve = (paint, appearance) => typeof paint === 'object' ? paint[appearance] : paint;
const text = (tree, value) => nodes(tree).find(n => n.type === 'Text' && n.props.children === value);
const failures = [];
function check(name, run) { try { run(); console.log('PASS ' + name); } catch (e) { failures.push(name + ': ' + e.message); console.error('FAIL ' + name + ': ' + e.message); } }
for (const appearance of ['light', 'dark']) {
  for (const inApp of [false, true]) check(`${appearance} ${inApp ? 'preview' : 'widget'} background and foreground`, () => {
    const tree = render(jsx(ReferenceStyle, { ctx: ctxFor(plain, inApp) }));
    if (inApp) assert.equal(resolve(tree.props.background.props.background, appearance), resolve(plain.bg, appearance), 'Preview retains adaptive background');
    else assert.equal(tree.props.background, undefined, 'Native plain surface belongs to the host');
    for (const value of ['Stash', '—', '未测']) {
      assert(text(tree, value), 'Metric missing: ' + value);
      assert.equal(resolve(text(tree, value).props.foregroundStyle, appearance), resolve(plain.t1, appearance), 'Primary foreground must track appearance');
    }
    assert.equal(resolve(text(tree, '节点延迟').props.foregroundStyle, appearance), resolve(plain.t2, appearance));
    const divider = nodes(tree).find(n => n.type === 'Rectangle' && n.props.frame?.width === 0.5);
    assert.equal(resolve(divider.props.fill, appearance), resolve(plain.border, appearance));
    const refresh = nodes(tree).find(n => n.type === 'Image' && n.props.systemName === 'arrow.clockwise');
    assert.equal(resolve(refresh.props.background.props.fill, appearance), resolve(plain.card, appearance));
    if (inApp) assert.equal(tree.props.clipShape.cornerRadius, 22);
    else {
      assert(!nodes(tree).some(n => n.props.widgetBackground !== undefined), 'No native plain backdrop modifier');
      assert(!nodes(tree).some(n => n.type === 'Rectangle' && !n.props.frame), 'No full-size rectangular paint in plain widget');
    }
    const content = tree.props.children;
    assert.equal(content.props.padding, 13); assert.equal(content.props.spacing, 5);
  });
}
for (const look of [
  { mode: 'custom', color: '#102030', text: 'auto' },
  { mode: 'custom', color: '#FFF4E0', text: 'auto' },
  { mode: 'custom', color: '#102030', text: 'custom', textColor: '#FFEEDD' },
  { mode: 'custom', bgType: 'image', image: '/synthetic-background.png', text: 'white' },
]) for (const inApp of [false, true]) check(`custom ${look.bgType || look.color} ${look.text} ${inApp ? 'preview' : 'widget'}`, () => {
  const th = makeTheme({ ...DEFAULT_LOOK, ...look, accent: '#AABBCC' });
  const ctx = ctxFor(th, inApp);
  const before = JSON.stringify(ctx);
  const tree = render(jsx(ReferenceStyle, { ctx }));
  assert.equal(inApp ? tree.props.background.props.background : tree.props.background.props.widgetBackground, th.bg);
  assert.equal(text(tree, 'Stash').props.foregroundStyle, th.t1);
  assert.equal(text(tree, '未测').props.foregroundStyle, th.t1);
  assert.equal(text(tree, '节点延迟').props.foregroundStyle, th.t2);
  assert.equal(text(tree, '未知').props.foregroundStyle, th.accent);
  assert.equal(JSON.stringify(ctx), before, 'Context must not be mutated');
  if (th.image) {
    assert(nodes(tree).some(n => n.type === 'Image' && n.props.filePath === th.image.path));
    assert(nodes(tree).some(n => n.type === 'Rectangle' && n.props.fill === 'rgba(0,0,0,0.3)'));
  }
});
check('runtime totals, metric values, actions and quota remain intact', () => {
  const stash = { t: 0, mode: 1, groups: [], speed: { downloadTotal: 2048, uploadTotal: 1024 }, nodes: {} };
  const ctx = ctxFor(plain, false, stash);
  ctx.subs = [{ usage: { total: 8192, up: 1024, down: 1024 } }];
  const tree = render(jsx(ReferenceStyle, { ctx }));
  for (const value of ['2.0 KB', '1.0 KB', '0', '6.0 KB']) assert(text(tree, value), value);
  const intents = nodes(tree).filter(n => n.type === 'Button').map(n => n.props.intent);
  assert(intents.some(i => i.name === 'StashPanelRefreshIntent'));
  assert(intents.some(i => i.name === 'StashPanelModeIntent' && i.args.mode === 2));
});
check('shared Root leaves native surface unpainted and Num respects explicit color', () => {
  const tree = render(jsx(Root, { ctx: ctxFor(plain), children: jsx(Num, { value: '42', size: 20, color: plain.t1 }) }));
  assert.equal(tree.props.background, undefined);
  assert.equal(text(tree, '42').props.foregroundStyle.dark, plain.t1.dark);
});
check('value metrics survive empty children arrays, including zero and unavailable states', () => {
  emptyChildren = true;
  try {
    for (const inApp of [false, true]) {
      const stash = { t: 0, mode: 1, groups: [], speed: { downloadTotal: 2048, uploadTotal: 1024 }, nodes: {} };
      const ctx = ctxFor(plain, inApp, stash);
      ctx.subs = [{ usage: { total: 8192, up: 1024, down: 1024 } }];
      const tree = render(jsx(ReferenceStyle, { ctx }));
      for (const value of ['策略组数', '节点延迟', '剩余流量', '运行模式', '0', '未测', '6.0 KB', '分流']) {
        assert(text(tree, value), 'Empty children suppressed metric: ' + value);
      }
      const absent = render(jsx(ReferenceStyle, { ctx: ctxFor(plain, inApp) }));
      for (const value of ['—', '未测', '未添加', '未知']) assert(text(absent, value), value);
    }
  } finally { emptyChildren = false; }
});
check('default native tree has no Background component or surface paint', () => {
  renderedComponents.length = 0;
  const tree = render(jsx(ReferenceStyle, { ctx: ctxFor(plain) }));
  assert(!renderedComponents.includes('Background'), 'Plain native must not instantiate Background');
  assert.equal(tree.props.background, undefined);
  for (const n of nodes(tree)) {
    assert.equal(n.props.widgetBackground, undefined, 'No backdrop modifier anywhere');
    if (n.props.background !== undefined) {
      // Only the intentionally small refresh and mode controls may paint.
      assert.equal(n.props.background.type, 'Capsule');
      assert((n.type === 'Image' && n.props.systemName === 'arrow.clockwise' && n.props.frame.width === 20 && n.props.frame.height === 20)
        || (n.type === 'HStack' && n.props.padding.horizontal === 7 && n.props.padding.vertical === 2), 'Unexpected background outside small controls');
    }
    if (n.props.fill !== undefined) {
      assert(['Circle', 'Capsule'].includes(n.type) || (n.type === 'Rectangle' && n.props.frame?.width === 0.5 && n.props.frame?.height === 39), 'Unexpected surface fill');
    }
  }
});
check('all sizes isolate native and preview backgrounds, including image blur and dim', () => {
  for (const size of ['s', 'm', 'l']) for (const inApp of [false, true]) {
    for (const look of [DEFAULT_LOOK, { ...DEFAULT_LOOK, mode: 'custom', color: '#142536' },
      { ...DEFAULT_LOOK, mode: 'custom', bgType: 'image', image: '/synthetic-image.png', blur: 4, dim: 0.45 }]) {
      const th = makeTheme(look);
      const tree = render(jsx(Root, { ctx: { ...ctxFor(th, inApp), size }, children: jsx(Num, { value: '42', size: 13 }) }));
      const backdrop = tree.props.background;
      const content = tree.props.children;
      const paints = inApp || th.custom;
      assert.equal(backdrop !== undefined, paints);
      if (paints) {
        assert.equal(backdrop.props.ignoresSafeArea, !inApp);
        assert.equal(backdrop.props.clipped, true);
        assert.equal(backdrop.props.background !== undefined, inApp);
        assert.equal(JSON.stringify(inApp ? backdrop.props.background : backdrop.props.widgetBackground), JSON.stringify(th.bg));
      }
      assert(!content.props.background && !content.props.widgetBackground);
      assert(!content.props.ignoresSafeArea, 'Content must not extend beyond safe bounds');
      assert.equal(nodes(tree).filter(n => n.props.widgetBackground !== undefined).length, !inApp && th.custom ? 1 : 0);
      if (inApp) assert.equal(tree.props.clipShape.cornerRadius, 22);
      else assert(!tree.props.clipShape && !tree.props.overlay, 'Native host owns corner mask');
      if (th.image) {
        const img = nodes(backdrop).find(n => n.type === 'Image');
        assert.equal(img.props.filePath, '/synthetic-image.png');
        assert.equal(img.props.blur, 4); assert.equal(img.props.scaleToFill, true);
        assert(nodes(backdrop).some(n => n.type === 'Rectangle' && n.props.fill === 'rgba(0,0,0,0.45)'));
        assert(!nodes(content).some(n => n.type === 'Image'));
      }
    }
  }
});
check('host transparent, blur and image modes suppress native custom backdrops, not app previews', () => {
  for (const flag of ['isTransparentMode', 'isBlurMode', 'isTransparentBackground']) {
    scripting.Widget[flag] = true;
    try {
      for (const size of ['s', 'm', 'l']) for (const look of [DEFAULT_LOOK,
        { ...DEFAULT_LOOK, mode: 'custom', color: '#142536' },
        { ...DEFAULT_LOOK, mode: 'custom', bgType: 'image', image: '/synthetic-image.png', blur: 4, dim: 0.45 }]) {
        const th = makeTheme(look);
        renderedComponents.length = 0;
        const native = render(jsx(Root, { ctx: { ...ctxFor(th), size }, children: jsx(Num, { value: '42', size: 13 }) }));
        assert(!renderedComponents.includes('Background'), flag + ' must not instantiate Background');
        assert.equal(native.props.background, undefined);
        assert(!nodes(native).some(n => n.props.widgetBackground !== undefined || n.props.background !== undefined || n.props.fill !== undefined || n.type === 'Image'), 'Host backdrop must not be covered by custom paint/image/dim');
        const preview = render(jsx(Root, { ctx: { ...ctxFor(th, true), size } }));
        assert.equal(JSON.stringify(preview.props.background.props.background), JSON.stringify(th.bg), 'Preview is independent of widget flags');
        assert.equal(preview.props.clipShape.cornerRadius, 22);
        if (th.image) assert(nodes(preview).some(n => n.type === 'Image' && n.props.filePath === th.image.path));
      }
    } finally { scripting.Widget[flag] = false; }
  }
});
check('native error state never paints an inset rectangle or backdrop', () => {
  const { ErrorView } = load(path.join(root, 'widget.tsx'));
  for (const flag of [null, 'isTransparentMode', 'isBlurMode', 'isTransparentBackground']) {
    if (flag) scripting.Widget[flag] = true;
    try {
      renderedComponents.length = 0;
      const tree = render(jsx(ErrorView, { message: 'Synthetic unavailable data' }));
      assert(!renderedComponents.includes('Background'));
      assert(nodes(tree).some(n => n.type === 'Text'), 'Error remains visible');
      assert(!nodes(tree).some(n => n.props.background !== undefined || n.props.widgetBackground !== undefined || n.props.fill !== undefined), 'Error view must remain clear');
    } finally { if (flag) scripting.Widget[flag] = false; }
  }
});
// frame/zh.md defines separate fixed and flexible overloads, even across axes.
// These mock-tree checks enforce that contract, not native pixel widths or clipping.
check('ReferenceStyle uses equal flexible columns and never mixes frame overloads', () => {
  let baselineFrames;
  const samples = [
    { down: 999 * 1024 ** 5, up: 1, values: ['999.0 PB', '1 B'], mode: 0, modeText: '直连', subs: [], quota: '未添加' },
    { down: 1, up: 999 * 1024 ** 5, values: ['1 B', '999.0 PB'], mode: 1, modeText: '分流', subs: [{}], quota: '未读取' },
    { down: 0, up: 0, values: ['0 B', '0 B'], mode: 2, modeText: '全局',
      subs: [{ usage: { total: 8192, up: 1024, down: 1024 } }], quota: '6.0 KB' },
  ];
  for (const appearance of ['light', 'dark']) for (const sample of samples) {
    const th = { ...plain, t1: resolve(plain.t1, appearance), t2: resolve(plain.t2, appearance) };
    const stash = { t: 0, mode: sample.mode, groups: [],
      speed: { downloadTotal: sample.down, uploadTotal: sample.up }, nodes: {} };
    const ctx = ctxFor(th, false, stash);
    ctx.subs = sample.subs;
    const before = JSON.stringify(ctx);
    const tree = render(jsx(ReferenceStyle, { ctx }));
    const rows = tree.props.children.props.children;
    assert.equal(rows.length, 4);
    for (const [index, count, height, spacing, labels] of [
      [1, 2, 49, 12, ['累计下行', '累计上行']],
      [2, 4, 35, 5, ['策略组数', '节点延迟', '剩余流量', '运行模式']],
    ]) {
      const row = rows[index];
      assert.equal(row.type, 'HStack');
      assert.equal(row.props.spacing, spacing);
      assert.equal(row.props.frame?.maxWidth, 'infinity', 'Row must fill available width');
      const columns = row.props.children.filter(n => n?.type === 'VStack');
      assert.equal(columns.length, count);
      columns.forEach((column, i) => {
        assert(text(column, labels[i]), 'Column order/content: ' + labels[i]);
        assert.equal(column.props.alignment, 'center');
        assert.deepEqual(column.props.frame, {
          minWidth: 0, maxWidth: 'infinity', minHeight: height, maxHeight: height, alignment: 'center',
        }, 'Columns must share shrinkable, centered flexible constraints');
      });
    }
    const framed = nodes(tree).filter(n => n.props.frame !== undefined);
    for (const { type, props: { frame } } of framed) {
      const fixed = ['width', 'height'].some(key => key in frame);
      const flex = ['minWidth', 'maxWidth', 'idealWidth', 'minHeight', 'maxHeight', 'idealHeight'].some(key => key in frame);
      assert(!(fixed && flex), type + ' mixes fixed and flexible frame overloads');
    }
    const frames = JSON.stringify(framed.map(n => [n.type, n.props.frame]));
    baselineFrames ??= frames;
    assert.equal(frames, baselineFrames, 'Appearance, asymmetric totals and missing quota must not change frames');
    for (const value of [...sample.values, sample.quota, sample.modeText]) assert(text(tree, value), 'Synthetic content missing: ' + value);
    assert.equal(text(rows[2], sample.modeText).props.children, sample.modeText);
    assert.equal(JSON.stringify(ctx), before, 'Synthetic context must not be mutated');
  }
});
check('medium fixed row budget stays 157pt with larger metric clearance', () => {
  const tree = render(jsx(ReferenceStyle, { ctx: ctxFor(plain) }));
  const content = tree.props.children;
  const rows = content.props.children;
  assert.equal(rows.length, 4);
  for (const [index, count, height] of [[1, 2, 49], [2, 4, 35]]) {
    const columns = rows[index].props.children.filter(n => n?.type === 'VStack');
    assert.equal(columns.length, count);
    for (const column of columns) {
      assert.equal(column.props.frame?.minHeight, height);
      assert.equal(column.props.frame?.maxHeight, height);
    }
  }
  assert.equal(rows[0].props.frame.height, 20);
  assert.equal(rows[3].props.frame.height, 12);
  assert.equal(2 * content.props.padding + rows[0].props.frame.height
    + rows[1].props.children[0].props.frame.maxHeight + rows[2].props.children[0].props.frame.maxHeight
    + rows[3].props.frame.height + 3 * content.props.spacing, 157);
});
// ENG 引擎状态: same host contracts as ReferenceStyle, own row budget.
const engineStash = (over = {}) => ({ t: new Date(2026, 10, 28, 20, 24).getTime(), mode: 1, groups: [], nodes: {}, version: '5.1.0',
  speed: { downloadTotal: 5.1 * 1024 ** 2, uploadTotal: 1.4 * 1024 ** 2 },
  engine: { usedMemory: 17.4 * 1024 ** 2, activeConns: 1, dnsCount: 70, appVersion: '5.1.0', os: 'ios', osVersion: '27.2.0' }, ...over });
check('EngineStyle values, labels, version footer and actions', () => {
  const tree = render(jsx(EngineStyle, { ctx: ctxFor(plain, false, engineStash()) }));
  for (const value of ['Stash', '11/28 20:24', '累计下行', '累计上行', '5.1 MB', '1.4 MB', '内存占用', '17.4 MB', '活跃连接', '1', 'DNS 缓存', '70', '运行模式', '分流', '引擎累计 · 重启归零', 'Stash 5.1.0 · iOS 27.2'])
    assert(text(tree, value), 'EngineStyle missing: ' + value);
  assert(!text(tree, '无法连接 Stash HTTP API'), 'Online state must not show the offline notice');
  assert.equal(text(tree, 'Stash').props.foregroundStyle, plain.accent);
  const intents = nodes(tree).filter(n => n.type === 'Button').map(n => n.props.intent);
  assert(intents.some(i => i.name === 'StashPanelRefreshIntent'));
  assert(intents.some(i => i.name === 'StashPanelModeIntent' && i.args.mode === 2));
  assert.equal(mmddhhmm(new Date(2026, 0, 2, 3, 4).getTime()), '01/02 03:04');
  assert.equal(formatEngineFooterVersion(null), 'Stash');
  assert.equal(formatEngineFooterVersion({ version: '3.7.0' }), 'Stash 3.7.0');
  assert.equal(formatEngineFooterVersion({ engine: { appVersion: '5.1.0', os: 'macos', osVersion: '15.1.2' } }), 'Stash 5.1.0 · macOS 15.1.2');
});
check('EngineStyle offline, stale, sample and missing-data states', () => {
  const stale = render(jsx(EngineStyle, { ctx: { ...ctxFor(plain, false, engineStash({ stale: true })), stashErr: '无法连接 Stash，请确认已开启外部控制、地址和端口正确' } }));
  assert(text(stale, '缓存 11/28 20:24')); assert(text(stale, '无法连接 Stash HTTP API'));
  assert.equal(text(stale, '无法连接 Stash HTTP API').props.foregroundStyle, '#FF9500');
  assert(!nodes(stale).some(n => n.type === 'Button' && n.props.intent?.name === 'StashPanelModeIntent'), 'Stale data must not switch mode');
  const denied = render(jsx(EngineStyle, { ctx: { ...ctxFor(plain, false, engineStash({ stale: true })), stashErr: 'Stash 鉴权失败，请检查密钥' } }));
  assert(text(denied, 'Stash 鉴权失败，请检查密钥'));
  assert(text(render(jsx(EngineStyle, { ctx: ctxFor(plain, false, engineStash({ mock: true })) })), '示例 11/28 20:24'));
  const none = render(jsx(EngineStyle, { ctx: ctxFor(plain) }));
  for (const value of ['未连接', '未知', '无法连接 Stash HTTP API', 'Stash']) assert(text(none, value), 'No-data state missing: ' + value);
  assert.equal(nodes(none).filter(n => n.type === 'Text' && n.props.children === '—').length, 5, 'Totals and counters show em dash, never a fake zero');
  assert(!nodes(render(jsx(EngineStyle, { ctx: ctxFor(plain, false, engineStash({ engine: undefined })) }))).some(n => n.type === 'Text' && n.props.children === '0 B'));
});
check('EngineStyle backgrounds, equal flexible columns, frame overloads and 157pt budget', () => {
  for (const look of [DEFAULT_LOOK, { ...DEFAULT_LOOK, mode: 'custom', color: '#102030' }, { ...DEFAULT_LOOK, mode: 'custom', bgType: 'image', image: '/synthetic-image.png', blur: 4, dim: 0.45 }]) for (const inApp of [false, true]) {
    const th = makeTheme(look);
    const ctx = ctxFor(th, inApp, engineStash());
    const before = JSON.stringify(ctx);
    renderedComponents.length = 0;
    const tree = render(jsx(EngineStyle, { ctx }));
    assert.equal(tree.props.background !== undefined, inApp || th.custom, 'Native plain surface belongs to the host');
    if (!inApp && !th.custom) assert(!renderedComponents.includes('Background'));
    assert.equal(JSON.stringify(ctx), before, 'Context must not be mutated');
    const content = tree.props.children;
    assert.equal(content.props.padding, 12); assert.equal(content.props.spacing, 3);
    const rows = content.props.children;
    assert.equal(rows.length, 4);
    for (const [index, count, height, spacing] of [[1, 2, 46, 12], [2, 4, 35, 5]]) {
      assert.equal(rows[index].props.spacing, spacing); assert.equal(rows[index].props.frame?.maxWidth, 'infinity');
      const columns = rows[index].props.children.filter(n => n?.type === 'VStack');
      assert.equal(columns.length, count);
      for (const column of columns) assert.deepEqual(column.props.frame, { minWidth: 0, maxWidth: 'infinity', minHeight: height, maxHeight: height, alignment: 'center' });
    }
    for (const { type, props: { frame } } of nodes(tree).filter(n => n.props.frame !== undefined)) {
      const fixed = ['width', 'height'].some(key => key in frame);
      const flex = ['minWidth', 'maxWidth', 'idealWidth', 'minHeight', 'maxHeight', 'idealHeight'].some(key => key in frame);
      assert(!(fixed && flex), type + ' mixes fixed and flexible frame overloads');
    }
    assert.equal(2 * content.props.padding + rows[0].props.frame.height + rows[1].props.children[0].props.frame.maxHeight
      + rows[2].props.children[0].props.frame.maxHeight + rows[3].props.frame.maxHeight + 3 * content.props.spacing, 157);
  }
  emptyChildren = true;
  try { const tree = render(jsx(EngineStyle, { ctx: ctxFor(plain, false, engineStash()) })); for (const v of ['内存占用', '活跃连接', 'DNS 缓存', '运行模式', '17.4 MB', '70', '分流']) assert(text(tree, v), 'Empty children suppressed: ' + v); }
  finally { emptyChildren = false; }
});
check('EngineStyle is a separate medium style reachable by parameter and aliases', () => {
  for (const param of ['中·引擎状态', '引擎状态', '运行状态', '内核状态', 'ENG']) assert.equal(resolveStyle(param, 'systemMedium').id, 'ENG', param);
  assert.equal(resolveStyle('中·经典面板', 'systemMedium').id, 'REF');
  assert.equal(resolveStyle('引擎状态', 'systemSmall').id !== 'ENG', true, 'Medium-only style must fall back at other sizes');
  assert.equal(paramOf(resolveStyle('引擎状态', 'systemMedium'), 'systemMedium'), '中·引擎状态');
});
if (failures.length) { console.error(`${failures.length} theme checks failed`); process.exitCode = 1; }
else console.log('PASS all offline TSX rendered-tree regressions; native Scripting rasterization not tested');
