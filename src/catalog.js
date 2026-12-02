// One entry describes one credential and one model. Labels are independent of
// the endpoint, and neither the endpoint nor the credential is an entry ID.
const catalogFormat = 'st-api-manager-catalog';
const makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string';
const labels = value => Array.from(new Set(value.filter(id => isText(id) && id)));
const emptyCatalog = () => ({ format: catalogFormat, version: 2, entries: [], groups: [] });
const formatError = () => new Error('配置文件格式无效，原有配置已保留。');
const credentialScope = row => JSON.stringify([row.site, row.source, row.url, row.key]);
const credentialRef = row => row.credentialId ? 'id:' + row.credentialId : 'key:' + row.key;
const groupIconNames = new Map([
  ['claude', 'Claude'], ['gemini', 'Gemini'], ['deepseek', 'DeepSeek'],
  ['doubao', '豆包'], ['gpt', 'GPT'], ['grok', 'Grok'], ['qwen', 'Qwen千问'],
  ['glm', 'GLM'], ['kimi', 'Kimi'], ['minimax', 'MiniMax'],
]);
const isGroupIcon = value => groupIconNames.has(value);
const entryExtraFields = ['includeBody', 'excludeBody', 'includeHeaders'];

function normalizeEntryExtra(extra) {
  if (!isObject(extra) || entryExtraFields.some(key => Object.hasOwn(extra, key) && !isText(extra[key]))) {
    throw formatError();
  }
  return Object.fromEntries(entryExtraFields.map(key => [key, Object.hasOwn(extra, key) ? extra[key] : '']));
}

function validateCatalog(value) {
  if (!isObject(value) || value.format !== catalogFormat || value.version !== 2 ||
      !Array.isArray(value.entries) || !Array.isArray(value.groups)) throw formatError();
  const groups = new Set();
  for (const group of value.groups) {
    if (!isObject(group) || !isText(group.id) || !group.id || groups.has(group.id) ||
        !isText(group.name) || !group.name.trim()) throw formatError();
    groups.add(group.id);
  }
  const notes = new Map();
  if (Object.hasOwn(value, 'keyNotes') && !Array.isArray(value.keyNotes)) throw formatError();
  for (const note of value.keyNotes ?? []) {
    if (!isObject(note) || !isText(note.id) || !note.id || notes.has(note.id) || !isText(note.note)) throw formatError();
    notes.set(note.id, null);
  }
  const entryIds = new Set();
  let entries = value.entries;
  for (const [index, row] of value.entries.entries()) {
    if (!isObject(row) || !row.id || !isText(row.id) || entryIds.has(row.id) ||
        ![row.site, row.name, row.source, row.url, row.model, row.key].every(isText) ||
        !Array.isArray(row.groupIds) || row.groupIds.some(id => !groups.has(id))) throw formatError();
    if (Object.hasOwn(row, 'modelNote') && !isText(row.modelNote)) throw formatError();
    if (Object.hasOwn(row, 'credentialId')) {
      if (!notes.has(row.credentialId)) throw formatError();
      const scope = credentialScope(row);
      const previous = notes.get(row.credentialId);
      if (previous !== null && previous !== scope) throw formatError();
      notes.set(row.credentialId, scope);
    }
    if (Object.hasOwn(row, 'extra')) {
      const extra = normalizeEntryExtra(row.extra);
      if (entries === value.entries) entries = [...entries];
      entries[index] = { ...row, extra };
    }
    entryIds.add(row.id);
  }
  const normalized = normalizeGroupOrders(entries === value.entries ? value : { ...value, entries });
  if (!value.groups.some(group => Object.hasOwn(group, 'icon') && !isGroupIcon(group.icon))) return normalized;
  return { ...normalized, groups: value.groups.map(group => {
    if (!Object.hasOwn(group, 'icon') || isGroupIcon(group.icon)) return group;
    const { icon, ...rest } = group;
    return rest;
  }) };
}

// Ordering is per label, not part of model or credential record identity.
function normalizeGroupOrders(catalog) {
  if (!Object.hasOwn(catalog, 'groupOrders')) return catalog;
  const allowed = new Map([[null, new Set()], ...catalog.groups.map(group => [group.id, new Set()])]);
  for (const row of catalog.entries) {
    for (const id of row.groupIds.length ? row.groupIds : [null]) allowed.get(id)?.add(row.id);
  }
  const seen = new Set();
  const groupOrders = [];
  for (const order of Array.isArray(catalog.groupOrders) ? catalog.groupOrders : []) {
    if (!isObject(order) || !allowed.has(order.groupId) || seen.has(order.groupId) || !Array.isArray(order.entryIds)) continue;
    seen.add(order.groupId);
    const entryIds = labels(order.entryIds).filter(id => allowed.get(order.groupId).has(id));
    if (entryIds.length) groupOrders.push({ groupId: order.groupId, entryIds });
  }
  return { ...catalog, groupOrders };
}

function rowsInSavedOrder(rows, entryIds) {
  if (!entryIds?.length) return rows;
  const remaining = new Map(rows.map(row => [row.id, row]));
  const ordered = [];
  for (const id of entryIds) {
    const row = remaining.get(id);
    if (row) {
      ordered.push(row);
      remaining.delete(id);
    }
  }
  return [...ordered, ...remaining.values()];
}

function groupedCatalogEntries(catalog) {
  const byGroup = new Map([[null, []], ...catalog.groups.map(group => [group.id, []])]);
  for (const row of catalog.entries) {
    for (const id of new Set(row.groupIds.length ? row.groupIds : [null])) byGroup.get(id)?.push(row);
  }
  for (const { groupId, entryIds } of normalizeGroupOrders(catalog).groupOrders ?? []) {
    byGroup.set(groupId, rowsInSavedOrder(byGroup.get(groupId), entryIds));
  }
  return byGroup;
}

function orderedGroupEntries(catalog, groupId) {
  const rows = catalog.entries.filter(row => groupId === null ? !row.groupIds.length : row.groupIds.includes(groupId));
  const order = normalizeGroupOrders(catalog).groupOrders?.find(order => order.groupId === groupId);
  return rowsInSavedOrder(rows, order?.entryIds);
}

function reorderGroupEntries(catalog, groupId, visibleIds) {
  const rows = orderedGroupEntries(catalog, groupId);
  const allowed = new Set(rows.map(row => row.id));
  const selected = labels(visibleIds).filter(id => allowed.has(id));
  const slots = new Set(selected);
  let index = 0;
  const entryIds = rows.map(row => slots.has(row.id) ? selected[index++] : row.id);
  const groupOrders = (normalizeGroupOrders(catalog).groupOrders ?? []).filter(order => order.groupId !== groupId);
  return { ...catalog, groupOrders: [...groupOrders, { groupId, entryIds }] };
}

function migrateCatalog(configs, categories = []) {
  const catalog = emptyCatalog();
  const rotationPools = new Map();
  if (!Array.isArray(categories)) throw formatError();
  // Keep legacy IDs, colors and order; resolve category names used by older
  // exports. Unknown category references remain usable instead of disappearing.
  for (const category of categories) {
    if (!isObject(category) || !isText(category.name) || !category.name.trim()) throw formatError();
    const id = category.id || makeId();
    catalog.groups.push({ ...category, id });
  }
  const groupId = value => {
    const match = catalog.groups.find(group => group.id === value) ?? catalog.groups.find(group => group.name === value);
    if (match) return match.id;
    catalog.groups.push({ id: value, name: value });
    return value;
  };
  if (isObject(configs) && configs.format === 'grouped-api-configs' && Array.isArray(configs.groups)) {
    configs = configs.groups.flatMap(site => {
      if (!isObject(site) || !isText(site.groupName) || !isText(site.source) ||
          (site.models !== undefined && !Array.isArray(site.models))) throw formatError();
      const { models, ...shared } = site;
      return (models?.length ? models : [{}]).map(model => {
        if (!isObject(model)) throw formatError();
        return { ...shared, ...model };
      });
    });
  }
  if (!Array.isArray(configs)) throw formatError();
  for (const config of configs) {
    if (!isObject(config) || !isText(config.source) || !config.source ||
        (config.apiKeys !== undefined && !Array.isArray(config.apiKeys)) ||
        (config.categoryIds !== undefined && !Array.isArray(config.categoryIds))) throw formatError();
    const site = config.groupName || config.name || config.customUrl || '未命名站点';
    const model = config.customModel ?? '';
    const groupIds = labels(labels([...(config.categoryIds ?? []), config.categoryId]).map(groupId));
    const pool = config.apiKeys?.length ? [...config.apiKeys] : [];
    if (config.apiKey !== undefined && !pool.some(item => item?.key === config.apiKey)) pool.push({ key: config.apiKey });
    let rotationPoolId;
    if (config.enableKeyRotation && pool.length > 1) {
      // Legacy models shared the cursor within a site and its ordered key pool.
      const identity = JSON.stringify([config.groupKey || site, config.source, config.customUrl, pool.map(item => [item?.id, item?.key])]);
      if (!rotationPools.has(identity)) rotationPools.set(identity, makeId());
      rotationPoolId = rotationPools.get(identity);
    }
    for (const [index, credential] of (pool.length ? pool : [{ key: '' }]).entries()) {
      if (!isObject(credential) || !isText(credential.key)) throw formatError();
      const { key, ...keyHistory } = credential;
      const { currentKeyIndex, enableKeyRotation, isActive, lastVerifiedAt, lastVerifiedKeyIndex, lastHealthStatus, lastHealthError } = config;
      catalog.entries.push({
        id: makeId(), site, name: config.name || '', source: config.source,
        url: config.customUrl ?? '', model, key, groupIds, ...(rotationPoolId ? { rotationPoolId } : {}),
        history: { index, poolSize: pool.length, keyHistory, currentKeyIndex, enableKeyRotation, isActive, lastVerifiedAt, lastVerifiedKeyIndex, lastHealthStatus, lastHealthError },
      });
    }
  }
  return validateCatalog(catalog);
}

function readCatalog(value) {
  if (value?.format === catalogFormat) return { catalog: validateCatalog(value), legacy: false };
  if (Array.isArray(value) || value?.format === 'grouped-api-configs') return { catalog: migrateCatalog(value), legacy: true };
  if (!isObject(value) || !(value.configStore || Array.isArray(value.configs))) throw formatError();
  return { catalog: migrateCatalog(value.configStore ?? value.configs, value.categories), legacy: true };
}

// Compare values independently of JSON property order. Signatures stay in
// memory; keys are never embedded in IDs, DOM attributes, or sync metadata.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).filter(key => value[key] !== undefined).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const legacyRecordContent = ({ id, rotationPoolId, credentialId, modelNote, extra, ...value }) => canonical(value);
const conflictContent = ({ id, conflictSourceId, ...value }) => canonical(value);

function mergeCatalogRecords(local, incoming, legacy, compatible, legacyContent = legacyRecordContent) {
  const records = [...local];
  const byId = new Map(local.map(record => [record.id, record]));
  const positions = new Map(local.map((record, index) => [record.id, index]));
  const reservedIds = new Set(incoming.map(record => record.id));
  const ids = new Map();
  for (const record of incoming) {
    const existing = byId.get(record.id);
    let result;
    if (existing && canonical(existing) === canonical(record)) {
      result = existing;
    } else if (existing && compatible && (result = compatible(existing, record))) {
      records[positions.get(record.id)] = result;
    } else if (existing) {
      // Reuse only a copy made for this ID. An independent record can have
      // identical contents, even if it is absent from the imported subset.
      const content = conflictContent(record);
      result = local.find(candidate => !reservedIds.has(candidate.id) &&
        candidate.conflictSourceId === record.id && conflictContent(candidate) === content);
    } else if (legacy) {
      const content = legacyContent(record, record);
      result = local.find(candidate => !reservedIds.has(candidate.id) && legacyContent(candidate, record) === content);
    }
    if (!result) {
      result = existing ? { ...record, id: makeId(), conflictSourceId: record.id } : record;
      records.push(result);
    }
    reservedIds.add(result.id);
    ids.set(record.id, result.id);
  }
  return { records, ids };
}

function mergeEntryMetadata(left, right) {
  if (legacyRecordContent(left) !== legacyRecordContent(right)) return;
  if (Object.hasOwn(left, 'extra') && Object.hasOwn(right, 'extra') && canonical(left.extra) !== canonical(right.extra)) return;
  for (const field of ['rotationPoolId', 'credentialId', 'modelNote']) {
    if (Object.hasOwn(left, field) && Object.hasOwn(right, field) && left[field] !== right[field]) return;
  }
  return { ...left, ...right };
}

function legacyGroupContent({ id, icon, ...group }, incoming) {
  return canonical(incoming.icon === undefined ? group : { ...group, icon });
}

function mergeLegacyGroupIcon(local, incoming) {
  if (incoming.icon === undefined && isGroupIcon(local.icon) &&
      legacyGroupContent(local, incoming) === legacyGroupContent(incoming, incoming)) return local;
}

function scopedKeyNotes(catalog) {
  const scopes = new Map(catalog.entries.filter(row => row.credentialId).map(row => [row.credentialId, credentialScope(row)]));
  return (catalog.keyNotes ?? []).map(note => ({ ...note, scope: scopes.get(note.id) }));
}

function pruneKeyNotes(catalog) {
  if (!catalog.keyNotes) return catalog;
  const referenced = new Set(catalog.entries.map(row => row.credentialId));
  const { keyNotes, ...rest } = catalog;
  const kept = keyNotes.filter(note => referenced.has(note.id));
  return kept.length ? { ...rest, keyNotes: kept } : rest;
}

function mergeCatalogs(local, incoming, legacy = false) {
  const { records: groups, ids: groupIds } = mergeCatalogRecords(local.groups, incoming.groups, legacy,
    legacy ? mergeLegacyGroupIcon : undefined, legacyGroupContent);
  const { records: notes, ids: credentialIds } = mergeCatalogRecords(scopedKeyNotes(local), scopedKeyNotes(incoming));
  const incomingEntries = incoming.entries.map(row => ({
    ...row, groupIds: row.groupIds.map(id => groupIds.get(id)),
    ...(row.credentialId ? { credentialId: credentialIds.get(row.credentialId) } : {}),
  }));
  const { records: entries, ids } = mergeCatalogRecords(local.entries, incomingEntries, legacy, mergeEntryMetadata);
  if (legacy) {
    const existing = new Map(local.entries.map(row => [row.id, row]));
    const incomingPools = new Map();
    const existingPools = new Map();
    for (const row of incomingEntries) {
      if (!row.rotationPoolId) continue;
      const id = ids.get(row.id);
      incomingPools.set(id, row.rotationPoolId);
      const pool = existing.get(id)?.rotationPoolId;
      if (!pool) continue;
      if (!existingPools.has(row.rotationPoolId)) existingPools.set(row.rotationPoolId, new Set());
      existingPools.get(row.rotationPoolId).add(pool);
    }
    for (let index = local.entries.length; index < entries.length; index++) {
      const row = entries[index];
      const matches = existingPools.get(incomingPools.get(row.id));
      if (matches?.size === 1) entries[index] = { ...row, rotationPoolId: matches.values().next().value };
    }
  }
  let merged = { ...local, entries, groups, keyNotes: notes.map(({ scope, ...note }) => note) };
  if (local.groupOrders || incoming.groupOrders) {
    // Local ordering wins; incoming-only rows append in the incoming order.
    // Map both group and entry IDs after conflict copies have been resolved.
    const localGroups = groupedCatalogEntries(local);
    const mergedIds = new Map([null, ...groups.map(group => group.id)].map(groupId =>
      [groupId, (localGroups.get(groupId) ?? []).map(row => row.id)]));
    for (const [sourceId, rows] of groupedCatalogEntries(incoming)) {
      const target = mergedIds.get(sourceId === null ? null : groupIds.get(sourceId));
      for (const row of rows) target.push(ids.get(row.id));
    }
    merged.groupOrders = Array.from(mergedIds, ([groupId, entryIds]) => ({ groupId, entryIds }));
    merged = normalizeGroupOrders(merged);
  }
  return pruneKeyNotes(merged);
}

function recoverLegacyRotation(catalog, configs, categories) {
  const old = migrateCatalog(configs, categories);
  const rowsByContent = new Map();
  for (const row of catalog.entries) {
    const content = legacyRecordContent(row);
    if (!rowsByContent.has(content)) rowsByContent.set(content, []);
    rowsByContent.get(content).push(row);
  }
  const pools = new Map();
  const occurrences = new Map();
  for (const row of old.entries) {
    const content = legacyRecordContent(row);
    occurrences.set(content, (occurrences.get(content) ?? 0) + 1);
    if (!row.rotationPoolId) continue;
    if (!pools.has(row.rotationPoolId)) pools.set(row.rotationPoolId, []);
    pools.get(row.rotationPoolId).push(content);
  }
  const recovered = new Map();
  for (const [poolId, contents] of pools) {
    if (contents.some(content => occurrences.get(content) !== 1 || rowsByContent.get(content)?.length !== 1 ||
        Object.hasOwn(rowsByContent.get(content)[0], 'rotationPoolId'))) continue;
    for (const content of contents) recovered.set(rowsByContent.get(content)[0].id, poolId);
  }
  if (!recovered.size) return catalog;
  return { ...catalog, entries: catalog.entries.map(row => recovered.has(row.id)
    ? { ...row, rotationPoolId: recovered.get(row.id) } : row) };
}

function preservePoolMetadata(local, incoming) {
  const localById = new Map(local.entries.map(row => [row.id, row]));
  const entries = incoming.entries.map(row => {
    const previous = localById.get(row.id);
    if (Object.hasOwn(row, 'rotationPoolId') || !previous || !Object.hasOwn(previous, 'rotationPoolId') ||
        legacyRecordContent(previous) !== legacyRecordContent(row)) return row;
    return { ...row, rotationPoolId: previous.rotationPoolId };
  });
  return { ...incoming, entries };
}

const defaultEndpoints = {
  openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com/v1',
  makersuite: 'https://generativelanguage.googleapis.com/v1beta',
};
function endpointUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请填写完整的 HTTP 或 HTTPS 站点地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('站点地址须为 HTTP 或 HTTPS，密钥请填在单独的密钥栏。');
  }
  return url;
}

function providerTarget({ source, url, key }) {
  const google = source === 'makersuite';
  if (source !== 'custom' && !Object.hasOwn(defaultEndpoints, source)) {
    throw new Error('此来源请手动填写模型名。');
  }
  const target = endpointUrl(url.trim() || defaultEndpoints[source]);
  const base = target.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/, '');
  target.pathname = base || (google ? '/v1beta' : '/v1');
  target.hash = '';
  for (const param of [...target.searchParams.keys()]) {
    if (/^(?:key|api[_-]?key|access_token)$/i.test(param)) {
      throw new Error('请移除 URL 中的密钥参数，改填在 API 密钥栏。');
    }
  }
  target.searchParams.delete('pageToken');
  const headers = key ? (google ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key }) : {};
  return { target, headers, google };
}

async function discoverModels(config, request) {
  const { target, headers, google } = providerTarget(config);
  target.pathname += '/models';
  const models = new Set();
  const pages = new Set();
  let next;
  do {
    if (next) {
      if (pages.has(next)) throw new Error('站点返回了重复的模型分页。');
      pages.add(next);
      target.searchParams.set('pageToken', next);
    }
    let response, data;
    try {
      response = await request(target.href, {
        method: 'GET', headers, credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) data = await response.json();
    } catch {
      throw new Error('无法读取模型列表，请检查站点、密钥或跨域访问，也可以手动填写模型。');
    }
    if (!response.ok) throw new Error('模型列表请求失败（HTTP ' + response.status + '），原有配置已保留。');
    const list = google ? data?.models : (data?.data ?? data?.models);
    if (!Array.isArray(list)) throw new Error('站点没有返回可识别的模型列表。');
    for (const item of list) {
      const name = google ? item?.name : isText(item) ? item : item?.id ?? item?.model ?? item?.name;
      if (isText(name) && name.trim()) models.add(google ? name.replace(/^models\//, '') : name.trim());
    }
    next = google && isText(data.nextPageToken) ? data.nextPageToken : undefined;
  } while (next);
  return [...models].sort();
}

async function sendCatalogTest(config, request) {
  if (!config.key.trim() || !config.model.trim()) throw new Error('请先选定密钥和模型。');
  const { target, headers, google } = providerTarget(config);
  const text = '请仅回复：连接成功。';
  let body;
  if (google) {
    const model = encodeURIComponent(config.model.replace(/^models\//, ''));
    target.pathname += '/models/' + model + ':generateContent';
    body = { contents: [{ role: 'user', parts: [{ text }] }], generationConfig: { maxOutputTokens: 32 } };
  } else {
    target.pathname += '/chat/completions';
    const limit = config.source === 'openai' ? 'max_completion_tokens' : 'max_tokens';
    body = { model: config.model, messages: [{ role: 'user', content: text }], stream: false, [limit]: 32 };
  }
  let response, data;
  try {
    response = await request(target.href, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
    });
    if (response.ok) data = await response.json();
  } catch { throw new Error('测试消息请求失败，请检查站点、密钥或跨域访问。'); }
  if (!response.ok) throw new Error('测试消息失败（HTTP ' + response.status + '）。');
  const content = google ? data?.candidates?.[0]?.content?.parts : data?.choices?.[0]?.message?.content;
  const output = Array.isArray(content) ? content.map(part => part?.text).filter(isText).join('') : content;
  if (!isText(output) || !output.trim()) throw new Error('站点没有返回测试文本。');
  return output;
}

export { groupedCatalogEntries, orderedGroupEntries, reorderGroupEntries, emptyCatalog, readCatalog, migrateCatalog, mergeCatalogs, validateCatalog, discoverModels };
