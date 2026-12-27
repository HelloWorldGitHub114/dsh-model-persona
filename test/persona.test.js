import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { apply, normalizeAssetFilename, normalizePersona } from '../lib/index.js'
import { scorePattern, selectBestRule, tokenizeAscii } from '../lib/matcher.js'

const defaults = new URL('../defaults/', import.meta.url)
const builtinRules = JSON.parse(readFileSync(new URL('personas.json', defaults), 'utf8')).rules
const builtinText = id => readFileSync(new URL(`personas/${id}/persona.md`, defaults), 'utf8').trim()
const API = '/api/dsh-model-persona'
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
  0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
])
const TINY_WEBP = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 \x04\x00\x00\x00\x00\x00\x00\x00', 'binary')

function fixture(testContext, configure = () => ({}), services = true, llm = undefined) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-model-persona-'))
  testContext.after(() => rmSync(root, { recursive: true, force: true }))
  const sections = new Map()
  const routes = new Map()
  const commands = new Map()
  const warnings = []
  const disposers = []
  const register = (store, key) => value => {
    store.set(value[key], value)
    return () => store.delete(value[key])
  }
  const ctx = {
    get(key) {
      return {
        dshHomePath: (...parts) => join(root, ...parts),
        connection: services ? { fetch: { register: register(routes, 'path') } } : undefined,
        commands: services ? { register: register(commands, 'name') } : undefined,
        llm,
      }[key]
    },
    effect(registerEffect) { disposers.push(registerEffect()) },
    systemPrompt: { section: register(sections, 'name') },
    logger: { warn(message) { warnings.push(message) } },
  }
  const config = configure(root)
  apply(ctx, config)
  const section = sections.get(config.sectionName ?? 'model-persona')
  const personasDir = config.personasDir ?? join(root, 'personas')

  async function request(path, body, status = 200) {
    const route = routes.get(`${API}${path}`)
    assert.ok(route, `缺少路由 ${path}`)
    const method = path === '/status' || path === '/models' ? 'GET' : 'POST'
    assert.deepEqual(route.methods, [method])
    assert.equal(route.requestBody, 'buffered')
    const response = await route.fetch(new Request(`http://localhost${API}${path}`, {
      method,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }))
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }

  async function requestRaw(path, method = 'GET', body) {
    const basePath = path.split('?')[0]
    const route = routes.get(`${API}${basePath}`)
    assert.ok(route, `缺少路由 ${basePath}`)
    assert.deepEqual(route.methods, [method])
    return route.fetch(new Request(`http://localhost${API}${path}`, {
      method,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    }))
  }

  return {
    root, section, routes, commands, warnings, request, requestRaw, personasDir, rulesPath: join(personasDir, 'rules.json'),
    prompt: model => section.text({ modelSelection: { model } }),
    dispose: () => disposers.reverse().forEach(dispose => dispose()),
  }
}

test('ASCII 分词兼容模型版本、供应商前缀和标点', () => {
  assert.deepEqual(tokenizeAscii('provider'), ['provider'])
  assert.deepEqual(tokenizeAscii('[pro]gpt-6.3astra'), ['pro', 'gpt', '6', '3', 'astra'])
  assert.deepEqual(tokenizeAscii('coding-glm5.4'), ['coding', 'glm', '5', '4'])
  assert.deepEqual(tokenizeAscii('o3-mini'), ['o', '3', 'mini'])
  assert.equal(scorePattern('provider/gpt-6.3astra', 'gpt-6.3-astra').score, 2300)
  assert.equal(scorePattern('【VIP】deepseek_v4', 'deepseek-v4').reason, 'slice')
  assert.equal(scorePattern('【特供】deepseek_v4', 'deepseek-v4').reason, 'exact')
  assert.equal(scorePattern('relay/xdeepseekv4', 'deepseek').reason, 'compact')
  assert.equal(scorePattern('relay/【内测】模型', '【内测】').reason, 'literal')
})

test('版本特化优先于通用规则，跨词命中限制间隔', () => {
  const model = 'provider/gpt-6.2sol'
  const generic = { id: 'gpt', match: ['gpt'], source: 'user' }
  const rules = [
    generic,
    { id: 'gpt-sol', match: ['gpt-sol'] },
    { id: 'gpt-6.2', match: ['gpt-6.2'] },
    { id: 'gpt-6.2-sol', match: ['not-a-model', 'gpt-6.2-sol'] },
  ]
  assert.equal(selectBestRule(model, rules).rule.id, 'gpt-6.2-sol')
  assert.equal(selectBestRule(model, rules).matchedPattern, 'gpt-6.2-sol')
  assert.equal(selectBestRule(model, rules.slice(0, 3)).rule.id, 'gpt-6.2')
  assert.equal(selectBestRule(model, rules.slice(0, 2)).reason, 'ordered')
  assert.equal(scorePattern('claude-opus-5-6', 'claude-5.6').reason, 'ordered')
  assert.equal(scorePattern('gpt-a-b-c-d-e-astra', 'gpt-astra'), null)
  assert.equal(selectBestRule(model, [{ ...generic, source: 'builtin' }, generic]).rule, generic)
  assert.equal(selectBestRule(model, [{ ...generic, enabled: false }]), null)
})

test('模型段优先于供应商段，短别名必须有词边界', () => {
  for (const model of ['【VIP】deepseek_v4', 'relay/deepseek-v4.1-flash', 'claude-relay/deepseek-v4', 'openai/deepseek-v4']) {
    assert.equal(selectBestRule(model, builtinRules).rule.id, 'deepseek')
  }
  assert.equal(selectBestRule('vendor/coding-glm5.4', builtinRules).rule.id, 'glm')
  assert.equal(selectBestRule('openai/o3-mini', builtinRules).matchedPattern, 'o3')
  assert.equal(selectBestRule('openai/o3', builtinRules).reason, 'exact')
  assert.equal(selectBestRule('local/foo3', builtinRules), null)
  assert.equal(selectBestRule('openai/unlisted', builtinRules).reason, 'provider')
  assert.equal(selectBestRule('multi/claude-relay/deepseek-v4', builtinRules).rule.id, 'deepseek')
})

test('直装使用九套包内规则，按会话当前模型切换且不创建配置', async context => {
  const plugin = fixture(context)
  const expected = {
    deepseek: 'deepseek-v4.1-flash', gpt: 'gpt-6.3-astra', gemini: 'google/gemini-3-pro',
    claude: 'claude-opus-5-6', glm: 'glm-5.4', kimi: 'kimi-k3.2-flash',
    qwen: 'qwen4-max', minimax: 'minimax-m4', grok: 'grok-4.7',
  }
  assert.equal(plugin.section.name, 'model-persona')
  assert.equal(plugin.section.order, 0)
  assert.equal(plugin.section.interpolate, false)
  for (const [id, model] of Object.entries(expected)) assert.equal(plugin.prompt(model), builtinText(id))
  assert.equal(plugin.prompt('unknown'), '')
  const status = await plugin.request('/status')
  assert.equal(status.hasUserRulesFile, false)
  assert.equal(status.personasDir, plugin.personasDir)
  assert.equal(status.rules.length, 9)
  for (const rule of status.rules) {
    assert.ok(rule.name && rule.nameEn && rule.match.length)
    assert.equal(rule.enabled, true)
    assert.equal(rule.source, 'builtin')
    assert.equal(rule.personaSource, 'builtin')
    assert.equal(rule.hasBuiltinPersona, true)
    assert.equal(rule.hasUserPersona, false)
  }
  assert.deepEqual(readdirSync(plugin.root), [])
})

test('本步固定模型覆盖实时选择，后者缺失时回退到会话初值和变量', context => {
  const plugin = fixture(context, () => ({ sectionName: 'persona-test', order: 3 }), false)
  const text = plugin.section.text
  let live = 'gpt-6.3-astra'
  const agent = { model: { current: () => ({ model: live }) }, options: { model: 'grok-4.7' } }
  const variables = { model: 'gemini-3-flash' }
  assert.equal(text({ agent, variables, modelSelection: { model: 'deepseek' } }), builtinText('deepseek'))
  assert.equal(text({ agent, variables }), builtinText('gpt'))
  live = 'glm-5.4'
  assert.equal(text({ agent, variables }), builtinText('glm'))
  agent.model.current = () => { throw new Error('model not initialized') }
  assert.equal(text({ agent, variables }), builtinText('grok'))
  assert.equal(text({ variables }), builtinText('gemini'))
  assert.equal(text(), '')
  assert.equal(plugin.section.order, 3)
})

test('同名本地 Markdown 自动覆盖、热更新并在删除后回退（兼容旧版平铺与一键整理）', async context => {
  const plugin = fixture(context)
  const legacyFile = join(plugin.personasDir, 'deepseek.md')
  mkdirSync(plugin.personasDir)
  writeFileSync(legacyFile, '# 旧版平铺私有人设')
  assert.equal(plugin.prompt('deepseek-v4'), '# 旧版平铺私有人设')
  const beforeMigrate = await plugin.request('/status')
  assert.deepEqual(beforeMigrate.legacyPersonas, [{ id: 'deepseek', from: 'deepseek.md', to: 'deepseek/persona.md' }])

  const migrated = await plugin.request('/migrate-layout', {})
  assert.equal(migrated.moved.length, 1)
  assert.equal(migrated.status.legacyPersonas.length, 0)
  assert.equal(existsSync(legacyFile), false)

  const file = join(plugin.personasDir, 'deepseek', 'persona.md')
  assert.equal(existsSync(file), true)
  assert.equal(plugin.prompt('deepseek-v4'), '# 旧版平铺私有人设')
  writeFileSync(file, '# 热更新后的私有人设')
  assert.equal(plugin.prompt('deepseek-v4'), '# 热更新后的私有人设')
  const { match } = await plugin.request('/test', { model: 'deepseek-v4' })
  assert.equal(match.rule.id, 'deepseek')
  assert.equal(match.personaSource, 'user')
  assert.equal(match.content, '# 热更新后的私有人设')
  assert.equal(match.hasBuiltinPersona, true)
  assert.equal(match.hasUserPersona, true)
  rmSync(file)
  assert.equal(plugin.prompt('deepseek-v4'), builtinText('deepseek'))
})

test('外部映射替代默认规则，兼容旧格式与目录设置并热加载规则文件', context => {
  const plugin = fixture(context, root => {
    const mappingFile = join(root, 'mapping.json')
    mkdirSync(join(root, 'private'))
    writeFileSync(mappingFile, JSON.stringify({
      personasDir: 'private',
      rules: [
        { match: 'example-model', persona: 'custom.md' },
        { match: 'second-model', persona: 'custom.md' },
        { match: 'third-model', persona: '中文.md' },
        { match: 'evil', persona: '../outside.md' },
      ],
    }))
    writeFileSync(join(root, 'private', 'custom.md'), '# 外部映射')
    writeFileSync(join(root, 'private', '中文.md'), '# 中文文件名')
    writeFileSync(join(root, 'outside.md'), '目录外文件')
    return { mappingFile, personasDir: join(root, 'private') }
  })
  assert.equal(plugin.prompt('example-model'), '# 外部映射')
  assert.equal(plugin.prompt('second-model'), '# 外部映射')
  assert.equal(plugin.prompt('third-model'), '# 中文文件名')
  assert.equal(plugin.prompt('deepseek'), '')
  assert.equal(plugin.prompt('evil'), '')
  writeFileSync(plugin.rulesPath, JSON.stringify({
    rules: [{ id: 'other', match: 'other-model', persona: 'custom.md' }],
    disabled: ['custom'],
  }))
  assert.equal(plugin.prompt('example-model'), '')
  assert.equal(plugin.prompt('other-model'), '# 外部映射')
  rmSync(plugin.rulesPath)
  assert.equal(plugin.prompt('example-model'), '# 外部映射')
  assert.equal(plugin.prompt('other-model'), '')
})

test('可指定默认映射和正文目录，外部默认层仍保持只读', async context => {
  const plugin = fixture(context, root => {
    const defaultMappingFile = join(root, 'defaults.json')
    const defaultPersonasDir = join(root, 'templates')
    mkdirSync(defaultPersonasDir)
    writeFileSync(join(defaultPersonasDir, 'example.md'), '# 模板')
    writeFileSync(defaultMappingFile, JSON.stringify({ rules: [{ id: 'example', match: 'example', persona: 'example.md' }] }))
    return { defaultMappingFile, defaultPersonasDir, personasDir: root }
  })
  assert.equal(plugin.prompt('example'), '# 模板')
  assert.equal((await plugin.request('/persona/reset', { persona: 'templates/example.md' }, 400)).error, 'unsafe-path')
  assert.equal((await plugin.request('/persona/reset', { persona: 'defaults.json' }, 400)).error, 'unsafe-path')
  assert.equal(plugin.prompt('example'), '# 模板')
})

test('HTTP 保存版本规则、切换开关、恢复规则与重置正文', async context => {
  const plugin = fixture(context)
  const draft = {
    id: 'gpt-6.3-astra', name: 'GPT 6.3 Astra', match: ['gpt-6.3-astra', 'gpt-6.3astra'],
    persona: 'versions/gpt-6.3-astra.md', content: '# 版本专属正文',
  }
  const saved = await plugin.request('/rule/save', draft)
  assert.equal(saved.status.hasUserRulesFile, true)
  assert.equal(saved.status.rules.find(rule => rule.id === draft.id).source, 'custom')
  assert.equal(readFileSync(join(plugin.personasDir, draft.persona), 'utf8'), draft.content)
  const { match } = await plugin.request('/test', { model: 'provider/gpt-6.3astra' })
  assert.equal(match.rule.id, draft.id)
  assert.equal(match.matchedPattern, 'gpt-6.3-astra')
  assert.equal(match.score, 2305)
  assert.equal(match.reason, 'exact')
  assert.equal(match.personaSource, 'user')
  assert.equal(plugin.prompt('provider/gpt-6.3astra'), draft.content)
  const grok = builtinRules.find(rule => rule.id === 'grok')
  await plugin.request('/rule/save', { ...grok, enabled: false })
  assert.equal(plugin.prompt('grok-4'), '')
  assert.equal((await plugin.request('/test', { model: 'grok-4' })).match, null)
  assert.deepEqual(JSON.parse(readFileSync(plugin.rulesPath, 'utf8')).disabled, ['grok'])
  await plugin.request('/rule/delete', { id: 'grok' })
  assert.equal(plugin.prompt('grok-4'), builtinText('grok'))

  const deepseek = builtinRules.find(rule => rule.id === 'deepseek')
  const override = await plugin.request('/rule/save', { ...deepseek, name: '本地规则名', content: '# 本地正文' })
  assert.equal(override.status.rules.find(rule => rule.id === deepseek.id).source, 'override')
  const baseline = await plugin.request('/rule/delete', { id: deepseek.id })
  assert.equal(baseline.status.rules.find(rule => rule.id === deepseek.id).source, 'builtin')
  assert.equal(plugin.prompt('deepseek'), '# 本地正文')
  await plugin.request('/persona/reset', { persona: 'deepseek/persona.md' })
  assert.equal(plugin.prompt('deepseek'), builtinText('deepseek'))

  const deleted = await plugin.request('/rule/delete', { id: draft.id, deleteFile: true })
  assert.equal(deleted.status.hasUserRulesFile, false)
  assert.equal(existsSync(join(plugin.personasDir, draft.persona)), false)
  assert.equal(existsSync(join(plugin.personasDir, 'versions')), false)
  assert.equal(plugin.prompt('provider/gpt-6.3astra'), builtinText('gpt'))
})

test('规则和正文独立保存，冗余覆盖不会留下配置文件', async context => {
  const plugin = fixture(context)
  const deepseek = builtinRules.find(rule => rule.id === 'deepseek')
  const content = readFileSync(new URL('personas/deepseek/persona.md', defaults), 'utf8')
  const unchanged = await plugin.request('/rule/save', { ...deepseek, content })
  assert.equal(unchanged.status.hasUserRulesFile, false)
  assert.deepEqual(readdirSync(plugin.root), [])
  await plugin.request('/rule/save', { ...deepseek, name: '临时改名' })
  assert.ok(existsSync(plugin.rulesPath))
  const restored = await plugin.request('/rule/save', { ...deepseek, content: '# 只存正文' })
  assert.equal(restored.status.hasUserRulesFile, false)
  assert.deepEqual(readdirSync(join(plugin.personasDir, 'deepseek')), ['persona.md'])
  await plugin.request('/persona/reset', { persona: 'deepseek/persona.md' })
  assert.deepEqual(readdirSync(plugin.personasDir), [])
})

test('规则改名保留本地文件，冲突时不更新任何规则', async context => {
  const plugin = fixture(context)
  const draft = { id: 'first', name: 'First', match: 'first', persona: 'custom.md', content: '# 自定义正文', enabled: false }
  await plugin.request('/rule/save', draft)
  const conflict = await plugin.request('/rule/save', { ...draft, id: 'gpt', originalId: 'first' }, 400)
  assert.equal(conflict.error, 'rule-conflict')
  const renamed = await plugin.request('/rule/save', { ...draft, id: 'second', originalId: 'first', match: 'second', enabled: true })
  assert.ok(!renamed.status.rules.some(rule => rule.id === 'first'))
  assert.equal(plugin.prompt('second'), draft.content)
  assert.deepEqual(JSON.parse(readFileSync(plugin.rulesPath, 'utf8')).disabled, [])
  await plugin.request('/rule/delete', { id: 'second' })
  assert.deepEqual(readdirSync(plugin.personasDir), ['custom.md'])
})

test('清除规则 API 与斜杠命令恢复默认并保留用户正文，卸载时注销入口', async context => {
  const plugin = fixture(context)
  const rule = { ...builtinRules.find(rule => rule.id === 'deepseek'), enabled: false, content: '# 保留的私人正文' }
  await plugin.request('/rule/save', rule)
  assert.equal(plugin.prompt('deepseek'), '')
  const reset = await plugin.request('/reset-rules')
  assert.equal(reset.status.hasUserRulesFile, false)
  assert.equal(reset.status.rules.length, 9)
  assert.equal(plugin.prompt('deepseek'), rule.content)
  await plugin.request('/rule/save', rule)
  const command = plugin.commands.get('model-persona-clear')
  assert.equal(command.recordInput, false)
  const result = await command.handler()
  assert.equal(result.kind, 'success')
  assert.match(result.text, /Markdown 人设与参考图文件已保留/)
  assert.equal(plugin.prompt('deepseek'), rule.content)
  assert.deepEqual(readdirSync(join(plugin.personasDir, 'deepseek')), ['persona.md'])
  plugin.dispose()
  assert.equal(plugin.routes.size, 0)
  assert.equal(plugin.commands.size, 0)
})

test('connection 与 commands 在插件启动后异步就绪时仍可完成注册', async context => {
  const sections = new Map()
  const routes = new Map()
  const commands = new Map()
  const waiters = new Map()
  const root = mkdtempSync(join(tmpdir(), 'dsh-model-persona-async-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const register = (store, key) => value => { store.set(value[key], value); return () => store.delete(value[key]) }
  const ctx = {
    get: key => key === 'dshHomePath' ? (...parts) => join(root, ...parts) : undefined,
    inject: ([service], callback) => waiters.set(service, callback),
    effect: fn => fn(),
    systemPrompt: { section: register(sections, 'name') },
  }
  apply(ctx, {})
  assert.ok(sections.has('model-persona'))
  assert.equal(routes.size, 0)
  const conn = { fetch: { register: register(routes, 'path') } }
  const cmds = { register: register(commands, 'name') }
  waiters.get('connection')({ get: k => k === 'connection' ? conn : undefined, effect: fn => fn() })
  waiters.get('commands')({ get: k => k === 'commands' ? cmds : undefined, effect: fn => fn() })
  assert.equal(routes.size, 13)
  assert.ok(commands.has('model-persona-clear'))
  const resp = await routes.get('/api/dsh-model-persona/status').fetch(new Request('http://localhost/api/dsh-model-persona/status'))
  assert.equal(resp.status, 200)
})

test('对非法路径和请求统一返回错误，且不创建目录或修改外部文件', async context => {
  const plugin = fixture(context)
  const outside = join(plugin.root, 'outside.md')
  writeFileSync(outside, '外部文件')
  for (const persona of ['../outside.md', 'nested/../../outside.md', '..\\outside.md', 'C:outside.md',
    '/tmp/outside.md', '\\\\server\\share\\outside.md', 'x\0.md', 'NUL.md', 'rules.json', 'dir. /evil.md']) {
    assert.throws(() => normalizePersona(persona), /invalid-persona/)
    const saved = await plugin.request('/rule/save', { id: 'x', match: 'x', persona, content: '写入失败' }, 400)
    assert.equal(saved.error, 'invalid-persona')
    assert.equal((await plugin.request('/persona/reset', { persona }, 400)).error, 'invalid-persona')
  }
  assert.equal((await plugin.request('/rule/save', { id: 'x', match: [], persona: 'x.md' }, 400)).error, 'bad-request')
  assert.equal((await plugin.request('/test', '{broken', 400)).error, 'bad-request')
  assert.equal((await plugin.request('/rule/delete', { id: 'absent' }, 400)).error, 'unknown-rule')
  assert.equal(readFileSync(outside, 'utf8'), '外部文件')
  assert.deepEqual(readdirSync(plugin.root), ['outside.md'])
})

test('目录联接不可用作正文访问路径，损坏的规则文件可独立清除', async context => {
  const plugin = fixture(context)
  const externalDir = join(plugin.root, 'external')
  mkdirSync(externalDir)
  mkdirSync(plugin.personasDir)
  writeFileSync(join(externalDir, 'secret.md'), '私有目录外文件')
  symlinkSync(externalDir, join(plugin.personasDir, 'link'), 'junction')
  writeFileSync(plugin.rulesPath, JSON.stringify({
    rules: [{ id: 'external', match: 'external', persona: 'link/secret.md' }], disabled: [],
  }))
  assert.equal(plugin.prompt('external'), '')
  assert.equal((await plugin.request('/persona/reset', { persona: 'link/secret.md' }, 400)).error, 'unsafe-path')
  writeFileSync(plugin.rulesPath, '{broken')
  assert.equal(plugin.prompt('gpt-6.3-astra'), builtinText('gpt'))
  assert.equal((await plugin.request('/status')).hasUserRulesFile, true)
  assert.equal((await plugin.request('/reset-rules', {})).status.hasUserRulesFile, false)
  assert.equal(readFileSync(join(externalDir, 'secret.md'), 'utf8'), '私有目录外文件')
})

test('Web bundle 注册中英词典和两个设置入口，复用同一面板', () => {
  let bundle
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(value) { bundle = value } } },
  })
  const client = bundle.factory(moduleName => {
    assert.equal(moduleName, 'react')
    return { createElement: (type, props, ...children) => ({ type, props, children }) }
  })
  assert.equal(bundle.id, 'dsh-model-persona')
  assert.deepEqual([...client.inject], ['slots', 'locale'])
  const dicts = new Map()
  const slots = new Map()
  let lang = 'zh'
  client.apply({
    effect: register => register(),
    locale: {
      register(namespace, key, dict) {
        assert.equal(namespace, 'model-persona')
        dicts.set(key, dict)
      },
      bind: () => key => dicts.get(lang)[key],
      subscribe: () => () => {},
      getSnapshot: () => lang,
    },
    slots: {
      inject: (_name, register) => register(),
      register: (meta, component) => slots.set(meta.name, { meta, component }),
    },
  })
  assert.deepEqual(Object.keys(dicts.get('en')).sort(), Object.keys(dicts.get('zh')).sort())
  const bundleConfig = slots.get('plugins.bundle.config')
  const settings = slots.get('settings.section')
  assert.equal(bundleConfig.meta.key, 'dsh-model-persona')
  assert.equal(settings.meta.id, 'model-persona')
  assert.equal(settings.meta.order, 47)
  assert.equal(settings.meta.label(), '模型人设')
  assert.equal(settings.component().props.localeStore.getSnapshot(), 'zh')
  lang = 'en'
  assert.equal(settings.meta.label(), 'Model Personas')
  assert.equal(settings.component().props.localeStore.getSnapshot(), 'en')
  assert.equal(bundleConfig.component().type, settings.component().type)
  assert.equal(slots.get('settings.section.icon').component().type, 'svg')
})

test('角色参考图按角色隔离注入，支持上传、流读取、改名、删除与非法文件拦截', async context => {
  const plugin = fixture(context)
  // 单张图：仅命中该角色时注入单行路径，其他角色零注入
  const up1 = await plugin.request('/asset/upload', {
    id: 'kimi', filename: 'sheet.webp', dataBase64: TINY_WEBP.toString('base64'),
  })
  assert.equal(up1.filename, 'sheet.webp')
  const kimiPrompt1 = plugin.prompt('kimi-k3.2-flash')
  assert.ok(kimiPrompt1.includes('\n\n- 形象参考图：'))
  assert.ok(kimiPrompt1.endsWith('/kimi/sheet.webp'))
  assert.equal(plugin.prompt('deepseek-v4.1-flash'), builtinText('deepseek'))

  // 多张图：按 portrait -> sheet -> 自定义 稳定排序，多行输出
  await plugin.request('/asset/upload', {
    id: 'kimi', filename: 'portrait.webp', dataBase64: `data:image/webp;base64,${TINY_WEBP.toString('base64')}`,
  })
  await plugin.request('/asset/upload', {
    id: 'kimi', filename: '冬装差分.png', dataBase64: TINY_PNG.toString('base64'),
  })
  const kimiPrompt3 = plugin.prompt('kimi-k3.2-flash')
  const lines = kimiPrompt3.split('\n')
  const idxPortrait = lines.findIndex(line => line.endsWith('/kimi/portrait.webp'))
  const idxSheet = lines.findIndex(line => line.endsWith('/kimi/sheet.webp'))
  const idxCustom = lines.findIndex(line => line.endsWith('/kimi/冬装差分.png'))
  assert.ok(idxPortrait > 0 && idxSheet > idxPortrait && idxCustom > idxSheet)

  // 读取缩略图二进制流
  const imgResp = await plugin.requestRaw('/asset/file?id=kimi&file=portrait.webp')
  assert.equal(imgResp.status, 200)
  assert.equal(imgResp.headers.get('content-type'), 'image/webp')
  assert.deepEqual(Buffer.from(await imgResp.arrayBuffer()), TINY_WEBP)

  // 改名（省略后缀自动沿用原后缀）与重名冲突拦截
  const renamed = await plugin.request('/asset/rename', { id: 'kimi', from: '冬装差分.png', to: '礼服差分' })
  assert.equal(renamed.filename, '礼服差分.png')
  assert.equal((await plugin.request('/asset/rename', { id: 'kimi', from: '礼服差分.png', to: 'sheet.webp' }, 400)).error, 'asset-conflict')

  // 拦截非法文件名与伪造图片魔数
  assert.throws(() => normalizeAssetFilename('../evil.png'), /invalid-asset/)
  assert.throws(() => normalizeAssetFilename('note.txt'), /invalid-asset/)
  assert.equal((await plugin.request('/asset/upload', {
    id: 'kimi', filename: 'fake.png', dataBase64: Buffer.from('not-a-png-file').toString('base64'),
  }, 400)).error, 'invalid-image')

  // 删除全部参考图后自动清理空目录并恢复纯文本提示词
  for (const filename of ['portrait.webp', 'sheet.webp', '礼服差分.png']) {
    await plugin.request('/asset/delete', { id: 'kimi', filename })
  }
  assert.equal(existsSync(join(plugin.personasDir, 'kimi')), false)
  assert.equal(plugin.prompt('kimi-k3.2-flash'), builtinText('kimi'))
})

test('按需下载参考图支持双源兜底、SHA-256 校验与批量跳过已存在文件', async context => {
  const seenUrls = []
  const sha = createHash('sha256').update(TINY_WEBP).digest('hex')
  const plugin = fixture(context, root => {
    const catalogFile = join(root, 'catalog.json')
    writeFileSync(catalogFile, JSON.stringify({
      schemaVersion: 1,
      repository: 'example/assets',
      baseUrls: ['https://cdn.example/assets/', 'https://raw.example/assets/'],
      license: 'CC BY-NC-SA 4.0',
      characters: {
        kimi: {
          name: 'Kimi', credit: 'ZipZipPipe', license: 'CC BY-NC-SA 4.0',
          assets: [
            { key: 'portrait', filename: 'portrait.webp', path: 'characters/kimi/portrait.webp', label: '正面立绘', labelEn: 'Portrait', bytes: TINY_WEBP.length, sha256: sha, default: true },
            { key: 'sheet', filename: 'sheet.webp', path: 'characters/kimi/sheet.webp', label: '三视图', labelEn: 'Turnaround Sheet', bytes: TINY_WEBP.length, sha256: sha, default: true },
          ],
        },
        deepseek: {
          name: 'DeepSeek', credit: 'ZipZipPipe', license: 'CC BY-NC-SA 4.0',
          assets: [
            { key: 'chibi', filename: 'chibi.webp', path: 'characters/deepseek/chibi.webp', label: 'Q版', labelEn: 'Chibi', bytes: TINY_WEBP.length, sha256: sha, default: false },
          ],
        },
      },
    }))
    return {
      assetsCatalogFile: catalogFile,
      fetch: async url => {
        seenUrls.push(url)
        // 模拟主 CDN 失败、自动回退到备用 Raw 源
        if (url.startsWith('https://cdn.example/')) return new Response('error', { status: 503 })
        return new Response(TINY_WEBP, { status: 200 })
      },
    }
  })

  // 单张下载（触发主源失败 -> 备用源成功）
  const single = await plugin.request('/asset/download', { id: 'kimi', key: 'portrait' })
  assert.equal(single.downloaded.length, 1)
  assert.ok(seenUrls.some(url => url.startsWith('https://cdn.example/')))
  assert.ok(seenUrls.some(url => url.startsWith('https://raw.example/')))

  // 批量下载 defaults：跳过已存在的 portrait.webp，只补下 sheet.webp，且不下载 default=false 的 chibi.webp
  const batch = await plugin.request('/asset/download', { bundle: 'defaults', overwrite: false })
  assert.deepEqual(batch.skipped.map(item => item.filename), ['portrait.webp'])
  assert.deepEqual(batch.downloaded.map(item => item.filename), ['sheet.webp'])
  assert.equal(existsSync(join(plugin.personasDir, 'deepseek', 'chibi.webp')), false)

  // 可单独按需下载非默认 Q 版图
  const chibi = await plugin.request('/asset/download', { id: 'deepseek', key: 'chibi' })
  assert.equal(chibi.downloaded[0].filename, 'chibi.webp')
  assert.ok(plugin.prompt('deepseek-v4.1-flash').endsWith('/deepseek/chibi.webp'))
})

test('已配置模型列表接口聚合各供应商模型、按 ID 去重并容忍单供应商失败', async context => {
  const emptyPlugin = fixture(context)
  assert.deepEqual(await emptyPlugin.request('/models'), { ok: true, models: [] })

  const mockLlm = {
    listProviders: () => [
      { id: 'deepseek-api', name: 'DeepSeek' },
      { id: 'broken-provider', name: 'Broken' },
      { id: 'custom-relay', name: 'Custom Relay' },
    ],
    listModels: async provider => {
      if (provider === 'deepseek-api') {
        return [
          { provider, id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
          { provider, id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
        ]
      }
      if (provider === 'broken-provider') throw new Error('network error')
      if (provider === 'custom-relay') {
        return [
          { provider, id: 'deepseek-v4.1-flash', name: 'Duplicate Flash' },
          { provider, id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
        ]
      }
      return []
    },
  }
  const plugin = fixture(context, () => ({}), true, mockLlm)
  const listed = await plugin.request('/models')
  assert.deepEqual(listed, {
    ok: true,
    models: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', provider: 'deepseek-api', providerName: 'DeepSeek' },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', provider: 'deepseek-api', providerName: 'DeepSeek' },
      { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', provider: 'custom-relay', providerName: 'Custom Relay' },
    ],
  })
})
