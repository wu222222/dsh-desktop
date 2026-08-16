import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'

export interface ManagedPluginEntry {
  id: string
  moduleName: string
  enabled: boolean
  config?: unknown
}

interface ManagedPluginDocument {
  version: 1
  plugins: ManagedPluginEntry[]
}

const ENTRY_ID = /^[a-z][a-z0-9-]{0,63}$/
const RUNTIME_PREFIX = 'cc-external-'

/** Cordis entry id owned by Desktop. Keeping a separate runtime namespace
 * means even a hand-edited manifest cannot replace a profile/bundle row. */
export function managedPluginRuntimeId(id: string): string {
  return `${RUNTIME_PREFIX}${id}`
}

export function pluginManifestPath(dshHome: string): string {
  return join(dshHome, 'desktop-plugins.json')
}

export function validateManagedPlugin(entry: ManagedPluginEntry): ManagedPluginEntry {
  const id = entry.id.trim()
  const moduleName = entry.moduleName.trim()
  if (!ENTRY_ID.test(id)) throw new Error('插件 ID 必须以小写字母开头，只能包含小写字母、数字和连字符')
  if (moduleName === '' || /[\r\n\0]/.test(moduleName)) throw new Error('插件模块名不能为空或包含控制字符')
  if (moduleName.length > 512) throw new Error('插件模块名过长')
  if (entry.config !== undefined) JSON.stringify(entry.config)
  return { id, moduleName, enabled: entry.enabled, ...(entry.config !== undefined ? { config: entry.config } : {}) }
}

export function readManagedPlugins(dshHome: string): ManagedPluginEntry[] {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(pluginManifestPath(dshHome), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error(`无法读取 Desktop 插件清单：${error instanceof Error ? error.message : String(error)}`)
  }
  if (raw === null || typeof raw !== 'object' || (raw as { version?: unknown }).version !== 1 ||
      !Array.isArray((raw as { plugins?: unknown }).plugins)) {
    throw new Error('Desktop 插件清单格式无效')
  }
  const entries = (raw as ManagedPluginDocument).plugins.map(validateManagedPlugin)
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw new Error('Desktop 插件清单包含重复 ID')
  return entries
}

export function writeManagedPlugins(dshHome: string, entries: readonly ManagedPluginEntry[]): void {
  const normalized = entries.map(validateManagedPlugin)
  if (new Set(normalized.map((entry) => entry.id)).size !== normalized.length) throw new Error('Desktop 插件清单包含重复 ID')
  const target = pluginManifestPath(dshHome)
  const temp = `${target}.${process.pid}.tmp`
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(temp, `${JSON.stringify({ version: 1, plugins: normalized }, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, target)
}

/** Translate the Desktop-owned manifest into normal Cordis overlay rows.
 * External code is never fetched here: the Loader resolves only already
 * installed packages or explicit local file specifiers at the next boot. */
export function managedPluginPatches(dshHome: string): PatchOptions[] {
  const plugins = readManagedPlugins(dshHome)
  if (plugins.length === 0) return []
  return [{
    insert: plugins.map((entry) => ({
      id: managedPluginRuntimeId(entry.id),
      name: entry.moduleName,
      disabled: !entry.enabled,
      ...(entry.config !== undefined ? { config: entry.config } : {}),
    })),
  }]
}
