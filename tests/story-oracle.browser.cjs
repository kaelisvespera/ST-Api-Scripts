const assert = require('node:assert/strict');
const test = require('node:test');
const { withBrowser } = require('./browser-fixture.cjs');

// Connection controls in Story Oracle 2.5.2 (28fef3a).
for (const mode of ['st', 'tt']) test(mode + ': Story Oracle fills only the active connection', { timeout: 45000 }, () =>
  withBrowser(mode, async ({ tab, origin, stores, open, assertConnection }) => {
    const row = {
      id: 'oracle-fixture', site: 'Fixture Oracle', name: 'Synthetic', source: 'custom',
      groupIds: [], model: 'fixture/model', key: 'fixture-key', url: origin + '/oracle/v1',
    };
    const catalog = { format: 'st-api-manager-catalog', version: 2, entries: [row], groups: [] };
    stores.set('one', { version: 1, values: { st_api_manager_catalog_v2: JSON.stringify({
      catalog, sync: { revision: null, pending: false },
    }) } });
    await open();
    await tab.getByRole('dialog', { name: 'API \u7ba1\u7406\u5668', exact: true })
      .getByRole('button', { name: '\u5173\u95ed' }).click();
    await tab.evaluate(() => {
      const scope = document.createElement('div');
      scope.id = 'so-window';
      function fields(prefix) {
        return '<label class="so-field"><span>\u7aef\u70b9 URL</span><input id="' + prefix + 'endpoint" type="text" placeholder="https://your-proxy.com/v1"></label>' +
          '<label class="so-field"><span>API \u5bc6\u94a5</span><input id="' + prefix + 'apikey" type="password" placeholder="sk-..."></label>' +
          '<label class="so-field"><span>\u6a21\u578b</span><div class="so-model-row"><input id="' + prefix + 'model" type="text"></div></label>';
      }
      scope.innerHTML = '<select id="so-mode"><option value="direct">Direct</option><option value="profile">Profile</option></select>' +
        '<div id="so-direct-fields">' + fields('so-') + '<input id="so-raw-url" type="checkbox" checked></div>' +
        '<div class="so-set-connnew" data-so-conn-only="profile" style="display:none">' + fields('so-conn-new-') + '</div>' +
        '<button id="so-conn-preset-save">Save preset</button><input id="other-model" value="unrelated">';
      document.body.append(scope);
      const state = { direct: {}, presets: [], mode: 'direct' };
      window.oracleFixtureState = state;
      scope.querySelector('#so-mode').addEventListener('input', event => {
        state.mode = event.target.value;
        scope.querySelector('#so-direct-fields').style.display = state.mode === 'direct' ? '' : 'none';
        scope.querySelector('.so-set-connnew').style.display = state.mode === 'profile' ? '' : 'none';
      });
      for (const [id, field] of [['endpoint', 'url'], ['apikey', 'key'], ['model', 'model']]) {
        const control = scope.querySelector('#so-' + id);
        control.addEventListener('input', () => { state.direct[field] = control.value.trim(); });
      }
      scope.querySelector('#so-conn-preset-save').onclick = () => {
        state.presets.push(Object.fromEntries([['endpoint', 'url'], ['apikey', 'key'], ['model', 'model']]
          .map(([id, field]) => [field, scope.querySelector('#so-conn-new-' + id).value])));
      };
    });

    const activate = locator => mode === 'tt' ? locator.tap() : locator.click();
    const fill = async (selector, title) => {
      await activate(tab.locator(selector));
      await activate(tab.getByRole('button', { name: '\u586b\u5165 API', exact: true }));
      const picker = tab.getByRole('dialog', { name: '\u586b\u5165\u63d2\u4ef6 API', exact: true });
      assert.ok((await picker.innerText()).includes(title));
      assert.ok(!(await picker.innerText()).includes(row.key));
      await activate(picker.getByRole('button', { name: /\u586b\u5165.*Fixture Oracle/ }));
      await picker.waitFor({ state: 'hidden' });
    };
    const selected = { url: row.url, key: row.key, model: row.model };
    await fill(mode === 'tt' ? '#so-apikey' : '#so-endpoint', '\u76f4\u8fde');
    const state = () => tab.evaluate(() => window.oracleFixtureState);
    assert.deepEqual(await state(), { direct: selected, presets: [], mode: 'direct' });
    assert.equal(await tab.locator('#so-conn-new-apikey').inputValue(), '');
    assert.equal(await tab.locator('#so-raw-url').isChecked(), true);

    await tab.locator('#so-mode').selectOption('profile');
    await fill('#so-conn-new-endpoint', '\u65b0\u5efa\u8fde\u63a5\u5b58\u6863');
    assert.deepEqual(await state(), { direct: selected, presets: [], mode: 'profile' });
    await tab.locator('#so-conn-preset-save').click();
    assert.deepEqual(await state(), { direct: selected, presets: [selected], mode: 'profile' });
    assert.equal(await tab.locator('#other-model').inputValue(), 'unrelated');
    await assertConnection();
  }, { hasTouch: mode === 'tt', viewport: mode === 'tt' ? { width: 390, height: 844 } : { width: 960, height: 760 } }));
