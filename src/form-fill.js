function mountCatalogFormFill(host, showPicker) {
  const doc = host.document;
  const realm = doc.defaultView ?? host;
  const Input = realm.HTMLInputElement;
  const setValue = Input?.prototype && Object.getOwnPropertyDescriptor(Input.prototype, 'value')?.set;
  const TextArea = realm.HTMLTextAreaElement;
  const setTextAreaValue = TextArea?.prototype && Object.getOwnPropertyDescriptor(TextArea.prototype, 'value')?.set;
  if (!setValue) return;
  const ownUI = '.st-api-manager, .catalog-form-fill-trigger, #st-api-manager-extension-button';
  const excluded = ownUI + ', .tt-mcp-add-form, #openai_settings, #rm_api_block, #send_form, #chat, #send_textarea, '
    + '#api_settings, #api_connections, #extensions_url, #extensions_api_key, #custom_api_url_text, '
    + '#api_key_custom, #api_key_openai, #api_key_deepseek, #api_key_makersuite, [inert], [aria-hidden="true"]';
  const myriadKnotsVectorScope = 'details#qqj-settings-vector-api.qqj-vector-api-settings';
  const loreModelGroup = '.lr-semantic form.lr-form > .lr-model-group';
  const loreDisclosure = '.lr-semantic form.lr-form > details.lr-disclosure';
  const loreRoutingForm = '.lr-routing form.lr-form';
  const oracleDirect = '#so-window #so-direct-fields';
  const oracleDraft = '#so-window .so-set-connnew[data-so-conn-only="profile"]';
  const oracleScope = oracleDirect + ', ' + oracleDraft;
  const loreKeyArea = loreModelGroup + ' > .lr-grid > label.lr-field > textarea.lr-control';
  const scopeSelector = 'form, fieldset, dialog, [role="form"], [role="dialog"], .popup, .inline-drawer-content, '
    + '[data-extension], [data-extension-id], [data-extension-name], [data-plugin], [data-plugin-id], [data-plugin-name], '
    + [myriadKnotsVectorScope, loreModelGroup, loreDisclosure, oracleScope].join(', ');
  const fieldLabels = { url: 'API 地址', key: 'API Key', model: '模型名', includeBody: '附加参数', excludeBody: '排除参数' };
  const extraKinds = ['includeBody', 'excludeBody'];
  const watchedRoots = new WeakSet();
  let current;

  function accessibleLabel(element, labelText = node => node.textContent.trim()) {
    const labeledBy = (element?.getAttribute?.('aria-labelledby') ?? '').trim().split(/\s+/).filter(Boolean);
    const root = element?.getRootNode();
    return element?.getAttribute?.('aria-label')?.trim() ||
      labeledBy.map(id => root?.getElementById?.(id)).filter(Boolean).map(labelText).filter(Boolean).join(' ');
  }

  function scopeTitle(scope) {
    if (scope?.matches?.(oracleScope)) return scope.matches(oracleDirect)
      ? '故事神谕 · 直连'
      : '故事神谕 · 新建连接存档';
    if (scope?.matches?.(myriadKnotsVectorScope)) return '千千结 · 向量配置';
    if (scope?.matches?.(loreModelGroup + ', ' + loreDisclosure)) {
      const title = scope.querySelector(':scope > h3, :scope > summary > span')?.textContent.trim();
      return title ? 'LoreRouter · ' + title : 'LoreRouter';
    }
    if (scope?.matches?.(loreRoutingForm)) return 'LoreRouter · 规则路由';
    return accessibleLabel(scope) || accessibleLabel(scope?.closest?.('dialog, [role="dialog"]'));
  }

  function insideExcluded(input) {
    for (let node = input; node; node = node.getRootNode().host) {
      if (node.closest(excluded)) return true;
    }
    return false;
  }

  function metadataWords(value) {
    return value.slice(0, 200).replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function fieldKind(input) {
    const keyArea = setTextAreaValue && input instanceof TextArea && input.matches(loreKeyArea);
    if ((!keyArea && (!(input instanceof Input) || !['text', 'url', 'password'].includes(input.type))) ||
      input.ownerDocument !== doc || !input.isConnected || input.matches(':disabled') || input.readOnly ||
      insideExcluded(input) || !visible(input)) return undefined;
    // The Decision key is a textarea inside a label. Read only its separate caption.
    if (keyArea) return input.previousElementSibling?.matches('span') &&
      input.previousElementSibling.textContent.trim() === 'API Key' ? 'key' : undefined;

    const oracle = input.closest(oracleScope);
    if (oracle) {
      const expectedPrefix = oracle.matches(oracleDirect) ? 'so-' : 'so-conn-new-';
      if (input.id === expectedPrefix + 'endpoint' && ['url', 'text'].includes(input.type)) return 'url';
      if (input.id === expectedPrefix + 'apikey' && input.type === 'password') return 'key';
      return undefined;
    }

    const labelRoot = input.getRootNode();
    const labelledBy = (input.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/)
      .map(id => labelRoot.getElementById?.(id)?.textContent);
    // Classification uses field metadata only. An existing value, especially a key, is never read.
    const label = [...input.labels ?? []].map(element => element.textContent);
    const hints = [input.getAttribute('aria-label'), ...labelledBy, ...label,
      input.getAttribute('placeholder'), input.name, input.id]
      .filter(Boolean).map(metadataWords);
    const autocomplete = input.autocomplete.toLowerCase().split(/\s+/);
    if (autocomplete.some(value => ['username', 'current-password', 'one-time-code'].includes(value)) ||
      hints.some(text => /\b(?:login|sign in)\b|登录(?:密码|口令)/.test(text))) return undefined;

    const apiKey = input.type !== 'url' && hints.some(text => /\b(?:api\s*(?:key|token|secret)|(?:llm|openai|claude|gemini|deepseek|anthropic)\s+(?:key|token))\b|(?:api|接口|中转)\s*(?:密钥|秘钥|令牌)/.test(text));
    const apiUrl = input.type !== 'password' && hints.some(text =>
      /\b(?:base\s*(?:url|uri)|(?:api|llm|openai|proxy)\s*(?:base\s*)?(?:url|uri|endpoint|address)|(?:api\s+)?endpoint\s+(?:url|uri|address))\b|(?:api|接口|中转|代理|反代|模型)\s*(?:地址|端点|链接|url|网址)/.test(text));
    if (apiKey && apiUrl) return undefined;
    if (apiKey) return autocomplete.includes('new-password') ? 'guarded-key' : 'key';
    if (apiUrl) return 'url';
    // Myriad Knots labels its vector endpoint URL but renders a plain text input.
    if (input.type === 'text' && hints.includes('url') &&
      input.matches(myriadKnotsVectorScope + ' > .settings-sub-body > label.settings-field > input.settings-input')) return 'url';
    if (input.type === 'url' && hints.includes('url')) return 'plain-url';
    if (input.type === 'password' && hints.some(text => /^(?:key|密钥|秘钥)$/.test(text))) return 'plain-key';
    return undefined;
  }

  function scopeOf(input) {
    const root = input.getRootNode();
    return input.closest(scopeSelector) ?? (root.host ? root : null);
  }

  const scopeParent = (input, scope) => (scope?.host ?? scope ?? input).parentNode;

  function scopedFields(input, scope) {
    const kind = fieldKind(input);
    if (!kind) return [];
    if (!scope) return kind === 'url' || kind === 'key' ? [{ input, kind }] : [];
    const candidates = [...scope.querySelectorAll(scope.matches?.(loreModelGroup) ? 'input, textarea.lr-control' : 'input')]
      .filter(field => scopeOf(field) === scope && field.form === input.form)
      .map(field => ({ input: field, kind: fieldKind(field) })).filter(field => field.kind);
    const namedApi = /\bapi\b/i.test(scopeTitle(scope));
    const strongUrl = candidates.some(field => field.kind === 'url');
    const strongKey = candidates.some(field => field.kind === 'key' || field.kind === 'guarded-key');
    const knownUrl = strongUrl || ((strongKey || namedApi) && candidates.some(field => field.kind === 'plain-url'));
    const eligible = candidates.flatMap(field => {
      if (field.kind === 'url' || field.kind === 'key') return [field];
      if (field.kind === 'plain-url') return strongKey || namedApi ? [{ ...field, kind: 'url' }] : [];
      if (field.kind === 'plain-key') return strongUrl || (namedApi && knownUrl) ? [{ ...field, kind: 'key' }] : [];
      return knownUrl ? [{ ...field, kind: 'key' }] : [];
    });
    const focused = eligible.find(field => field.input === input);
    if (!focused) return [];
    const partner = eligible.find(field => field.kind !== focused.kind);
    if (!partner) return [focused];
    return eligible.length === 2 ? [focused, partner] : null;
  }

  function visible(field) {
    return field.getClientRects().length > 0 &&
      field.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false &&
      realm.getComputedStyle(field).visibility === 'visible';
  }

  function adjacentCaption(node, field, scope) {
    if (!node || scopeOf(node) !== scope || !node.matches('label, span, div, p, small, strong, legend') ||
      (node.matches('label[for]') && node.control !== field) ||
      node.querySelector('input, textarea, select, button')) return '';
    const caption = node.textContent.trim();
    return caption.length <= 60 ? caption : '';
  }

  function scopedModel(scope, form, fields) {
    if (!scope || fields.length !== 2) return undefined;
    const candidates = [...scope.querySelectorAll('input')].filter(field => {
      if (field.type !== 'text' || field.matches(':disabled') || field.readOnly || insideExcluded(field) ||
        scopeOf(field) !== scope || field.form !== form || fields.some(({ input }) => input === field) ||
        !visible(field)) return false;

      if (scope.matches?.(oracleScope)) return field.id === (scope.matches(oracleDirect) ? 'so-model' : 'so-conn-new-model');

      const captions = [accessibleLabel(field, controlLabelText), ...[...field.labels ?? []].map(controlLabelText),
        adjacentCaption(field.previousElementSibling, field, scope),
        adjacentCaption(field.parentElement?.previousElementSibling, field, scope),
        field.name, field.id, field.placeholder];
      return captions.filter(Boolean).map(metadataWords).some(label =>
        /^(?:(?:(?:api editor|api|ai) )?model(?: id| name)?|模型(?: ?id|名称|名)?)$/u.test(label));
    });
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function controlLabelText(label) {
    // An implicit label may wrap a textarea, including its old default text.
    const walker = doc.createTreeWalker(label, realm.NodeFilter.SHOW_TEXT);
    const fragments = [];
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.parentElement?.closest('textarea, input, select, button')) fragments.push(text.nodeValue);
    }
    return fragments.join(' ').trim();
  }

  function extraFieldType(field, scope) {
    if (!(field instanceof TextArea) || field.ownerDocument !== doc || !field.isConnected ||
      field.matches(':disabled') || field.readOnly || insideExcluded(field)) return undefined;
    const adjacent = [field.previousElementSibling, field.parentElement?.previousElementSibling]
      .map(node => adjacentCaption(node, field, scope));
    const own = [accessibleLabel(field, controlLabelText), ...[...field.labels ?? []].map(controlLabelText)];
    const captions = [...own, ...adjacent].filter(Boolean).map(label => label.toLowerCase()
      .replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')'));
    const types = [
      { kind: 'includeBody', yaml: false, labels: ['附加参数(json)'] },
      { kind: 'excludeBody', yaml: false, labels: ['排除参数', '剔除参数', '剔除参数(换行或逗号分隔)'] },
      { kind: 'includeBody', yaml: true, labels: ['包括主体参数', '包含主体参数', '包括主体参数(yaml对象)', '包含主体参数(yaml对象)'] },
      { kind: 'excludeBody', yaml: true, labels: ['排除主体参数', '排除主体参数(yaml数组)'] },
    ];
    const matched = types.filter(type => type.labels.some(label => captions.includes(label)));
    if (matched.length !== 1) return undefined;
    const { kind, yaml } = matched[0];
    const type = { input: field, kind, yaml };
    const hidden = field.closest('[hidden]');
    const knownAdvancedBody = hidden?.matches('.api-editor-advanced-body[hidden]') &&
      scope?.matches?.('form.api-editor-form') && hidden.closest('form') === scope;
    const collapsed = field.closest('details:not([open])');
    if (hidden && !knownAdvancedBody) return undefined;
    if (collapsed && scopeOf(collapsed) !== scope) return undefined;
    if (!hidden && !collapsed) return visible(field) ? type : undefined;

    // Advanced options can be closed while the surrounding form is active.
    // Do not treat arbitrary hidden or disabled fields as fill targets.
    for (let node = field; node; node = node.parentElement ?? node.getRootNode().host) {
      const css = realm.getComputedStyle(node);
      if ((node.hidden && node !== hidden) || (css.display === 'none' && node !== hidden) ||
          css.visibility !== 'visible' || css.opacity === '0' || css.contentVisibility === 'hidden') return undefined;
    }
    let outer = hidden?.parentElement ?? collapsed;
    if (collapsed?.contains(outer)) outer = collapsed;
    return outer && visible(outer) ? type : undefined;
  }

  function scopedExtras(scope, form, fields) {
    const result = new Map();
    if (!scope || fields.length !== 2 || !setTextAreaValue) return result;
    const duplicates = new Set();
    for (const field of scope.querySelectorAll('textarea')) {
      if (scopeOf(field) !== scope || field.form !== form) continue;
      const type = extraFieldType(field, scope);
      if (!type || duplicates.has(type.kind)) continue;
      if (result.has(type.kind)) {
        duplicates.add(type.kind);
        result.delete(type.kind);
      } else result.set(type.kind, type);
    }
    return result;
  }

  function loreDecisionUrl(url, row) {
    const path = url.pathname.replace(/\/+$/, '');
    // LoreRouter chooses the chat protocol only for a complete chat/completions URL.
    // Keep dedicated Decision and SystemOne endpoints in their native protocols.
    if (/\/(?:decisions|systemone)$/i.test(path) || /^subq-/i.test(row.model)) return url.href;
    const google = row.source === 'makersuite' || url.hostname === 'generativelanguage.googleapis.com';
    if (google && (!path || /\/v1(?:beta|alpha)?$/i.test(path))) {
      url.pathname = (path || '/v1beta') + '/decisions';
    } else if (!path || /\/v\d+(?:\.\d+)?(?:\/openai)?$|\/openai$|\/chat\/completions$/i.test(path)) {
      if (url.search || url.hash) throw new Error('LoreRouter 的 Decision 对话接口需要不带查询参数或片段的地址。');
      url.pathname = /\/chat\/completions$/i.test(path) ? path : (path || '/v1') + '/chat/completions';
    }
    return url.href;
  }

  async function fill(input, scope, parent, form, fields, modelTarget, extraTargets, row) {
    const sameTarget = field => field.isConnected && scopeOf(field) === scope &&
      field.form === form && scopeParent(input, scope) === parent;
    const verifyCredentialTargets = () => {
      const actual = scopedFields(input, scope);
      if (!sameTarget(input) || !actual ||
        actual.length !== fields.length || actual.some((field, index) =>
          field.input !== fields[index].input || field.kind !== fields[index].kind)) {
        throw new Error('插件输入框已变化，请关闭后重新选择。');
      }
    };
    verifyCredentialTargets();

    const decision = scope?.matches?.(loreModelGroup) &&
      /^Decision\b/i.test(scope.querySelector(':scope > h3')?.textContent.trim());
    const assignments = fields.map(field => {
      let value;
      if (field.kind === 'url') {
        value = row.url.trim() || (Object.hasOwn(defaultEndpoints, row.source) ? defaultEndpoints[row.source] : '');
        const url = endpointUrl(value);
        if ([...url.searchParams.keys()].some(param => /^(?:key|api[_-]?(?:key|token)|access[_-]?token|token|password|secret)$/i.test(param))) {
          throw new Error('请把 URL 中的密钥参数移到 API 密钥栏。');
        }
        if (decision) value = loreDecisionUrl(url, row);
      } else {
        value = row.key;
        if (!value.trim() || /[\r\n]/.test(value)) throw new Error('请选择有有效 API Key 的配置。');
        if (field.input instanceof TextArea && /[,;]/.test(value)) {
          throw new Error('LoreRouter 会拆分含有逗号或分号的密钥，请选择单个 API Key。');
        }
      }
      return { ...field, value, setter: field.input instanceof TextArea ? setTextAreaValue : setValue };
    });
    if (row.extra && extraTargets.size) {
      const extraFields = extraKinds.filter(kind => extraTargets.has(kind));
      const yamlFields = extraFields.filter(kind => extraTargets.get(kind).yaml);
      const values = await formatEntryExtraForPlugin(host, row.extra, extraFields, yamlFields);
      verifyCredentialTargets();
      const currentExtras = scopedExtras(scope, form, fields);
      for (const kind of extraFields) {
        if (!Object.hasOwn(values, kind)) continue;
        const original = extraTargets.get(kind);
        const present = currentExtras.get(kind);
        if (present?.input !== original.input || present.yaml !== original.yaml || !sameTarget(original.input)) {
          throw new Error('插件高级参数输入框已变化，请关闭后重新选择。');
        }
        assignments.push({ input: original.input, kind, value: values[kind], setter: setTextAreaValue });
      }
    }
    if (modelTarget && row.model.trim()) {
      if (scopedModel(scope, form, fields) !== modelTarget || !sameTarget(modelTarget)) {
        throw new Error('插件模型输入框已变化，请关闭后重新选择。');
      }
      assignments.push({ input: modelTarget, kind: 'model', value: row.model, setter: setValue });
    }
    for (const assignment of assignments) {
      if (assignment.input.maxLength >= 0 && assignment.value.length > assignment.input.maxLength) {
        throw new Error(fieldLabels[assignment.kind] + '超出插件输入框允许的长度。');
      }
    }

    // Apply all values before notifying listeners that may redraw the extension form.
    for (const { input: field, value, setter } of assignments) setter.call(field, value);
    for (const assignment of assignments) {
      for (const type of ['input', 'change']) {
        if (!sameTarget(assignment.input)) throw new Error('插件已刷新输入框，请检查填写结果。');
        assignment.input.dispatchEvent(new realm.Event(type, { bubbles: true, composed: true }));
      }
    }
    const labels = assignments.map(field => fieldLabels[field.kind]).join('、');
    return '已填入' + labels + '。';
  }

  function activateField(event) {
    const path = event.composedPath();
    for (const root of path) {
      if (!root?.host || root.nodeType !== 11 || watchedRoots.has(root)) continue;
      watchedRoots.add(root);
      // Focus changes within one shadow root may be invisible outside it.
      root.addEventListener('focusin', activateField, true);
    }
    if (path.some(node => node.matches?.(ownUI))) return;
    const input = path.find(node => node instanceof Input || node instanceof TextArea);
    if (event.type === 'click' && !input) return;
    const kind = fieldKind(input);
    if (current?.input === input && current?.button.isConnected && kind) return;
    current?.button.remove();
    current = undefined;
    if (!kind || (kind !== 'url' && kind !== 'key' && scopedFields(input, scopeOf(input))?.length === 0)) return;

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'menu_button catalog-form-fill-trigger';
    button.textContent = '填入 API';
    if (input.getRootNode().host) {
      // Tavern's button stylesheet does not reach another extension's shadow root.
      Object.assign(button.style, {
        display: 'inline-flex', alignItems: 'center', alignSelf: 'start', justifySelf: 'start',
        marginBlock: '4px', minHeight: '32px', padding: '3px 9px', borderRadius: '6px',
        font: 'inherit', cursor: 'pointer', color: 'var(--SmartThemeBodyColor, ButtonText)',
        background: 'var(--SmartThemeBlurTintColor, ButtonFace)',
        border: '1px solid var(--SmartThemeBorderColor, currentColor)',
      });
    }
    const anchor = input.closest('label') ?? input;
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const scope = scopeOf(input);
      const parent = scopeParent(input, scope);
      const form = input.form;
      const fields = scopedFields(input, scope);
      if (button.previousElementSibling !== anchor || fields?.length === 0) {
        button.remove();
        return;
      }
      button.focus({ preventScroll: true });
      if (!fields) {
        showPicker({
          fields: [],
          warning: '同一表单中有多组 API 地址或密钥，无法确认配对。请打开只包含一组配置的设置区后重试。',
        });
        return;
      }
      const scopeLabel = scopeTitle(scope).slice(0, 80);
      const modelTarget = scopedModel(scope, form, fields);
      const extraTargets = scopedExtras(scope, form, fields);
      showPicker({
        fields: fields.map(({ kind }) => ({ kind, label: fieldLabels[kind] })),
        modelField: Boolean(modelTarget),
        extraFields: extraKinds.filter(kind => extraTargets.has(kind)),
        scopeLabel,
        fill: row => fill(input, scope, parent, form, fields, modelTarget, extraTargets, row),
        afterFill: scope?.matches?.([myriadKnotsVectorScope, loreModelGroup, loreDisclosure, loreRoutingForm, oracleScope].join(', ')) ? () => {
          // Removing the injected row on the next focus can move Save during a tap.
          button.remove();
          if (current?.button === button) current = undefined;
          if (scope.matches(myriadKnotsVectorScope)) {
            const save = scope.querySelector(':scope > .settings-sub-body > .qqj-vector-actions > button');
            if (save?.textContent.trim() === '保存') save.focus();
          } else if (!scope.matches(oracleScope)) form?.querySelector(':scope > .lr-actions > button[type="submit"]')?.focus({ preventScroll: true });
        } : undefined,
      });
    });
    anchor.after(button);
    current = { input, button };
  }
  doc.addEventListener('focusin', activateField, true);
  doc.addEventListener('click', activateField, true);
}
