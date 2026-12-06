const assert = require('node:assert/strict');
const test = require('node:test');
const { withBrowser } = require('./browser-fixture.cjs');

const groups = ['rerank', 'decision', 'intent', 'routing'];
const dialog = (tab, name) => tab.getByRole('dialog', { name, exact: true });
const button = (scope, name) => scope.getByRole('button', { name });
const snapshot = tab => tab.locator('[data-fixture-field]').evaluateAll(controls =>
  Object.fromEntries(controls.map(control => [control.dataset.fixtureField, control.value])));

// Public control shapes from ST-LoreRouter 92c7e26, ui/{panel,semantic_panel,routing_panel}.js.
// Hybrid shows both model groups in one form; intent rewrite is a third group inside a disclosure.
async function openLore({ tab, origin, stores, open }, { urlPath = '/selected/v1', useGoogleDefault = false, singleKey = false } = {}) {
  const row = {
    id: 'lore-fixture', site: 'Fixture Lore', name: 'Synthetic', source: 'custom', groupIds: [],
    model: 'fixture/model', key: 'fixture-selected', url: useGoogleDefault ? '' : origin + urlPath,
  };
  if (useGoogleDefault) row.source = 'makersuite';
  const catalog = { format: 'st-api-manager-catalog', version: 2, entries: [row], groups: [] };
  stores.set('one', { version: 1, values: { st_api_manager_catalog_v2: JSON.stringify({
    catalog, sync: { revision: null, pending: false },
  }) } });
  await open();
  await button(dialog(tab, 'API 管理器'), '关闭').click();
  await tab.evaluate(singleKey => {
    function field(title, control) {
      return '<label class="lr-field"><span>' + title + '</span>' + control + '</label>';
    }
    function disclosure(title, body) {
      return '<details class="lr-disclosure" open><summary><span>' + title +
        '</span></summary><div class="lr-disclosure-body">' + body + '</div></details>';
    }
    function apiFields(group, placeholder) {
      const key = group === 'decision' && !singleKey
        ? '<textarea class="lr-control" rows="2" placeholder="多个 Key 可用换行或逗号分隔" data-fixture-field="decision.key">fixture-old-a\nfixture-old-b</textarea>'
        : '<input class="lr-control" type="password" autocomplete="new-password" data-fixture-field="' + group + '.key" value="fixture-old-' + group + '">';
      return field('API 地址', '<input class="lr-control" type="url" placeholder="' + placeholder +
        '" data-fixture-field="' + group + '.url" value="https://' + group + '.invalid/v1">') +
        '<div class="lr-grid">' + field('模型 ID', '<input class="lr-control" type="text" data-fixture-field="' +
        group + '.model" value="old-' + group + '">') + field('API Key', key) + '</div>';
    }
    const rerank = '<div class="lr-model-group"><h3>Rerank 重排接口</h3>' + apiFields('rerank', 'https://api.siliconflow.cn/v1') + '</div>';
    const decision = '<div class="lr-model-group"><h3>Decision 情境判断接口</h3>' + apiFields('decision', '留空使用默认 Gemini 入口') + '</div>';
    const intent = disclosure('意图拆解', '<label class="lr-check-label"><input type="checkbox">用聊天模型改写检索词</label>' +
      apiFields('intent', 'OpenAI 兼容地址') + field('推理强度', '<input class="lr-control" data-fixture-field="effort" value="low">'));
    const semantic = disclosure('检索方式与模型', '<form class="lr-form">' +
      field('检索方式', '<select class="lr-control" data-fixture-field="mode"><option value="hybrid">Hybrid · 排序后复核</option></select>') +
      rerank + decision + intent + disclosure('检索上限与阈值', field('请求超时（毫秒）',
        '<input class="lr-control" type="number" value="2500" data-fixture-field="timeout">')) +
      '<div class="lr-actions"><button type="submit">保存检索设置</button></div></form>');
    const routing = disclosure('模型设置', '<form class="lr-form">' + apiFields('routing', 'https://api.example.com/v1') +
      disclosure('提示词与超时', field('系统提示词', '<textarea class="lr-control" data-fixture-field="prompt">fixture-prompt</textarea>')) +
      '<div class="lr-actions"><button type="submit">保存模型设置</button></div></form>');
    const popup = document.createElement('dialog');
    popup.innerHTML = '<div class="lorerouter-popup-content"><div class="loresense-root lr-workspace">' +
      '<section id="lorerouter-view-semantic" class="lr-page" role="tabpanel"><div class="lr-semantic">' + semantic + '</div></section>' +
      '<section id="lorerouter-view-routing" class="lr-page" role="tabpanel" hidden><div class="lr-routing">' + routing + '</div></section></div></div>';
    document.body.append(popup);
    window.loreEvents = [];
    window.loreSaves = [];
    for (const type of ['input', 'change']) popup.addEventListener(type, event => {
      window.loreEvents.push([event.target.dataset.fixtureField, type, event.composed]);
    });
    popup.addEventListener('submit', event => {
      event.preventDefault();
      window.loreSaves.push(Object.fromEntries([...event.target.querySelectorAll('[data-fixture-field]')]
        .map(control => [control.dataset.fixtureField, control.value])));
    });
    popup.showModal();
  }, singleKey);
  return row;
}

for (const mode of ['st', 'tt']) test(mode + ': LoreRouter chooses the clicked model group and leaves other drafts intact', { timeout: 45000 }, () =>
  withBrowser(mode, async fixture => {
    const { tab, assertConnection } = fixture;
    const row = await openLore(fixture);
    const expected = await snapshot(tab);
    const tapOrClick = locator => mode === 'tt' ? locator.tap() : locator.click();
    for (const group of groups) {
      if (group === 'routing') {
        await tab.evaluate(() => {
          document.querySelector('#lorerouter-view-semantic').hidden = true;
          document.querySelector('#lorerouter-view-routing').hidden = false;
        });
        await tab.locator('[data-fixture-field="prompt"]').click();
        assert.equal(await button(tab, '填入 API').count(), 0);
      }
      await tab.evaluate(() => { window.loreEvents = []; });
      // Exercise both native input and multi-key textarea as user entry points.
      const keyFirst = mode === 'tt' ? group === 'rerank' || group === 'decision' : group === 'intent' || group === 'routing';
      await tapOrClick(tab.locator('[data-fixture-field="' + group + (keyFirst ? '.key' : '.url') + '"]'));
      await tapOrClick(button(tab, '填入 API'));
      const picker = dialog(tab, '填入插件 API');
      assert.equal((await picker.innerText()).includes(row.key), false);
      await tapOrClick(button(picker, /填入.*Fixture Lore/));
      await picker.waitFor({ state: 'hidden' });
      for (const kind of ['url', 'key', 'model']) expected[group + '.' + kind] = row[kind];
      if (group === 'decision') expected['decision.url'] = row.url + '/chat/completions';
      assert.deepEqual(await snapshot(tab), expected, group);
      const events = await tab.evaluate(() => window.loreEvents);
      const fields = ['url', 'key', 'model'].map(kind => group + '.' + kind);
      assert.deepEqual(events.map(([field, type]) => field + ':' + type).sort(),
        fields.flatMap(field => [field + ':input', field + ':change']).sort());
      assert.ok(events.every(([, , composed]) => composed));
    }
    assert.deepEqual(await tab.evaluate(() => window.loreSaves), []);
    await button(tab, '保存模型设置').click();
    await tab.evaluate(() => {
      document.querySelector('#lorerouter-view-routing').hidden = true;
      document.querySelector('#lorerouter-view-semantic').hidden = false;
    });
    await button(tab, '保存检索设置').click();
    const saves = await tab.evaluate(() => window.loreSaves);
    assert.equal(saves.length, 2);
    assert.deepEqual({ ...saves[0], ...saves[1] }, expected);
    await assertConnection();
  }, { hasTouch: mode === 'tt', viewport: mode === 'tt' ? { width: 390, height: 844 } : { width: 960, height: 760 } }));

test('LoreRouter rejects a replaced Decision key textarea while the picker is open', { timeout: 30000 }, () =>
  withBrowser('st', async fixture => {
    const { tab, assertConnection } = fixture;
    await openLore(fixture);
    const original = await snapshot(tab);
    await tab.locator('[data-fixture-field="decision.url"]').click();
    await button(tab, '填入 API').click();
    const picker = dialog(tab, '填入插件 API');
    await tab.locator('[data-fixture-field="decision.key"]').evaluate(control => control.replaceWith(control.cloneNode(true)));
    await button(picker, /填入.*Fixture Lore/).click();
    await picker.getByRole('status').filter({ hasText: /变化/ }).waitFor();
    assert.deepEqual(await snapshot(tab), original);
    assert.deepEqual(await tab.evaluate(() => window.loreEvents), []);
    await assertConnection();
  }));

test('LoreRouter respects native and OpenAI-compatible Decision endpoints', { timeout: 45000 }, () =>
  withBrowser('st', async fixture => {
    const { tab, assertConnection } = fixture;
    const cases = [
      [{ urlPath: '/proxy/decisions' }, fixture.origin + '/proxy/decisions'],
      [{ urlPath: '/proxy/systemone' }, fixture.origin + '/proxy/systemone'],
      [{ useGoogleDefault: true }, 'https://generativelanguage.googleapis.com/v1beta/decisions'],
      [{ urlPath: '/v1/chat/completions/', singleKey: true }, fixture.origin + '/v1/chat/completions'],
    ];
    for (const [options, expectedUrl] of cases) {
      const row = await openLore(fixture, options);
      const original = await snapshot(tab);
      await tab.locator('[data-fixture-field="decision.key"]').click();
      await button(tab, '填入 API').click();
      const picker = dialog(tab, '填入插件 API');
      await button(picker, /填入.*Fixture Lore/).click();
      await picker.waitFor({ state: 'hidden' });
      assert.deepEqual(await snapshot(tab), { ...original,
        'decision.url': expectedUrl, 'decision.key': row.key, 'decision.model': row.model });
      await assertConnection();
    }
  }));
