import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectBestRule } from './matcher.js'

export const name = 'model-persona'
export const inject = ['systemPrompt']

const PACKAGE_DIR = fileURLToPath(new URL('../', import.meta.url))
const DEFAULT_DIR = join(PACKAGE_DIR, 'defaults')
const DEFAULT_CATALOG_FILE = join(DEFAULT_DIR, 'assets-catalog.json')
const API = '/api/dsh-model-persona'
const RULES_FILE = 'rules.json'
const PERSONA_FILE = 'persona.md'
const MAX_ASSET_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_PROMPT_ASSETS = 8
const DOWNLOAD_TIMEOUT_MS = 20_000
const DOWNLOAD_CONCURRENCY = 4
const MODEL_LIST_TIMEOUT_MS = 3_000

const IMAGE_MIME = Object.freeze({
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
})

const textValue = value => typeof value === 'string' ? value.trim() : ''
const validId = value => /^[a-z0-9][a-z0-9._-]*$/i.test(value)
const toPosix = value => value.replaceAll('\\', '/')

class InputError extends Error {}

function resolveFrom(base, value) {
  const path = textValue(value)
  if (path === '~') return homedir()
  if (/^~[/\\]/.test(path)) return resolve(homedir(), path.slice(2))
  return resolve(base, path)
}

function isUnsafeSegment(part) {
  return !part || part === '.' || part === '..' || /[\x00-\x1f<>:"|?*]/.test(part) || /[. ]$/.test(part) ||
    /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
}

export function normalizePersona(value) {
  const parts = toPosix(textValue(value)).split('/')
  if (parts[0].toLowerCase() === RULES_FILE || parts.some(isUnsafeSegment)) throw new InputError('invalid-persona')
  return parts.join('/')
}

export function normalizeAssetFilename(value, fallbackExt = '') {
  let raw = textValue(value)
  if (!raw || raw.includes('/') || raw.includes('\\')) throw new InputError('invalid-asset')
  if (!extname(raw) && fallbackExt) raw += fallbackExt
  const ext = extname(raw).toLowerCase()
  if (!Object.hasOwn(IMAGE_MIME, ext) || isUnsafeSegment(raw)) throw new InputError('invalid-asset')
  return raw
}

function isValidImageBuffer(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer.length > MAX_ASSET_BYTES) return false
  if (ext === '.png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
      buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF
  }
  if (ext === '.webp') {
    return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  return false
}

function legacyPersonaOf(persona) {
  const parts = persona.split('/')
  if (parts.length === 2 && parts[1].toLowerCase() === PERSONA_FILE && validId(parts[0])) {
    return `${parts[0]}.md`
  }
  return null
}

function assetDirOf(rule) {
  const parts = rule.persona.split('/')
  if (parts.length >= 2) return parts.slice(0, -1).join('/')
  return rule.id
}

function assetSortRank(filename) {
  const lower = filename.toLowerCase()
  if (lower.startsWith('portrait')) return 0
  if (lower.startsWith('sheet') || lower.includes('turnaround') || lower.includes('三视图')) return 1
  if (lower.startsWith('board')) return 2
  if (lower.startsWith('chibi') || lower.includes('q版')) return 3
  if (lower.startsWith('mini')) return 4
  return 5
}

function statOrNull(path) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function checkedPath(root, filename) {
  const parts = filename.split('/')
  let path = root
  // 逐层检查文件类型，拦截符号链接和 Windows 目录联接越出人设目录。
  for (const part of parts) {
    const stat = statOrNull(path)
    if (stat && !stat.isDirectory()) throw new InputError('unsafe-path')
    path = join(path, part)
  }
  const stat = statOrNull(path)
  if (stat && !stat.isFile()) throw new InputError('unsafe-path')
  return { path, stat }
}

function checkedDir(root, relDir) {
  const parts = relDir ? relDir.split('/') : []
  let path = root
  for (const part of parts) {
    const stat = statOrNull(path)
    if (stat && !stat.isDirectory()) throw new InputError('unsafe-path')
    path = join(path, part)
  }
  const stat = statOrNull(path)
  if (stat && !stat.isDirectory()) throw new InputError('unsafe-path')
  return { path, stat }
}

function canonical(path) {
  const parent = dirname(path)
  if (statOrNull(path) || parent === path) return realpathSync.native(path)
  return join(canonical(parent), basename(path))
}

function contains(root, target) {
  const rel = relative(root, target)
  return rel !== '..' && !rel.startsWith(process.platform === 'win32' ? '..\\' : '../') && !isAbsolute(rel)
}

function normalizeMatch(value) {
  return [...new Set((Array.isArray(value) ? value : [value]).map(textValue).filter(Boolean).map(item => item.toLowerCase()))]
}

function readRule(raw, fallbackId = '') {
  try {
    const persona = normalizePersona(raw?.persona)
    const id = textValue(raw.id) || fallbackId
    const match = normalizeMatch(raw.match)
    if (!validId(id) || !match.length) return null
    const name = textValue(raw.name) || id
    return { id, name, nameEn: textValue(raw.nameEn) || name, match, persona, enabled: raw.enabled !== false }
  } catch (error) {
    if (error instanceof InputError) return null
    throw error
  }
}

function readBaseRules(raw) {
  const entries = Array.isArray(raw) ? raw : []
  const reserved = new Set(entries.map(entry => textValue(entry?.id)).filter(Boolean))
  const rules = new Map()
  for (const [index, entry] of entries.entries()) {
    if (textValue(entry?.id)) {
      const rule = readRule(entry)
      if (rule) rules.set(rule.id, rule)
      continue
    }
    // 旧映射没有 ID。能用文件名时保留其含义，否则分配稳定且唯一的 ID。
    const filename = toPosix(textValue(entry?.persona))
    const stem = basename(filename, extname(filename))
    let id = validId(stem) && !reserved.has(stem) ? stem : `rule-${index + 1}`
    while (reserved.has(id)) id += '-rule'
    const rule = readRule(entry, id)
    if (!rule) continue
    reserved.add(id)
    rules.set(id, rule)
  }
  return rules
}

const ruleFields = ({ enabled, ...fields }) => fields
const sameRule = (left, right) => JSON.stringify(ruleFields(left)) === JSON.stringify(ruleFields(right))

function formatPrompt(text, assets, maxAssets) {
  const body = text.trim()
  const picked = maxAssets > 0 ? assets.slice(0, maxAssets) : []
  if (!picked.length) return body
  const section = picked.length === 1
    ? `- 形象参考图：${picked[0].path}`
    : `- 形象参考图：\n${picked.map(item => `  - ${item.path}`).join('\n')}`
  return body ? `${body}\n\n${section}` : section
}

function removeFile(path) {
  try {
    unlinkSync(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function pruneEmptyDirs(startDir, stopRoot) {
  let current = startDir
  const stop = resolve(stopRoot)
  while (resolve(current) !== stop && contains(stop, current)) {
    try {
      if (readdirSync(current).length > 0) break
      rmdirSync(current)
      current = dirname(current)
    } catch {
      break
    }
  }
}

function loadCatalog(config) {
  const catalogFile = textValue(config.assetsCatalogFile)
    ? resolveFrom(PACKAGE_DIR, config.assetsCatalogFile)
    : DEFAULT_CATALOG_FILE
  try {
    const raw = JSON.parse(readFileSync(catalogFile, 'utf8').replace(/^\uFEFF/, ''))
    const baseUrls = Array.isArray(config.assetsBaseUrls) && config.assetsBaseUrls.length
      ? config.assetsBaseUrls.map(textValue).filter(Boolean)
      : (Array.isArray(raw.baseUrls) ? raw.baseUrls.map(textValue).filter(Boolean) : [])
    return { ...raw, baseUrls, characters: raw.characters && typeof raw.characters === 'object' ? raw.characters : {} }
  } catch {
    return { schemaVersion: 1, repository: '', repositoryUrl: '', baseUrls: [], license: '', licenseNotice: '', licenseNoticeZh: '', characters: {} }
  }
}

function createStore(dshHome, config, warn) {
  const defaultMappingFile = resolveFrom(PACKAGE_DIR, config.defaultMappingFile || join(DEFAULT_DIR, 'personas.json'))
  // 外部映射接替包内规则表，同时保留独立的本地规则层和正文覆盖顺序。
  const mappingFile = textValue(config.mappingFile) ? resolveFrom(PACKAGE_DIR, config.mappingFile) : defaultMappingFile
  const defaultPersonasDir = resolveFrom(PACKAGE_DIR, config.defaultPersonasDir || join(DEFAULT_DIR, 'personas'))
  const maxPromptAssets = Number.isInteger(config.maxReferenceImages) && config.maxReferenceImages >= 0
    ? config.maxReferenceImages
    : DEFAULT_MAX_PROMPT_ASSETS
  const fetcher = typeof config.fetch === 'function' ? config.fetch : globalThis.fetch
  const catalog = loadCatalog(config)
  const cache = new Map()
  const warnings = new Set()

  function read(path, stat = statOrNull(path), parse = false) {
    if (!stat) {
      cache.delete(path)
      return null
    }
    const saved = cache.get(path)
    if (saved?.mtime === stat.mtimeMs && saved.size === stat.size && saved.parse === parse) return saved.value
    const body = readFileSync(path, 'utf8')
    const value = parse ? JSON.parse(body.replace(/^\uFEFF/, '')) : body
    cache.set(path, { mtime: stat.mtimeMs, size: stat.size, parse, value })
    return value
  }

  function readSafely(path, load) {
    try {
      const result = load()
      warnings.delete(path)
      return result
    } catch (error) {
      if (!warnings.has(path)) {
        warnings.add(path)
        warn(`读取人设数据失败 ${path}：${error.message}`)
      }
      return null
    }
  }

  const base = () => readSafely(mappingFile, () => read(mappingFile, undefined, true))
  const personasDir = resolveFrom(dshHome, textValue(config.personasDir) || textValue(base()?.personasDir) || 'personas')
  const rulesPath = join(personasDir, RULES_FILE)

  function readUserRules() {
    const { path, stat } = checkedPath(personasDir, RULES_FILE)
    const data = read(path, stat, true)
    if (stat && (!data || !Array.isArray(data.rules) || !Array.isArray(data.disabled))) throw new Error('invalid-rules-file')
    return {
      rules: new Map((data?.rules ?? []).map(entry => readRule(entry)).filter(Boolean).map(rule => [rule.id, rule])),
      disabled: new Set((data?.disabled ?? []).filter(item => typeof item === 'string')),
      exists: stat !== null,
    }
  }

  function rulesState(forWrite = false) {
    const builtin = readBaseRules(base()?.rules)
    const user = forWrite ? readUserRules() : readSafely(rulesPath, readUserRules)
    return { builtin, ...(user ?? { rules: new Map(), disabled: new Set(), exists: existsSync(rulesPath) }) }
  }

  function effectiveRules({ builtin, rules, disabled }) {
    const merged = new Map(builtin)
    for (const [id, rule] of rules) merged.set(id, rule)
    return [...merged.values()].map(rule => ({
      ...rule,
      enabled: rule.enabled && !disabled.has(rule.id),
      source: rules.has(rule.id) ? (builtin.has(rule.id) ? 'override' : 'custom') : 'builtin',
    }))
  }

  function loadPersona(root, persona) {
    return readSafely(join(root, persona), () => {
      const { path, stat } = checkedPath(root, persona)
      return read(path, stat)
    })
  }

  // 兼容旧版平铺 <id>.md：优先读取当前配置的 <id>/persona.md，缺失时自动回退旧平铺文件。
  function resolveUserPersona(persona) {
    const primary = loadPersona(personasDir, persona)
    if (primary !== null) return { content: primary, file: persona, legacyPersona: null }
    const legacy = legacyPersonaOf(persona)
    if (legacy) {
      const fallback = loadPersona(personasDir, legacy)
      if (fallback !== null) return { content: fallback, file: legacy, legacyPersona: legacy }
    }
    return { content: null, file: null, legacyPersona: null }
  }

  function resolveBuiltinPersona(persona) {
    const primary = loadPersona(defaultPersonasDir, persona)
    if (primary !== null) return primary
    const legacy = legacyPersonaOf(persona)
    return legacy ? loadPersona(defaultPersonasDir, legacy) : null
  }

  function personaData(persona) {
    const user = resolveUserPersona(persona)
    const builtin = resolveBuiltinPersona(persona)
    return {
      personaSource: user.content !== null ? 'user' : builtin !== null ? 'builtin' : 'missing',
      content: user.content ?? builtin ?? '',
      hasBuiltinPersona: builtin !== null,
      hasUserPersona: user.content !== null,
      legacyPersona: user.legacyPersona,
    }
  }

  function listAssetsForDir(assetDir) {
    return readSafely(join(personasDir, assetDir), () => {
      const { path: dirPath, stat } = checkedDir(personasDir, assetDir)
      if (!stat) return []
      const entries = readdirSync(dirPath, { withFileTypes: true })
      const items = []
      for (const entry of entries) {
        const ext = extname(entry.name).toLowerCase()
        if (!Object.hasOwn(IMAGE_MIME, ext) || isUnsafeSegment(entry.name)) continue
        const filePath = join(dirPath, entry.name)
        const fileStat = statOrNull(filePath)
        if (!fileStat || !fileStat.isFile()) continue
        items.push({
          filename: entry.name,
          path: toPosix(filePath),
          size: fileStat.size,
          mtimeMs: fileStat.mtimeMs,
        })
      }
      items.sort((a, b) => assetSortRank(a.filename) - assetSortRank(b.filename) || a.filename.localeCompare(b.filename, undefined, { numeric: true }))
      return items
    }) ?? []
  }

  function listLegacyPersonas(rules) {
    const items = []
    for (const rule of rules) {
      const legacy = legacyPersonaOf(rule.persona)
      if (!legacy) continue
      const hasNew = readSafely(join(personasDir, rule.persona), () => checkedPath(personasDir, rule.persona).stat !== null)
      const hasOld = readSafely(join(personasDir, legacy), () => checkedPath(personasDir, legacy).stat !== null)
      if (hasOld && !hasNew) items.push({ id: rule.id, from: legacy, to: rule.persona })
    }
    return items
  }

  function writablePath(filename) {
    const { path, stat } = checkedPath(personasDir, filename)
    const target = canonical(path)
    if ([DEFAULT_DIR, defaultPersonasDir].some(root => contains(canonical(root), target)) ||
        [defaultMappingFile, mappingFile].some(file => contains(canonical(file), target)) ||
        (filename !== RULES_FILE && contains(canonical(rulesPath), target))) {
      throw new InputError('unsafe-path')
    }
    return { path, stat }
  }

  function write(path, content) {
    if (content === null) {
      // 使用 unlinkSync 替代 rmSync：规避 Windows 下 Node.js 24 rmSync 对非 ASCII 文件名静默不删的问题。
      removeFile(path)
      pruneEmptyDirs(dirname(path), personasDir)
    } else {
      // 同目录原子替换，避免读取到半份文件，也不会就地改写硬链接指向的文件。
      mkdirSync(dirname(path), { recursive: true })
      const temp = join(dirname(path), `.model-persona-${randomUUID()}.tmp`)
      try {
        if (Buffer.isBuffer(content)) {
          writeFileSync(temp, content, { flag: 'wx', mode: 0o600 })
        } else {
          writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
        }
        renameSync(temp, path)
      } finally {
        removeFile(temp)
      }
    }
    cache.delete(path)
  }

  function persist({ rules, disabled }, updatePersona) {
    const { path, stat } = writablePath(RULES_FILE)
    const next = rules.size || disabled.size
      ? `${JSON.stringify({ rules: [...rules.values()], disabled: [...disabled] }, null, 2)}\n`
      : null
    const previous = read(path, stat)
    if (updatePersona) write(updatePersona.path, updatePersona.content)
    try {
      if (next !== previous) write(path, next)
    } catch (error) {
      if (updatePersona) write(updatePersona.path, updatePersona.previous)
      throw error
    }
  }

  function findRuleById(id, forWrite = false) {
    if (!validId(id)) throw new InputError('bad-request')
    const rules = effectiveRules(rulesState(forWrite))
    const rule = rules.find(candidate => candidate.id === id)
    if (!rule) throw new InputError('unknown-rule')
    return rule
  }

  const status = () => {
    const state = rulesState()
    const rules = effectiveRules(state)
    return {
      personasDir,
      hasUserRulesFile: state.exists,
      legacyPersonas: listLegacyPersonas(rules),
      catalog: {
        repository: catalog.repository,
        repositoryUrl: catalog.repositoryUrl,
        license: catalog.license,
        licenseNotice: catalog.licenseNotice,
        licenseNoticeZh: catalog.licenseNoticeZh,
        series: catalog.series ?? {},
      },
      rules: rules.map(rule => {
        const assetDir = assetDirOf(rule)
        const catalogEntry = catalog.characters[rule.id] ?? null
        return {
          ...rule,
          ...personaData(rule.persona),
          assetDir,
          assets: listAssetsForDir(assetDir),
          catalogAssets: catalogEntry?.assets ?? [],
          credit: catalogEntry?.credit ?? '',
        }
      }),
    }
  }

  function findMatch(model) {
    const rules = effectiveRules(rulesState())
    const hit = selectBestRule(model, rules.map(rule => rule.source === 'builtin' ? rule : { ...rule, source: 'user' }))
    if (!hit) return null
    return { ...hit, rule: rules.find(rule => rule.id === hit.rule.id) }
  }

  function match(model) {
    const hit = findMatch(model)
    if (!hit) return null
    const data = personaData(hit.rule.persona)
    const assetDir = assetDirOf(hit.rule)
    const assets = listAssetsForDir(assetDir)
    const prompt = formatPrompt(data.content, assets, maxPromptAssets)
    return { ...hit, ...data, content: prompt, rawContent: data.content, assetDir, assets }
  }

  function promptText(model) {
    const hit = findMatch(model)
    if (!hit) return ''
    const raw = resolveUserPersona(hit.rule.persona).content ?? resolveBuiltinPersona(hit.rule.persona) ?? ''
    const assets = listAssetsForDir(assetDirOf(hit.rule))
    return formatPrompt(raw, assets, maxPromptAssets)
  }

  function saveRule(body) {
    const id = textValue(body?.id)
    const originalId = body?.originalId === undefined ? id : textValue(body.originalId)
    const patterns = Array.isArray(body?.match) ? body.match : [body?.match]
    if (!validId(id) || !validId(originalId) || !patterns.length || !patterns.every(textValue) ||
        ['name', 'nameEn', 'content'].some(key => body[key] !== undefined && typeof body[key] !== 'string') ||
        (body.enabled !== undefined && typeof body.enabled !== 'boolean')) throw new InputError('bad-request')
    const persona = normalizePersona(body.persona)
    const state = rulesState(true)
    const { builtin, rules, disabled } = state
    const old = rules.get(originalId) ?? builtin.get(originalId)
    if (originalId !== id && (!old || rules.has(id) || builtin.has(id))) throw new InputError('rule-conflict')
    const defaults = builtin.get(id)
    const name = textValue(body.name) || old?.name || id
    const nameEn = textValue(body.nameEn) || (name === defaults?.name ? defaults.nameEn : name === old?.name ? old.nameEn : name)
    const enabled = body.enabled ?? ((old?.enabled ?? true) && !disabled.has(originalId))
    const rule = { id, name, nameEn, match: normalizeMatch(patterns), persona, enabled }

    if (originalId !== id) {
      rules.delete(originalId)
      // 改名产生独立规则，旧内置项停用后仍能从列表恢复。
      if (builtin.has(originalId)) disabled.add(originalId)
      else disabled.delete(originalId)
    }
    disabled.delete(id)
    const sameFields = defaults && sameRule(rule, defaults)
    if (!enabled && (!sameFields || defaults.enabled)) disabled.add(id)
    if (sameFields && !(enabled && !defaults.enabled)) rules.delete(id)
    else rules.set(id, { ...rule, enabled: true })

    const destination = writablePath(persona)
    const content = body.content
    const effective = personaData(persona).content
    const normalizeLines = value => value.replaceAll('\r\n', '\n')
    const updatePersona = textValue(content) && normalizeLines(content) !== normalizeLines(effective)
      ? { ...destination, previous: read(destination.path, destination.stat), content }
      : null
    persist(state, updatePersona)
  }

  function deleteRule(body) {
    const id = textValue(body?.id)
    if (!validId(id) || (body.deleteFile !== undefined && typeof body.deleteFile !== 'boolean')) {
      throw new InputError('bad-request')
    }
    const state = rulesState(true)
    const rule = state.rules.get(id) ?? state.builtin.get(id)
    if (!rule) throw new InputError('unknown-rule')
    state.rules.delete(id)
    state.disabled.delete(id)
    const file = body.deleteFile ? writablePath(rule.persona) : null
    persist(state, file?.stat ? { ...file, previous: read(file.path, file.stat), content: null } : null)
  }

  function resetPersona(persona) {
    const normalized = normalizePersona(persona)
    const primary = writablePath(normalized)
    if (primary.stat) write(primary.path, null)
    const legacy = legacyPersonaOf(normalized)
    if (legacy) {
      const legacyTarget = writablePath(legacy)
      if (legacyTarget.stat) write(legacyTarget.path, null)
    }
  }

  function resetRules() {
    const { path, stat } = writablePath(RULES_FILE)
    if (stat) write(path, null)
  }

  // 显式将旧版平铺 ~/.dsh/personas/<id>.md 整理进独立角色文件夹 <id>/persona.md。
  function migrateLayout() {
    const state = rulesState(true)
    const rules = effectiveRules(state)
    const moved = []
    for (const item of listLegacyPersonas(rules)) {
      const source = writablePath(item.from)
      const target = writablePath(item.to)
      if (!source.stat || target.stat) continue
      mkdirSync(dirname(target.path), { recursive: true })
      renameSync(source.path, target.path)
      cache.delete(source.path)
      cache.delete(target.path)
      moved.push(item)
    }
    // 顺手清理用户 rules.json 中仅因旧平铺文件名产生的冗余覆写。
    let rulesChanged = false
    for (const [id, rule] of state.rules) {
      const builtin = state.builtin.get(id)
      if (!builtin) continue
      const legacy = legacyPersonaOf(builtin.persona)
      if (legacy && rule.persona === legacy) {
        const updated = { ...rule, persona: builtin.persona }
        if (sameRule(updated, builtin) && !(updated.enabled && !builtin.enabled)) state.rules.delete(id)
        else state.rules.set(id, updated)
        rulesChanged = true
      }
    }
    if (rulesChanged) persist(state)
    return { moved }
  }

  function readAssetFile(id, filename) {
    const rule = findRuleById(id)
    const clean = normalizeAssetFilename(filename)
    const rel = `${assetDirOf(rule)}/${clean}`
    const { path, stat } = checkedPath(personasDir, rel)
    if (!stat) throw new InputError('not-found')
    const ext = extname(clean).toLowerCase()
    return { buffer: readFileSync(path), contentType: IMAGE_MIME[ext] }
  }

  function uploadAsset(body) {
    const id = textValue(body?.id)
    const rule = findRuleById(id, true)
    const clean = normalizeAssetFilename(body?.filename)
    const rawBase64 = textValue(body?.dataBase64)
    if (!rawBase64) throw new InputError('bad-request')
    const stripped = rawBase64.includes(',') ? rawBase64.slice(rawBase64.indexOf(',') + 1) : rawBase64
    const buffer = Buffer.from(stripped, 'base64')
    const ext = extname(clean).toLowerCase()
    if (!isValidImageBuffer(buffer, ext)) throw new InputError('invalid-image')
    const rel = `${assetDirOf(rule)}/${clean}`
    const { path } = writablePath(rel)
    write(path, buffer)
    return { filename: clean }
  }

  function renameAsset(body) {
    const id = textValue(body?.id)
    const rule = findRuleById(id, true)
    const fromName = normalizeAssetFilename(body?.from)
    const toName = normalizeAssetFilename(body?.to, extname(fromName).toLowerCase())
    if (fromName === toName) return { filename: toName }
    const assetDir = assetDirOf(rule)
    const source = writablePath(`${assetDir}/${fromName}`)
    if (!source.stat) throw new InputError('not-found')
    const target = writablePath(`${assetDir}/${toName}`)
    if (target.stat) throw new InputError('asset-conflict')
    renameSync(source.path, target.path)
    return { filename: toName }
  }

  function deleteAsset(body) {
    const id = textValue(body?.id)
    const rule = findRuleById(id, true)
    const clean = normalizeAssetFilename(body?.filename)
    const target = writablePath(`${assetDirOf(rule)}/${clean}`)
    if (target.stat) write(target.path, null)
  }

  async function fetchAssetBuffer(item) {
    if (typeof fetcher !== 'function' || !catalog.baseUrls.length) throw new Error('download-unavailable')
    const ext = extname(item.filename).toLowerCase()
    let lastError = null
    for (const baseUrl of catalog.baseUrls) {
      const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
      const url = `${normalizedBase}${item.path}`
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)
      try {
        const response = await fetcher(url, { signal: controller.signal, redirect: 'follow' })
        if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'error'}`)
        const buffer = Buffer.from(await response.arrayBuffer())
        if (!isValidImageBuffer(buffer, ext)) throw new Error('invalid-image')
        if (item.sha256) {
          const digest = createHash('sha256').update(buffer).digest('hex')
          if (digest !== item.sha256.toLowerCase()) throw new Error('checksum-mismatch')
        }
        return buffer
      } catch (error) {
        lastError = error
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastError ?? new Error('download-failed')
  }

  async function downloadAssets(body) {
    const bundle = textValue(body?.bundle)
    const id = textValue(body?.id)
    const key = textValue(body?.key)
    const overwrite = body?.overwrite !== undefined ? Boolean(body.overwrite) : bundle !== 'defaults'
    const rules = effectiveRules(rulesState(true))
    const ruleMap = new Map(rules.map(rule => [rule.id, rule]))
    const jobs = []

    if (bundle === 'defaults') {
      for (const [roleId, entry] of Object.entries(catalog.characters)) {
        const rule = ruleMap.get(roleId)
        if (!rule) continue
        for (const item of entry.assets ?? []) {
          if (item.default) jobs.push({ rule, item })
        }
      }
    } else if (id) {
      const rule = findRuleById(id, true)
      const entry = catalog.characters[id]
      if (!entry?.assets?.length) throw new InputError('unknown-asset')
      const matched = key ? entry.assets.filter(item => item.key === key) : entry.assets.filter(item => item.default)
      if (!matched.length) throw new InputError('unknown-asset')
      for (const item of matched) jobs.push({ rule, item })
    } else {
      throw new InputError('bad-request')
    }

    const downloaded = []
    const skipped = []
    const failed = []
    let cursor = 0

    async function worker() {
      while (cursor < jobs.length) {
        const { rule, item } = jobs[cursor++]
        const clean = normalizeAssetFilename(item.filename)
        const target = writablePath(`${assetDirOf(rule)}/${clean}`)
        if (!overwrite && target.stat) {
          skipped.push({ id: rule.id, key: item.key, filename: clean })
          continue
        }
        try {
          const buffer = await fetchAssetBuffer(item)
          write(target.path, buffer)
          downloaded.push({ id: rule.id, key: item.key, filename: clean })
        } catch (error) {
          failed.push({ id: rule.id, key: item.key, filename: clean, error: error.message })
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, jobs.length) }, () => worker()))
    if (!downloaded.length && !skipped.length && failed.length) {
      throw new InputError('download-failed')
    }
    return { downloaded, skipped, failed }
  }

  return {
    status, match, promptText, saveRule, deleteRule, resetPersona, resetRules,
    migrateLayout, readAssetFile, uploadAsset, renameAsset, deleteAsset, downloadAssets,
  }
}

export function modelOf(context) {
  const fixed = textValue(context?.modelSelection?.model)
  if (fixed) return fixed
  const agent = context?.agent
  try {
    const live = textValue(agent?.model?.current?.()?.model)
    if (live) return live
  } catch {
    // 会话初始化期间读取不到实时选择时，沿用创建会话时的模型。
  }
  return textValue(agent?.options?.model) || textValue(context?.variables?.model)
}

function whenReady(ctx, service, setup) {
  if (typeof ctx.inject === 'function') {
    ctx.inject([service], scope => {
      const target = scope.get?.(service) ?? scope[service]
      if (target) setup(target, scope)
    })
    return
  }
  const target = ctx.get?.(service)
  if (target) setup(target, ctx)
}

async function listAvailableModels(llm) {
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return []
  let providers
  try {
    providers = await llm.listProviders()
  } catch {
    return []
  }
  if (!Array.isArray(providers) || !providers.length) return []

  const results = await Promise.allSettled(providers.map(async provider => {
    const providerId = textValue(provider?.id)
    if (!providerId) return []
    const providerName = textValue(provider?.name) || providerId
    let timer
    try {
      // 单个供应商超时或未配置凭证时跳过，避免拖慢下拉列表加载。
      const list = await Promise.race([
        Promise.resolve().then(() => llm.listModels(providerId)).catch(() => []),
        new Promise(resolve => {
          timer = setTimeout(() => resolve([]), MODEL_LIST_TIMEOUT_MS)
          timer.unref?.()
        }),
      ])
      if (!Array.isArray(list)) return []
      return list.map(item => ({
        id: textValue(item?.id),
        name: textValue(item?.name),
        provider: providerId,
        providerName,
      })).filter(item => item.id)
    } finally {
      clearTimeout(timer)
    }
  }))

  const seen = new Set()
  const models = []
  for (const outcome of results) {
    if (outcome.status !== 'fulfilled') continue
    for (const item of outcome.value) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      models.push(item)
    }
  }
  return models
}

export function apply(ctx, config = {}) {
  const homePath = ctx.get?.('dshHomePath')
  const dshHome = typeof homePath === 'function' ? homePath() : (textValue(process.env.DSH_HOME) || join(homedir(), '.dsh'))
  const warn = message => ctx.logger?.warn?.(message)
  const store = createStore(dshHome, config, warn)
  let llm = null

  whenReady(ctx, 'llm', (service, scope) => {
    llm = service
    scope.effect?.(() => () => { if (llm === service) llm = null })
  })

  ctx.effect(() => ctx.systemPrompt.section({
    name: textValue(config.sectionName) || name,
    order: Number.isFinite(config.order) ? config.order : 0,
    interpolate: false,
    text: context => {
      const model = modelOf(context)
      return model ? store.promptText(model) : ''
    },
  }), 'model-persona.section()')

  whenReady(ctx, 'connection', (connection, scope) => {
    const headers = { 'cache-control': 'no-store' }
    const register = (path, method, handle, needsBody = method === 'POST') => scope.effect(() => connection.fetch.register({
      path: `${API}${path}`,
      methods: [method],
      requestBody: 'buffered',
      fetch: async request => {
        let body
        if (needsBody) {
          try {
            body = await request.json()
          } catch {
            return Response.json({ ok: false, error: 'bad-request' }, { status: 400, headers })
          }
        }
        try {
          return Response.json(await handle(body, request), { headers })
        } catch (error) {
          const invalid = error instanceof InputError
          if (!invalid) warn(`人设接口 ${path} 执行失败：${error.message}`)
          const status = !invalid ? 500 : error.message === 'not-found' ? 404 : error.message === 'download-failed' ? 502 : 400
          return Response.json({ ok: false, error: invalid ? error.message : 'storage-error' }, { status, headers })
        }
      },
    }), `model-persona: ${path}`)

    const change = update => async body => {
      const result = await update(body)
      return { ok: true, ...(result && typeof result === 'object' ? result : {}), status: store.status() }
    }

    register('/status', 'GET', store.status)
    register('/models', 'GET', async () => ({ ok: true, models: await listAvailableModels(llm ?? ctx.get?.('llm')) }))
    register('/test', 'POST', body => {
      const model = textValue(body?.model)
      if (!model) throw new InputError('bad-request')
      return { ok: true, match: store.match(model) }
    })
    register('/rule/save', 'POST', change(store.saveRule))
    register('/rule/delete', 'POST', change(store.deleteRule))
    register('/persona/reset', 'POST', change(body => store.resetPersona(body?.persona)))
    register('/reset-rules', 'POST', change(store.resetRules), false)
    register('/migrate-layout', 'POST', change(store.migrateLayout), false)
    register('/asset/upload', 'POST', change(store.uploadAsset))
    register('/asset/rename', 'POST', change(store.renameAsset))
    register('/asset/delete', 'POST', change(store.deleteAsset))
    register('/asset/download', 'POST', change(store.downloadAssets))

    // 提供本地参考图二进制流给设置面板展示缩略图。
    scope.effect(() => connection.fetch.register({
      path: `${API}/asset/file`,
      methods: ['GET'],
      fetch: async request => {
        try {
          const url = new URL(request.url)
          const id = textValue(url.searchParams.get('id'))
          const filename = textValue(url.searchParams.get('file'))
          const { buffer, contentType } = store.readAssetFile(id, filename)
          return new Response(buffer, {
            status: 200,
            headers: { 'content-type': contentType, 'cache-control': 'no-store' },
          })
        } catch (error) {
          const status = error instanceof InputError
            ? (error.message === 'not-found' ? 404 : 400)
            : 500
          return Response.json({ ok: false, error: error instanceof InputError ? error.message : 'storage-error' }, { status, headers })
        }
      },
    }), 'model-persona: /asset/file')
  })

  whenReady(ctx, 'commands', (commands, scope) => scope.effect(() => commands.register({
    name: 'model-persona-clear',
    description: '清除规则配置并恢复默认规则 / Clear rule settings and restore defaults',
    recordInput: false,
    handler: async () => {
      store.resetRules()
      return {
        kind: 'success',
        text: '已恢复默认规则，个人 Markdown 人设与参考图文件已保留。\nDefault rules restored. Personal Markdown personas and reference images were kept.',
      }
    },
  })))
}
