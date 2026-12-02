const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { url, categories, config, flatConfigs, legacyValues, grouped } = require('./catalog-fixture.cjs');

const plain = value => JSON.parse(JSON.stringify(value));
const root = path.resolve(__dirname, '..');
const namespace = 'st-api-manager';
const accountV1 = 'st_api_manager_sync_v1';
const accountV2 = 'st_api_manager_sync_v2';
const keyV2 = 'st_api_manager_catalog_v2';
let api;
test.before(async () => {
  const source = ['catalog.js', 'storage.js', 'connection.js'].map(file => fs.readFileSync(path.join(root, 'src', file), 'utf8')).join('\n')
    + '\nexport { createCatalogConnection, sendCatalogTest };';
  const context = vm.createContext({ crypto: webcrypto, TextEncoder, URL, AbortSignal });
  const module = new vm.SourceTextModule(source, { context });
  await module.link(() => { throw new Error('Unexpected import'); });
  await module.evaluate();
  api = module.namespace;
});

const modelKeys = catalog => Array.from(catalog.entries, row => [row.model, row.key]);
function harness(mode, { state, legacy = {}, account = new Map() } = {}) {
  let saved = state;
  let writes = 0;
  const fixture = { failRead: false, failWrite: false };
  const context = {
    extensionSettings: state ? { [namespace]: state, sibling: { enabled: true } } : { sibling: { enabled: true } },
    saveSettingsDebounced() { if (fixture.failWrite) throw Error('write blocked'); writes++; },
    accountStorage: { getItem: key => account.get(key) ?? null, setItem: (key, value) => account.set(key, value) },
    get chatCompletionSettings() { throw Error('Must not inspect host settings'); },
    get eventSource() { throw Error('Must not attach to chat events'); },
  };
  const host = mode === 'tt' ? { __TAURITAVERN__: { api: { extension: { store: {
    async tryGetJson(entry) {
      assert.deepEqual(plain(entry), { namespace, key: 'state' });
      if (fixture.failRead) throw Error('read blocked');
      return { found: saved !== undefined, value: saved };
    },
    async setJson({ namespace: ns, key, value }) {
      assert.equal(ns, namespace);
      assert.equal(key, 'state');
      if (fixture.failWrite) throw Error('write blocked');
      writes++;
      saved = plain(value);
    },
  } } } } } : {};
  return Object.assign(fixture, {
    getWrites: () => writes,
    getState: () => mode === 'tt' ? saved : context.extensionSettings[namespace],
    open: () => api.openCatalogStorage(host, context, { getItem: key => legacy[key] ?? null }),
    context, account,
  });
}

test('migrates grouped stores into individual model/key entries without losing history', () => {
  const catalog = api.migrateCatalog(grouped, categories);
  assert.deepEqual(modelKeys(catalog), [
    ['same-model', 'fixture-key-a'], ['same-model', 'fixture-key-b'],
    ['second-model', 'fixture-key-a'], ['second-model', 'fixture-key-b'],
  ]);
  assert.equal(new Set(catalog.entries.map(row => row.id)).size, 4);
  assert.equal(catalog.entries[1].history.keyHistory.successCount, 8);
  assert.equal(catalog.entries[1].history.currentKeyIndex, 1);
  assert.deepEqual(plain(catalog.entries.map(row => row.groupIds)), [['group-a'], ['group-a'], ['group-b'], ['group-b']]);
  assert.deepEqual(plain(catalog.groups), categories);
  assert.ok(catalog.entries[0].rotationPoolId);
  assert.equal(new Set(catalog.entries.map(row => row.rotationPoolId)).size, 1, 'old models share the ordered pool');
});

const extraYaml = {
  includeBody: "vendor:\r\n  flags:\r\n    - 'alpha'\r\n",
  excludeBody: '# preserve leading comment\n- stream_options\n',
  includeHeaders: 'X-Fixture-Label: fixture-test\n',
};
const clearedExtra = { includeBody: '', excludeBody: '', includeHeaders: '' };

test('catalog import keeps raw additional parameter YAML and normalizes the allowed fields', () => {
  const catalog = plain(api.migrateCatalog(grouped, categories));
  catalog.entries[0].extra = { ...extraYaml, unrecognized: { junk: true } };
  catalog.entries[1].extra = { includeHeaders: extraYaml.includeHeaders };
  const imported = plain(api.readCatalog(catalog).catalog);
  assert.deepEqual(imported.entries[0].extra, extraYaml);
  assert.deepEqual(imported.entries[1].extra, { ...clearedExtra, includeHeaders: extraYaml.includeHeaders });
  assert.equal(Object.hasOwn(imported.entries[2], 'extra'), false);
  assert.deepEqual(plain(api.readCatalog(plain(imported)).catalog), imported);
  for (const invalid of [null, [], 5, { includeBody: [] }, { excludeBody: null }, { includeHeaders: 42 }]) {
    catalog.entries[0].extra = invalid;
    assert.throws(() => api.readCatalog(catalog), /格式无效/);
  }
});

test('catalog merge retains additional parameters missing in older rows and keeps explicit clears as conflicts', () => {
  const original = plain(api.migrateCatalog(grouped, categories));
  const withExtra = plain(original);
  const id = withExtra.entries[0].id;
  withExtra.entries[0].extra = extraYaml;
  assert.deepEqual(plain(api.mergeCatalogs(original, withExtra)), withExtra);
  assert.deepEqual(plain(api.mergeCatalogs(withExtra, original)), withExtra);
  const newLegacy = api.readCatalog({ configStore: plain(grouped), categories: plain(categories) });
  const merged = plain(api.mergeCatalogs(withExtra, newLegacy.catalog, newLegacy.legacy));
  assert.deepEqual(merged, withExtra);
  const clearing = plain(original);
  clearing.entries[0].extra = clearedExtra;
  const copies = plain(api.mergeCatalogs(withExtra, clearing));
  assert.deepEqual(copies.entries.find(row => row.id === id).extra, extraYaml);
  const cleared = copies.entries.find(row => row.conflictSourceId === id);
  assert.deepEqual(cleared.extra, clearedExtra);
  assert.equal(copies.entries.length, original.entries.length + 1);
  assert.deepEqual(plain(api.mergeCatalogs(copies, clearing)), copies);
});

for (const mode of ['st', 'tt']) test(mode + ': additional parameter YAML persists and synchronizes per entry', async () => {
  const fixture = harness(mode, { legacy: legacyValues });
  const storage = await fixture.open();
  const [first, second] = storage.catalog.entries;
  const parameterized = { ...first, extra: extraYaml };
  await storage.update(catalog => ({ ...catalog, entries: [parameterized, second] }));
  await storage.push();
  const reopened = await fixture.open();
  assert.deepEqual(plain(reopened.catalog.entries[0].extra), extraYaml);
  assert.equal(Object.hasOwn(reopened.catalog.entries[1], 'extra'), false);
  const account = JSON.parse(fixture.account.get(accountV2));
  assert.deepEqual(account.catalog.entries.map(row => row.extra), [extraYaml, undefined]);
});

test('catalog round trip keeps tag colors and supported icons and ignores an unknown icon', () => {
  const catalog = { ...api.emptyCatalog(), groups: [
    { id: 'a', name: 'Claude 标签', color: '#123456', icon: 'claude' },
    { id: 'b', name: 'Gemini 标签', color: '#345678', icon: 'gemini' },
    { id: 'c', name: '旧标签', color: '#abcdef' },
    { id: 'deepseek', name: 'DeepSeek 标签', color: '#2d217a', icon: 'deepseek' },
    ...[['doubao', '豆包'], ['gpt', 'GPT'], ['grok', 'Grok'], ['qwen', 'Qwen千问'],
      ['glm', 'GLM'], ['kimi', 'Kimi'], ['minimax', 'MiniMax']].map(([icon, name]) =>
      ({ id: icon, name, icon, color: '#896dba' })),
    { id: 'd', name: '外部样式', color: '#fedcba', icon: 'https://invalid.example/icon.svg' },
  ] };
  const imported = api.readCatalog(JSON.parse(JSON.stringify(catalog))).catalog;
  assert.deepEqual(plain(imported.groups), [...catalog.groups.slice(0, -1), { id: 'd', name: '外部样式', color: '#fedcba' }]);
  assert.deepEqual(plain(api.readCatalog(plain(imported)).catalog), plain(imported));
});

test('merging a conflicting tag icon retains both appearances and legacy merges keep the current icon', () => {
  const source = plain(api.migrateCatalog(grouped, categories));
  const local = plain(source);
  local.groups[0].icon = 'claude';
  const incoming = plain(source);
  incoming.groups[0].icon = 'gemini';
  const merged = api.mergeCatalogs(local, incoming);
  const copy = merged.groups.find(group => group.conflictSourceId === local.groups[0].id);
  assert.equal(merged.groups[0].icon, 'claude');
  assert.equal(copy?.icon, 'gemini');
  assert.equal(copy.color, local.groups[0].color);
  assert.ok(merged.entries.some(row => row.groupIds.includes(copy.id)));
  assert.deepEqual(plain(api.mergeCatalogs(merged, incoming)), plain(merged));
  assert.deepEqual(plain(api.mergeCatalogs(local, source, true)), local);
  const oldGroup = { ...source.groups[0], id: 'old-tag-id' };
  const olderImport = { ...api.emptyCatalog(), groups: [oldGroup] };
  assert.deepEqual(plain(api.mergeCatalogs(local, olderImport, true)), local);
});

for (const mode of ['st', 'tt']) {
  test(mode + ' sync chooses a tag icon and preserves colors through upload and reopen', async () => {
    const local = { ...api.emptyCatalog(), groups: [
      { id: 'common', name: '现有标签', color: '#abcdef', icon: 'claude' },
      { id: 'plain', name: '改回色点', color: '#fedcba', icon: 'gemini' },
    ] };
    const incoming = { ...local, groups: [
      { ...local.groups[0], icon: 'deepseek' },
      { id: 'plain', name: '改回色点', color: '#fedcba' },
    ] };
    const account = new Map([[accountV2, JSON.stringify({ revision: 'newer', catalog: incoming })]]);
    const state = { version: 1, values: { [keyV2]: JSON.stringify({ catalog: local, sync: { revision: null, pending: true } }) } };
    const fixture = harness(mode, { state, account });
    const storage = await fixture.open();
    const conflict = await storage.pull();
    assert.equal(conflict.colors.length, 2);
    assert.equal(conflict.colors[0].localIcon, 'claude');
    assert.equal(conflict.colors[0].accountIcon, 'deepseek');
    assert.equal(conflict.colors[1].accountIcon, undefined);
    await conflict.resolve('merge', new Map([['common', 'account'], ['plain', 'account']]));
    assert.deepEqual(plain(storage.catalog.groups), incoming.groups);
    assert.deepEqual(JSON.parse(account.get(accountV2)).catalog.groups, incoming.groups);
    assert.deepEqual(plain((await fixture.open()).catalog.groups), incoming.groups);
  });
}

test('legacy import restores a missing credential to its existing pool without absorbing independent keys', () => {
  const local = api.migrateCatalog(grouped, categories);
  const dropped = { ...local, entries: local.entries.filter((_, index) => index !== 1) };
  const other = api.migrateCatalog([config('fixture-independent')], categories);
  const withIndependent = api.mergeCatalogs(dropped, other);
  const restored = api.mergeCatalogs(withIndependent, api.migrateCatalog(grouped, categories), true);
  const restoredKey = restored.entries.find(row => row.key === 'fixture-key-b' && row.model === 'same-model');
  assert.equal(restoredKey.rotationPoolId, local.entries[0].rotationPoolId);
  assert.equal(restored.entries.find(row => row.key === 'fixture-independent').rotationPoolId, undefined);
  assert.deepEqual(plain(api.mergeCatalogs(restored, api.migrateCatalog(grouped, categories), true)), plain(restored));
});

test('old flat and export formats preserve same URL/model with different keys and group memberships', () => {
  const first = config('fixture-key-a', '第一组');
  const second = { ...config('fixture-key-b', 'group-b'), apiKeys: [], apiKey: 'fixture-key-b' };
  const { catalog, legacy } = api.readCatalog({ version: '1.0', configs: [first, second], categories });
  assert.equal(legacy, true);
  assert.deepEqual(modelKeys(catalog), [['same-model', 'fixture-key-a'], ['same-model', 'fixture-key-b']]);
  assert.equal(catalog.entries[0].groupIds[0], 'group-a');
  assert.equal(catalog.entries[1].groupIds[0], 'group-b');
  const exported = api.readCatalog(plain(catalog));
  assert.equal(exported.legacy, false);
  assert.deepEqual(plain(exported.catalog), plain(catalog));
});

test('unassigned and empty-model entries survive, as do repeated historical rows', () => {
  const repeated = { ...config('fixture-key-a', 'orphan-label'), customModel: '' };
  const left = api.migrateCatalog([repeated, repeated]);
  const right = api.migrateCatalog([repeated, repeated]);
  assert.equal(left.entries[0].model, '');
  assert.equal(left.groups[0].name, 'orphan-label');
  assert.equal(api.mergeCatalogs(left, right, true).entries.length, 2);
  assert.notEqual(left.entries[0].id, left.entries[1].id);
});

test('importing conflicting IDs keeps both credentials and repeats do not create extra copies', () => {
  const original = api.migrateCatalog([flatConfigs[0]], categories);
  const changed = plain(original);
  changed.entries[0].key = 'fixture-replacement';
  changed.groups[0].name = '重新命名的分组';
  const merged = api.mergeCatalogs(original, changed);
  assert.deepEqual(modelKeys(merged), [['same-model', 'fixture-key-a'], ['same-model', 'fixture-replacement']]);
  assert.notEqual(merged.entries[0].groupIds[0], merged.entries[1].groupIds[0]);
  assert.equal(api.mergeCatalogs(merged, changed).entries.length, 2);
  assert.equal(api.mergeCatalogs(merged, changed).groups.length, 3);

  // A conflicting row cannot consume a matching row that also has its own
  // identity in the same import.
  const distinct = plain(original);
  distinct.entries.push({ ...distinct.entries[0], id: 'separate', key: 'fixture-replacement' });
  const update = plain(distinct);
  update.entries[0].key = 'fixture-replacement';
  const kept = api.mergeCatalogs(distinct, update);
  assert.equal(kept.entries.length, 3);
  assert.equal(kept.entries.filter(row => row.key === 'fixture-replacement').length, 2);
  assert.equal(api.mergeCatalogs(kept, update).entries.length, 3);
});

function subsetConflict(withGroups = true) {
  const groups = withGroups ? [{ id: 'A', name: '原分组' }, { id: 'B', name: '同名分组' }] : [];
  const row = (id, key) => ({
    id, site: 'fixture-site', name: '', source: 'custom', url, model: 'same-model', key,
    groupIds: withGroups ? [id] : [],
  });
  const local = {
    ...api.emptyCatalog(), groups,
    entries: [row('A', 'fixture-key-x'), row('B', 'fixture-key-y')],
  };
  const incoming = {
    ...local,
    groups: withGroups ? [{ ...groups[1], id: 'A' }] : [],
    entries: [row('A', 'fixture-key-y')],
  };
  return { local, incoming };
}

test('a subset import keeps the conflicting version separate from an identical independent entry', () => {
  const { local, incoming } = subsetConflict(false);
  const merged = api.mergeCatalogs(local, incoming);
  assert.deepEqual(plain(merged.entries.slice(0, 2)), local.entries);
  assert.deepEqual(modelKeys(merged), [
    ['same-model', 'fixture-key-x'], ['same-model', 'fixture-key-y'], ['same-model', 'fixture-key-y'],
  ]);
  assert.equal(new Set(merged.entries.map(row => row.id)).size, 3);
  assert.deepEqual(plain(api.mergeCatalogs(merged, incoming)), plain(merged));
});

test('a subset import retains the conflicting group and its membership across export and reimport', () => {
  const { local, incoming } = subsetConflict();
  const merged = api.mergeCatalogs(local, incoming);
  assert.deepEqual(plain(merged.groups.slice(0, 2)), local.groups);
  assert.equal(merged.groups.length, 3);
  const groupCopy = merged.groups[2];
  assert.equal(groupCopy.name, '同名分组');
  assert.notEqual(groupCopy.id, 'B');
  assert.equal(merged.entries[1].groupIds[0], 'B');
  assert.equal(merged.entries[2].groupIds[0], groupCopy.id);
  const { catalog: exported } = api.readCatalog(plain(merged));
  assert.deepEqual(plain(api.mergeCatalogs(local, exported)), plain(merged));
  assert.deepEqual(plain(api.mergeCatalogs(exported, incoming)), plain(merged));
});

for (const mode of ['st', 'tt']) {
  test(mode + ' preserves independent key and model notes through legacy imports and account choices', async () => {
    const older = plain(api.migrateCatalog(grouped, categories));
    const local = {
      ...older,
      keyNotes: [{ id: 'credential-a', note: 'CCMAX' }, { id: 'credential-b', note: '备用' }],
      entries: older.entries.map(row => ({
        ...row, credentialId: row.key === 'fixture-key-a' ? 'credential-a' : 'credential-b',
        modelNote: row.model === 'same-model' ? row.key === 'fixture-key-a' ? '0.5/次' : '0.2/次' : '',
      })),
    };
    const incoming = plain(local);
    incoming.keyNotes[0].note = '';
    incoming.entries[0].modelNote = '账户模型备注';
    const account = new Map([[accountV2, JSON.stringify({ catalog: incoming, revision: 'notes-remote' })]]);
    const fixture = harness(mode, { account });
    let storage = await fixture.open();
    await storage.update(() => local);
    await storage.update(catalog => api.mergeCatalogs(catalog, older));
    await storage.update(catalog => api.mergeCatalogs(catalog, api.migrateCatalog(grouped, categories), true));
    storage = await fixture.open();
    assert.deepEqual(plain(storage.catalog), local);
    const conflict = await storage.pull();
    assert.deepEqual(plain(storage.catalog), local, 'dismissing the conflict leaves notes intact');
    await conflict.resolve('merge');
    const merged = plain(storage.catalog);
    assert.equal(merged.entries.length, 6);
    assert.equal(merged.keyNotes.length, 3);
    const copies = merged.entries.filter(row => row.conflictSourceId);
    assert.equal(new Set(copies.map(row => row.credentialId)).size, 1);
    assert.notEqual(copies[0].credentialId, 'credential-a');
    assert.equal(merged.keyNotes.find(note => note.id === copies[0].credentialId).note, '');
    assert.equal(copies[0].modelNote, '账户模型备注');
    assert.deepEqual(merged.entries.slice(0, 4), local.entries);
    assert.deepEqual(plain(api.mergeCatalogs(merged, incoming)), merged);
    assert.deepEqual(JSON.parse(account.get(accountV2)).catalog, merged);
    const peer = await harness(mode === 'tt' ? 'st' : 'tt', { account }).open();
    await peer.pull();
    assert.deepEqual(plain(peer.catalog), merged);

    account.set(accountV2, JSON.stringify({ catalog: incoming, revision: 'notes-replace' }));
    await (await storage.pull()).resolve('account');
    assert.deepEqual(plain(storage.catalog), incoming);
    await storage.update(() => local);
    account.set(accountV2, JSON.stringify({ catalog: incoming, revision: 'notes-overwrite' }));
    await (await storage.push()).resolve('local');
    assert.deepEqual(JSON.parse(account.get(accountV2)).catalog, local);
    assert.equal(storage.catalog.entries[0].name, older.entries[0].name);
    assert.deepEqual(plain(storage.catalog.entries[0].history), older.entries[0].history);
  });

  test(mode + ' ignores both legacy and previously applied rotation pools on generation', async () => {
    const catalog = api.migrateCatalog(grouped, categories);
    const modelRows = catalog.entries.filter(row => row.model === 'same-model');
    const [first] = modelRows;
    const previous = {
      appliedRowId: first.id,
      active: { rowId: first.id, poolId: first.rotationPoolId, site: first.site,
        source: first.source, url: first.url, model: first.model,
        keys: modelRows.map(row => ({ rowId: row.id, id: 'native-' + row.history.index })) },
      cursors: { [first.rotationPoolId]: 1 },
    };
    const calls = [];
    const listeners = [];
    const host = {
      document: {}, crypto: webcrypto,
      ...(mode === 'tt' ? { __TAURITAVERN__: {} } : {}),
      async fetch(path) { calls.push(path); },
    };
    const context = { eventTypes: { CHAT_COMPLETION_SETTINGS_READY: 'ready' },
      eventSource: { makeFirst(name, callback) { listeners.push(callback); } } };
    for (const connectionState of [{}, previous]) {
      const manager = api.createCatalogConnection(host, context, {
        catalog, connectionState,
        async setConnectionState() { calls.push('persist'); },
      });
      assert.equal(manager.activeRowId(), connectionState.appliedRowId);
      await assert.rejects(manager.apply({ ...first, model: '' }), /没有模型/);
      const payload = { chat_completion_source: 'custom', custom_url: url, model: 'same-model', secret_id: 'untouched' };
      for (const listener of listeners) await listener(payload);
      assert.equal(payload.secret_id, 'untouched');
    }
    assert.deepEqual(listeners, []);
    assert.deepEqual(calls, []);
  });

  test(mode + ' recovers an intact legacy pool and keeps it through an older account snapshot', async () => {
    const original = api.migrateCatalog(grouped, categories);
    const oldCatalog = {
      ...plain(original), entries: plain(original.entries).map(({ rotationPoolId, ...row }) => row),
    };
    const values = {
      api_configs_manager: JSON.stringify(grouped), api_configs_categories: JSON.stringify(categories),
      [keyV2]: JSON.stringify({ catalog: oldCatalog, sync: { pending: false, revision: 'previous' } }),
    };
    const account = new Map([[accountV2, JSON.stringify({ catalog: oldCatalog, revision: 'remote-old' })]]);
    const fixture = harness(mode, { account, state: { version: 1, values } });
    const storage = await fixture.open();
    const before = plain(storage.catalog);
    assert.ok(before.entries[0].rotationPoolId);
    assert.equal(new Set(before.entries.map(row => row.rotationPoolId)).size, 1);
    await storage.pull();
    assert.deepEqual(plain(storage.catalog), before);
    await storage.push();
    assert.deepEqual(JSON.parse(account.get(accountV2)).catalog, before);
    account.set(accountV2, JSON.stringify({ catalog: oldCatalog, revision: 'republished-by-old-client' }));
    await storage.pull();
    assert.deepEqual(plain(storage.catalog), before, 'a clean client retains unchanged rows’ verified pool metadata');
    assert.deepEqual(plain((await fixture.open()).catalog), before);
  });

  test(mode + ' retains subset conflict IDs and memberships across pull, upload and restart', async () => {
    const { local, incoming } = subsetConflict();
    const setRemote = (account, revision) => account.set(accountV2, JSON.stringify({ revision, catalog: incoming }));
    const account = new Map();
    setRemote(account, 'initial-subset');
    const fixture = harness(mode, { account });
    let storage = await fixture.open();
    await storage.update(() => local);
    await (await storage.pull()).resolve('merge');
    const merged = plain(storage.catalog);
    assert.equal(merged.entries.length, 3);
    assert.equal(merged.groups.length, 3);
    assert.equal(merged.entries[2].groupIds[0], merged.groups[2].id);
    assert.deepEqual(merged.entries.slice(0, 2), local.entries);

    storage = await fixture.open();
    await storage.pull();
    assert.deepEqual(plain(storage.catalog), merged);
    setRemote(account, 'republished-subset');
    await (await storage.pull()).resolve('merge');
    assert.deepEqual(plain(storage.catalog), merged);
    assert.deepEqual(JSON.parse(account.get(accountV2)).catalog, merged);

    const peer = await harness(mode === 'st' ? 'tt' : 'st', { account }).open();
    await peer.pull();
    assert.deepEqual(plain(peer.catalog), merged);
    await peer.push();
    await storage.pull();
    assert.deepEqual(plain(storage.catalog), merged);
  });

  test(mode + ' only replaces the chosen side and rejects a stale conflict choice', async () => {
    const { local, incoming } = subsetConflict();
    const account = new Map([[accountV2, JSON.stringify({ catalog: incoming, revision: 'remote-1' })]]);
    const fixture = harness(mode, { account });
    const storage = await fixture.open();
    await storage.update(() => local);
    const localBefore = plain(fixture.getState());
    const remoteBefore = account.get(accountV2);
    const cancelled = await storage.pull();
    assert.equal(typeof cancelled.resolve, 'function');
    assert.deepEqual(plain(fixture.getState()), localBefore);
    assert.equal(account.get(accountV2), remoteBefore);
    const remoteNewer = JSON.stringify({ catalog: incoming, revision: 'remote-2' });
    account.set(accountV2, remoteNewer);
    await assert.rejects(cancelled.resolve('local'), /重新同步/);
    await assert.rejects(cancelled.resolve('merge'), /重新同步/);
    assert.deepEqual(plain(fixture.getState()), localBefore);
    assert.equal(account.get(accountV2), remoteNewer);
    await (await storage.pull()).resolve('account');
    assert.deepEqual(plain(storage.catalog), incoming);
    assert.equal(account.get(accountV2), remoteNewer);
    await storage.update(() => local);
    const unchangedRevision = await storage.pull();
    assert.equal(typeof unchangedRevision.resolve, 'function', 'pull still offers the account version after local edits');
    assert.equal(account.get(accountV2), remoteNewer);
    account.set(accountV2, JSON.stringify({ catalog: incoming, revision: 'remote-3' }));
    await (await storage.push()).resolve('local');
    assert.deepEqual(plain(storage.catalog), local);
    assert.deepEqual(JSON.parse(account.get(accountV2)).catalog, local);
    assert.equal(await storage.pull(), '已读取此账户版本。');
  });

  test(mode + ' migrates once, saves edits by ID, and restarts with both credentials', async () => {
    const browserLegacy = { ...legacyValues, api_configs_manager: '[]' };
    const fixture = harness(mode, { state: { version: 1, values: legacyValues }, legacy: browserLegacy });
    const storage = await fixture.open();
    const [first, second] = storage.catalog.entries;
    assert.equal(fixture.getWrites(), 1);
    await storage.update(catalog => ({
      ...catalog, entries: catalog.entries.map(row => row.id === first.id ? { ...row, key: 'fixture-edited', groupIds: ['group-b'] } : row),
    }));
    const reopened = await fixture.open();
    assert.deepEqual(modelKeys(reopened.catalog), [['same-model', 'fixture-edited'], ['same-model', 'fixture-key-b']]);
    assert.equal(reopened.catalog.entries[0].id, first.id);
    assert.deepEqual(plain(reopened.catalog.entries[1]), plain(second));
    assert.equal(reopened.catalog.entries[0].groupIds[0], 'group-b');
    const { [keyV2]: v2, ...untouched } = fixture.getState().values;
    assert.ok(v2);
    assert.deepEqual(untouched, legacyValues);
    assert.equal(browserLegacy.api_configs_manager, '[]');
    assert.equal(fixture.getWrites(), 2);
  });

  test(mode + ' uses browser data only when absent and failed writes do not replace the live catalog', async () => {
    const fixture = harness(mode, { legacy: legacyValues });
    const storage = await fixture.open();
    const before = plain(fixture.getState());
    fixture.failWrite = true;
    await assert.rejects(storage.update(() => api.emptyCatalog()), /保存失败/);
    assert.deepEqual(plain(fixture.getState()), before);
    assert.equal(storage.catalog.entries.length, 2);
    fixture.failWrite = false;
    await storage.setGroupCollapsed('group-a', true);
    assert.deepEqual(JSON.parse(fixture.getState().values[keyV2]), JSON.parse(before.values[keyV2]));
    await storage.update(catalog => ({ ...catalog, entries: catalog.entries.slice(1) }));
    await storage.setThemePreferences({ followHost: false, manual: 'dark' });
    assert.deepEqual(modelKeys((await fixture.open()).catalog), [['same-model', 'fixture-key-b']]);
  });

  test(mode + ' rejects corrupt saved or imported data without replacing it', async () => {
    const corrupt = { version: 1, values: { api_configs_manager: '{"unexpected":true}' } };
    const fixture = harness(mode, { state: corrupt });
    await assert.rejects(fixture.open(), /格式无效/);
    assert.equal(fixture.getWrites(), 0);
    assert.deepEqual(fixture.getState(), corrupt);
    assert.throws(() => api.readCatalog({ configs: [...flatConfigs, {}], categories }), /格式无效/);
  });
}

test('TT storage read error cannot fall back to browser or overwrite saved state', async () => {
  const fixture = harness('tt', { legacy: legacyValues });
  fixture.failRead = true;
  await assert.rejects(fixture.open(), /read blocked/);
  assert.equal(fixture.getWrites(), 0);
});

test('account pull imports old credentials; ST and TT exchange both entries, stable IDs, edits and removals', async () => {
  const legacy = JSON.stringify({ version: 1, revision: 'legacy', configs: [flatConfigs[1]], categories });
  const account = new Map([[accountV1, legacy]]);
  const first = await harness('st', { legacy: { ...legacyValues, api_configs_manager: JSON.stringify([flatConfigs[0]]) }, account }).open();
  await (await first.push()).resolve('merge');
  const ids = Array.from(first.catalog.entries, row => row.id);
  assert.equal(account.get(accountV1), legacy);
  assert.equal(JSON.parse(account.get(accountV2)).catalog.entries.length, 2);
  const second = await harness('tt', { account }).open();
  await second.pull();
  assert.deepEqual(Array.from(second.catalog.entries, row => row.id), ids);
  await second.update(catalog => ({
    ...catalog, entries: catalog.entries.map(row => row.id === ids[0] ? { ...row, model: 'edited-model' } : row),
  }));
  await second.push();
  await (await first.pull()).resolve('account');
  assert.deepEqual(modelKeys(first.catalog), [['edited-model', 'fixture-key-a'], ['same-model', 'fixture-key-b']]);
  assert.deepEqual(Array.from(first.catalog.entries, row => row.id), ids);
  await second.update(catalog => ({ ...catalog, entries: catalog.entries.slice(1) }));
  await second.push();
  await (await first.pull()).resolve('account');
  assert.deepEqual(modelKeys(first.catalog), [['same-model', 'fixture-key-b']]);
});

test('diverged account edits can be merged without silently overwriting either key', async () => {
  const account = new Map();
  const first = await harness('st', { legacy: legacyValues, account }).open();
  const second = await harness('tt', { account }).open();
  await first.push();
  await second.pull();
  for (const [storage, key] of [[first, 'fixture-edit-st'], [second, 'fixture-edit-tt']]) {
    await storage.update(catalog => ({
      ...catalog, entries: [{ ...catalog.entries[0], key }, ...catalog.entries.slice(1)],
    }));
  }
  await first.push();
  await (await second.push()).resolve('merge');
  await (await first.pull()).resolve('account');
  assert.deepEqual(Array.from(first.catalog.entries, row => row.key).sort(), ['fixture-edit-st', 'fixture-edit-tt', 'fixture-key-b']);
});

test('model discovery queries the chosen URL and credential only, and preserves failures', async () => {
  const calls = [];
  const request = async (href, options) => {
    calls.push([href, options]);
    if (options.headers.Authorization === 'Bearer fixture-key-a') return Response.json({ data: [{ id: 'model-for-a' }] });
    if (options.headers.Authorization === 'Bearer fixture-key-b') return Response.json({ data: [{ id: 'model-for-b' }] });
    return new Response('', { status: 401 });
  };
  const first = { source: 'custom', url: url + '/chat/completions', key: 'fixture-key-a', model: 'keep-me' };
  assert.deepEqual(plain(await api.discoverModels(first, request)), ['model-for-a']);
  assert.deepEqual(plain(await api.discoverModels({ ...first, key: 'fixture-key-b' }, request)), ['model-for-b']);
  await assert.rejects(api.discoverModels({ ...first, key: 'wrong-key' }, request), /401/);
  assert.equal(first.model, 'keep-me');
  assert.equal(calls.length, 3);
  for (const [href, opts] of calls) {
    assert.equal(href, url + '/models');
    assert.equal(opts.method, 'GET');
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.redirect, 'error');
  }
  await assert.rejects(api.discoverModels({ ...first, url: url + '?api_key=wrong' }, request), /密钥参数/);
  assert.equal(calls.length, 3);
});

test('Google model pagination keeps the selected credential and OpenAI/DeepSeek use their own endpoints', async () => {
  const google = 'https://generativelanguage.googleapis.com/v1beta/models';
  const calls = [];
  const request = async (url, { headers }) => {
    calls.push([url, headers]);
    if (url === google) return Response.json({ models: [{ name: 'models/gemini-a' }], nextPageToken: 'page-2' });
    if (url.startsWith(google)) return Response.json({ models: [{ name: 'models/gemini-b' }] });
    return Response.json({ data: [{ id: 'example' }] });
  };
  const key = 'fixture-key';
  assert.deepEqual(plain(await api.discoverModels({ source: 'makersuite', url: '', key }, request)), ['gemini-a', 'gemini-b']);
  await api.discoverModels({ source: 'openai', url: '', key }, request);
  await api.discoverModels({ source: 'deepseek', url: '', key }, request);
  assert.deepEqual(plain(calls), [
    [google, { 'x-goog-api-key': key }], [google + '?pageToken=page-2', { 'x-goog-api-key': key }],
    ['https://api.openai.com/v1/models', { Authorization: 'Bearer ' + key }],
    ['https://api.deepseek.com/v1/models', { Authorization: 'Bearer ' + key }],
  ]);
});

test('test messages use only the selected provider, credential and model without host API calls', async () => {
  const calls = [];
  const request = async (href, options) => {
    calls.push({ href, options, body: JSON.parse(options.body) });
    return href.includes('generateContent') ? Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })
      : Response.json({ choices: [{ message: { content: 'ok' } }] });
  };
  for (const [source, endpoint] of [
    ['custom', url + '/models'], ['openai', ''], ['deepseek', ''], ['makersuite', ''],
  ]) {
    assert.equal(await api.sendCatalogTest({ source, url: endpoint, key: 'fixture-' + source, model: 'sample' }, request), 'ok');
  }
  assert.deepEqual(calls.map(call => call.href), [
    url + '/chat/completions', 'https://api.openai.com/v1/chat/completions', 'https://api.deepseek.com/v1/chat/completions',
    'https://generativelanguage.googleapis.com/v1beta/models/sample:generateContent',
  ]);
  assert.deepEqual(calls.slice(0, 3).map(call => call.options.headers.Authorization), [
    'Bearer fixture-custom', 'Bearer fixture-openai', 'Bearer fixture-deepseek',
  ]);
  assert.equal(calls[3].options.headers['x-goog-api-key'], 'fixture-makersuite');
  assert.ok(calls.every(call => call.options.method === 'POST' && call.options.credentials === 'omit' && call.options.redirect === 'error'));
  assert.ok(calls.slice(0, 3).every(call => call.body.model === 'sample'));
  await assert.rejects(api.sendCatalogTest({ source: 'custom', url, key: '', model: 'sample' }, request), /选定密钥和模型/);
  assert.equal(calls.length, 4);
});
