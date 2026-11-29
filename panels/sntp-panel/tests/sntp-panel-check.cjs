const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const assert = require('assert/strict');

const nodeModulesDir = path.resolve(__dirname, '../../stash-panel/node_modules');
const ts = require(path.join(nodeModulesDir, 'typescript'));
const esbuild = require(path.join(nodeModulesDir, 'esbuild'));

const panelRoot = path.resolve(__dirname, '..');
const srcRoot = path.join(panelRoot, 'src');
const distZip = path.join(panelRoot, 'dist/SNTP_Panel.scripting');

function walkFiles(dir, filter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p, filter));
    else if (!filter || filter(p)) out.push(p);
  }
  return out;
}

function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const entries = new Map();
  let offset = 0;
  // Find End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert(eocd >= 0, 'Invalid zip: EOCD not found');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < totalEntries; i++) {
    assert.equal(buf.readUInt32LE(cdOffset), 0x02014b50, 'Invalid central directory header');
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.slice(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, 'Invalid local file header');
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compData = buf.slice(dataStart, dataStart + compSize);
    const data = method === 0 ? compData : method === 8 ? zlib.inflateRawSync(compData) : null;
    assert(data !== null, `Unsupported zip compression method ${method} for ${name}`);
    entries.set(name, data);
  }
  return entries;
}

async function runTests() {
  // 1. TypeScript 语法校验
  const tsFiles = walkFiles(srcRoot, (p) => /\.tsx?$/.test(p));
  assert(tsFiles.length >= 6, 'Expected TypeScript/TSX source files');
  for (const filename of tsFiles) {
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.Preserve,
        isolatedModules: true,
      },
    });
    const errors = (result.diagnostics || []).filter((x) => x.category === ts.DiagnosticCategory.Error);
    assert.equal(
      errors.length,
      0,
      `${filename}: ${errors.map((x) => ts.flattenDiagnosticMessageText(x.messageText, ' ')).join('\n')}`
    );
  }
  console.log(`PASS syntax: ${tsFiles.length} TypeScript/TSX files`);

  // 2. esbuild 打包解析校验
  const plugin = {
    name: 'host-filesystem',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.path === 'scripting' || args.path.startsWith('scripting/')) {
          return { path: args.path, external: true };
        }
        let p = path.isAbsolute(args.path)
          ? args.path
          : path.resolve(args.importer ? path.dirname(args.importer) : srcRoot, args.path);
        if (!fs.existsSync(p)) {
          if (fs.existsSync(p + '.ts')) p += '.ts';
          else if (fs.existsSync(p + '.tsx')) p += '.tsx';
          else throw new Error('Missing module ' + p);
        }
        return { path: p, namespace: 'host' };
      });
      build.onLoad({ filter: /.*/, namespace: 'host' }, (args) => ({
        contents: fs.readFileSync(args.path, 'utf8'),
        loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts',
        resolveDir: path.dirname(args.path),
      }));
    },
  };
  const built = await esbuild.build({
    entryPoints: ['index.tsx', 'widget.tsx', 'app_intents.tsx'].map((f) => path.join(srcRoot, f)),
    bundle: true,
    write: false,
    outdir: '/tmp/sntp-panel-validation',
    format: 'esm',
    platform: 'neutral',
    jsx: 'automatic',
    jsxImportSource: 'scripting',
    plugins: [plugin],
    logLevel: 'warning',
  });
  assert.equal(built.outputFiles.length, 3);
  console.log('PASS bundle: index.tsx, widget.tsx, app_intents.tsx resolved cleanly');

  // 3. VM 沙箱业务逻辑测试（全程使用占位地址与模拟数据）
  const ENTRY_URL = 'https://panel.example.invalid/baseStr?token=MOCK_TOKEN&flag=surge_panel&sign=MOCK_SIGN_1&ts=1700000000&nonce=MOCK_NONCE_1';
  const SCRIPT_URL_1 = 'https://panel.example.invalid/baseStr?token=MOCK_TOKEN&flag=surge_panel_script&sign=MOCK_SIGN_2&ts=1700000001&nonce=MOCK_NONCE_2';
  const SCRIPT_URL_2 = 'https://panel.example.invalid/baseStr?token=MOCK_TOKEN&flag=surge_panel_script&sign=MOCK_SIGN_2B&ts=1700000101&nonce=MOCK_NONCE_2B';
  const INFO_URL_1 = 'https://panel.example.invalid/baseStr?token=MOCK_TOKEN&flag=surge_panel_info&sign=MOCK_SIGN_3&ts=1700000002&nonce=MOCK_NONCE_3';
  const INFO_URL_2 = 'https://panel.example.invalid/baseStr?token=MOCK_TOKEN&flag=surge_panel_info&sign=MOCK_SIGN_4&ts=1700000102&nonce=MOCK_NONCE_4';
  const GENERIC_SUB_URL = 'https://sub.example.invalid/api/v1/client/subscribe?token=MOCK_SUB_TOKEN';
  const BAD_SIGN_URL = 'https://panel.example.invalid/baseStr?token=MOCK_TOKEN&flag=surge_panel&sign=BAD_SIGN';

  const makePayload = (overrides = {}) =>
    JSON.stringify({
      data: {
        title: '测试订阅面板',
        icon: 'chart.pie.fill',
        color: '#5b6af0',
        display_fields: ['plan_name', 'expired_at', 'remaining_days', 'remaining', 'used', 'total', 'status', 'updated_at'],
        plan_name: '测试套餐 Pro',
        upload: 1024 ** 3,
        download: 19 * 1024 ** 3,
        used: 20 * 1024 ** 3,
        total: 100 * 1024 ** 3,
        remaining: 80 * 1024 ** 3,
        expired_at: 1800000000,
        remaining_days: 30,
        status: 'active',
        updated_at: 1700000000,
        pending_available: true,
        ...overrides,
      },
    });

  const memory = new Map();
  const secrets = new Map();
  const calls = [];
  let mode = 'normal'; // 'normal' | 'expired_once' | 'rate_limit' | 'offline' | 'bad_json'
  let scriptVersion = 1;

  async function mockFetch(url, opts = {}) {
    calls.push({ url, opts });
    if (mode === 'offline') {
      throw new Error(`network failure contacting ${url}`);
    }
    if (url === ENTRY_URL) {
      const targetScript = scriptVersion === 1 ? SCRIPT_URL_1 : SCRIPT_URL_2;
      return {
        ok: true,
        status: 200,
        text: async () => `#!name=Mock\n[Script]\nMock = type=generic, script-path=${targetScript}, timeout=15\n`,
      };
    }
    if (url === SCRIPT_URL_1) {
      return {
        ok: true,
        status: 200,
        text: async () => `(function(){ var config = {"url":"${INFO_URL_1}"}; })();`,
      };
    }
    if (url === SCRIPT_URL_2) {
      return {
        ok: true,
        status: 200,
        text: async () => `(function(){ var config = {"url":"${INFO_URL_2}"}; })();`,
      };
    }
    if (url === INFO_URL_1) {
      if (mode === 'expired_once') {
        mode = 'normal';
        scriptVersion = 2;
        return { ok: false, status: 403, text: async () => 'forbidden' };
      }
      if (mode === 'rate_limit') {
        return { ok: false, status: 429, text: async () => 'too many requests' };
      }
      if (mode === 'bad_json') {
        return { ok: true, status: 200, text: async () => '{"data":{"status":"unknown"}}' };
      }
      return { ok: true, status: 200, text: async () => makePayload() };
    }
    if (url === INFO_URL_2) {
      return { ok: true, status: 200, text: async () => makePayload({ remaining: 75 * 1024 ** 3, used: 25 * 1024 ** 3 }) };
    }
    if (url === GENERIC_SUB_URL) {
      return {
        ok: true,
        status: 206,
        headers: new Map([
          ['subscription-userinfo', 'upload=1073741824; download=2147483648; total=10737418240; expire=1900000000'],
          ['content-disposition', "attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95%E8%AE%A2%E9%98%85.yaml"],
        ]),
        text: async () => 'x',
      };
    }
    if (url === BAD_SIGN_URL) {
      return { ok: true, status: 200, text: async () => '签名验证失败: 签名验证失败' };
    }
    throw new Error(`Unexpected request to ${url}`);
  }

  const context = vm.createContext({
    Storage: {
      get: (k) => (memory.has(k) ? memory.get(k) : null),
      set: (k, v) => { memory.set(k, v); return true; },
      remove: (k) => { memory.delete(k); },
    },
    Keychain: {
      get: (k) => (secrets.has(k) ? secrets.get(k) : null),
      set: (k, v) => { secrets.set(k, v); return true; },
      remove: (k) => { secrets.delete(k); },
    },
    console,
    Date,
    Math,
    URL,
    encodeURIComponent,
    decodeURIComponent,
  });

  const moduleCache = {};
  function loadTs(relName) {
    const full = path.join(srcRoot, `${relName}.ts`);
    if (moduleCache[full]) return moduleCache[full].exports;
    const mod = { exports: {} };
    moduleCache[full] = mod;
    const js = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const fn = vm.runInContext(`(function(require,module,exports){${js}\n})`, context, { filename: full });
    fn(
      (id) => (id === 'scripting' ? { fetch: mockFetch } : loadTs(path.normalize(path.join(path.dirname(relName), id)))),
      mod,
      mod.exports
    );
    return mod.exports;
  }

  const store = loadTs('store');
  const api = loadTs('api');

  // 未配置状态
  const unconfigured = await api.loadSubscription(false);
  assert.equal(unconfigured.data, undefined);
  assert.equal(unconfigured.error, '未配置面板链接');

  // 非法链接拒绝
  assert.throws(() => store.setEntryUrl('ftp://invalid.example'), /http/);

  // 写入入口链接，仅存 Keychain
  store.setEntryUrl(ENTRY_URL);
  assert.equal(store.hasEntryUrl(), true);
  assert.equal(calls.length, 0);

  // 首次三级解析：entry -> script -> info
  const s1 = await api.loadSubscription(true);
  assert.equal(s1.stale, false);
  assert.equal(s1.data.plan_name, '测试套餐 Pro');
  assert.equal(s1.data.remaining, 80 * 1024 ** 3);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].opts.headers['User-Agent'].startsWith('Surge/'), true);
  assert.equal(calls[2].opts.headers.Accept, 'application/json');

  // 缓存命中（非强制刷新，0 次网络请求）
  const beforeCached = calls.length;
  const sCached = await api.loadSubscription(false);
  assert.equal(calls.length, beforeCached);
  assert.equal(sCached.data.remaining, 80 * 1024 ** 3);

  // 强制刷新走 infoUrl 快路径（仅 1 次请求）
  const beforeFast = calls.length;
  const sFast = await api.loadSubscription(true);
  assert.equal(calls.length - beforeFast, 1);
  assert.equal(calls[calls.length - 1].url, INFO_URL_1);
  assert.equal(sFast.data.plan_name, '测试套餐 Pro');

  // 签名过期自动回源重签（INFO_URL_1 403 -> 回源 ENTRY -> SCRIPT_2 -> INFO_URL_2）
  mode = 'expired_once';
  const beforeRefresh = calls.length;
  const sResign = await api.loadSubscription(true);
  assert.equal(calls.length - beforeRefresh, 4);
  assert.equal(sResign.stale, false);
  assert.equal(sResign.data.remaining, 75 * 1024 ** 3);
  assert.equal(store.getInfoUrl(), INFO_URL_2);

  // 二级链接入口（surge_panel_script）与直连入口（surge_panel_info）
  store.setEntryUrl(SCRIPT_URL_1);
  assert.equal(store.getInfoUrl(), '');
  const beforeScriptEntry = calls.length;
  const sScriptEntry = await api.loadSubscription(true);
  assert.equal(calls.length - beforeScriptEntry, 2);
  assert.equal(sScriptEntry.data.remaining, 80 * 1024 ** 3);

  store.setEntryUrl(INFO_URL_2);
  const beforeInfoEntry = calls.length;
  const sInfoEntry = await api.loadSubscription(true);
  assert.equal(calls.length - beforeInfoEntry, 1);
  assert.equal(sInfoEntry.data.remaining, 75 * 1024 ** 3);

  // 429 限流保护：不循环回源重试，保留旧数据并标记 stale
  store.setEntryUrl(ENTRY_URL);
  scriptVersion = 1;
  await api.loadSubscription(true);
  mode = 'rate_limit';
  const before429 = calls.length;
  const s429 = await api.loadSubscription(true);
  assert.equal(calls.length - before429, 1);
  assert.equal(s429.stale, true);
  assert.match(s429.error, /频繁/);
  assert.equal(s429.data.remaining, 80 * 1024 ** 3);

  // 离线异常处理：保留旧数据且绝不泄漏 URL/token
  mode = 'offline';
  const sOffline = await api.loadSubscription(true);
  assert.equal(sOffline.stale, true);
  assert(!sOffline.error.includes('MOCK_TOKEN'));
  assert(!sOffline.error.includes('https://'));
  assert.equal(sOffline.data.remaining, 80 * 1024 ** 3);

  // 校验 Storage 全程没有任何链接、token、sign、nonce
  const storageDump = JSON.stringify([...memory.entries()]);
  assert(!storageDump.includes('MOCK_TOKEN'), 'Storage leaked MOCK_TOKEN');
  assert(!storageDump.includes('MOCK_SIGN'), 'Storage leaked MOCK_SIGN');
  assert(!storageDump.includes('MOCK_NONCE'), 'Storage leaked MOCK_NONCE');
  assert(!storageDump.includes('https://'), 'Storage leaked URL');

  // 校验格式化与外观过滤边界
  assert.equal(store.validateHexColor('bad', '#5b6af0'), '#5b6af0');
  assert.equal(store.validateHexColor('#ABCDEF', '#5b6af0'), '#ABCDEF');
  assert.equal(store.validateIcon('bad icon!', 'chart.pie.fill'), 'chart.pie.fill');
  assert.equal(api.formatBytes(1024 ** 3), '1.00 GB');
  const parsedNull = api.parseSntpPayload(makePayload({ expired_at: null, remaining_days: null, pending_available: false }));
  assert.equal(parsedNull.expired_at, null);
  assert.equal(parsedNull.remaining_days, null);
  assert.equal(parsedNull.pending_available, false);

  // 检验链接清洗（surge:///install-module?url=...、&amp;、引号与前后说明文字）与类型识别
  assert.equal(
    store.normalizeEntryUrl(`  "订阅链接：surge:///install-module?url=${encodeURIComponent(ENTRY_URL.replace(/&/g, '&amp;'))}"  `),
    ENTRY_URL
  );
  assert.equal(store.entryUrlKind(ENTRY_URL), 'Surge 面板模块');
  assert.equal(store.entryUrlKind(SCRIPT_URL_1), '面板脚本链接');
  assert.equal(store.entryUrlKind(INFO_URL_1), '只读信息接口');
  assert.equal(store.entryUrlKind(GENERIC_SUB_URL), '通用订阅链接');

  // 检验带引号 script-path 解析
  assert.equal(
    api.extractScriptUrlFromModule(`[Script]\nM = type=generic, script-path="${SCRIPT_URL_1}", timeout=15`),
    SCRIPT_URL_1
  );

  // 检验通用订阅链接（Subscription-Userinfo + Range: bytes=0-0 + Content-Disposition）
  mode = 'normal';
  store.setEntryUrl(GENERIC_SUB_URL);
  const beforeGeneric = calls.length;
  const sGeneric = await api.loadSubscription(true);
  assert.equal(calls.length - beforeGeneric, 1);
  assert.equal(calls[calls.length - 1].opts.headers.Range, 'bytes=0-0');
  assert.equal(sGeneric.stale, false);
  assert.equal(sGeneric.data.plan_name, '测试订阅');
  assert.equal(sGeneric.data.used, 3 * 1024 ** 3);
  assert.equal(sGeneric.data.remaining, 7 * 1024 ** 3);
  assert.equal(sGeneric.data.total, 10 * 1024 ** 3);
  assert(!JSON.stringify([...memory.entries()]).includes('MOCK_SUB_TOKEN'), 'Storage leaked MOCK_SUB_TOKEN');

  // 检验服务端返回「签名验证失败」时的明确诊断提示
  store.clearCredentials();
  store.setEntryUrl(BAD_SIGN_URL);
  const sBadSign = await api.loadSubscription(true);
  assert.match(sBadSign.error, /签名验证失败/);
  assert(!sBadSign.error.includes('MOCK_TOKEN'));
  assert(!JSON.stringify([...memory.entries()]).includes('BAD_SIGN'), 'Storage leaked BAD_SIGN');

  // 清除凭证
  store.clearCredentials();
  assert.equal(store.hasEntryUrl(), false);
  assert.equal(store.getInfoUrl(), '');
  assert.equal(store.getSnapshot(), null);

  console.log('PASS runtime: multi-hop parsing, generic Subscription-Userinfo, URL normalization, Keychain-only storage, fast-path cache, auto re-sign, 429 guard, offline fallback');

  // 4. 隐私泄露审计与 .scripting 安装包完整性检查
  assert(fs.existsSync(distZip), `Missing package: ${distZip}`);
  const zipEntries = readZipEntries(distZip);
  const expectedFiles = walkFiles(srcRoot).map((f) => path.relative(srcRoot, f).replace(/\\/g, '/')).sort();
  const actualZipFiles = [...zipEntries.keys()].sort();
  assert.deepEqual(actualZipFiles, expectedFiles, '.scripting archive contents must match src/');

  const meta = JSON.parse(zipEntries.get('script.json').toString('utf8'));
  assert.equal(meta.author.name, 'your98k');
  assert.equal(meta.remoteResource, null);
  assert.equal(meta.name, 'SNTP Panel');

  const forbiddenDomain = ['sub1', 'sntp', 'me'].join('.');
  const forbiddenPlan = ['2451', '稳定版'].join('');
  const allTextTargets = [
    ...walkFiles(panelRoot, (p) => /\.(ts|tsx|json|md|cjs)$/.test(p)).map((p) => ({
      label: path.relative(panelRoot, p),
      content: fs.readFileSync(p, 'utf8'),
    })),
    ...[...zipEntries.entries()].map(([name, buf]) => ({
      label: `dist:${name}`,
      content: buf.toString('utf8'),
    })),
  ];

  for (const item of allTextTargets) {
    assert(!item.content.includes(forbiddenDomain), `Privacy leak (domain) in ${item.label}`);
    assert(!item.content.includes(forbiddenPlan), `Privacy leak (plan) in ${item.label}`);
    assert(!/(?:token|sign|nonce)=[0-9a-f]{16,}/i.test(item.content), `Privacy leak (hex credential) in ${item.label}`);
  }
  console.log('PASS privacy & package: zero personal tokens/domain/plan leaks, .scripting matches src/');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
