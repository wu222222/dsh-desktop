import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  boot,
  healProfilesModuleFallback,
  installFailLoud,
  loadOverlayPatches,
} from '@deepseek-ai/dsh-app-boot'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { Context } from '@deepseek-ai/cordis'
import { managedPluginPatches } from './plugin-manifest.js'

const require2 = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
/** Package root of @dsh-cc/host (src/.. in dev, lib/.. when built). */
const packageRoot = resolve(here, '..')

/**
 * Resolve a patch file shipped by an installed package. Prefers the
 * subpath export (`pkg/cordis.patch.yml`); falls back to resolving the
 * package.json and joining — resilient to exports-map changes across the
 * fast-moving rc line.
 */
function resolvePackageFile(pkg: string, file: string): string {
  try {
    return require2.resolve(`${pkg}/${file}`)
  } catch {
    return resolve(dirname(require2.resolve(`${pkg}/package.json`)), file)
  }
}

/**
 * Remove a filesystem entry WITHOUT ever following a symlink/junction.
 *
 * INCIDENT (week 1): Node 24 — which Electron 43 embeds (node v24.18.1) —
 * implements `fs.rmSync(path, { recursive: true })` so that it follows
 * Windows junctions and deletes the TARGET's contents, even though
 * `lstatSync` on the same junction correctly reports `isSymbolicLink()`.
 * (Node 22 unlinkes the junction and leaves the target alone.) Pointed at
 * our profiles→packages/host junction, that recursive rmSync silently
 * emptied the whole @dsh-cc/host package mid-boot.
 *
 * Defense: trust lstat (verified junction-aware on BOTH Node 22 and the
 * Electron/Node 24 runtime), unlink links, recurse only on real
 * directories — plus belt-and-braces: if a directory entry yields to
 * unlinkSync it was a reparse point lstat misfiled, so stop there.
 */
function removeLinkOrDir(target: string): void {
  let st: ReturnType<typeof lstatSync>
  try {
    st = lstatSync(target)
  } catch {
    return // already gone
  }
  if (st.isSymbolicLink()) {
    try {
      unlinkSync(target)
    } catch {
      // best effort — symlinkSync below will surface the real problem
    }
    return
  }
  if (st.isDirectory()) {
    try {
      unlinkSync(target) // succeeds only for reparse points (junctions)
      return
    } catch {
      // a genuine directory — safe to recurse into
    }
    rmSync(target, { recursive: true, force: true })
    return
  }
  try {
    unlinkSync(target)
  } catch {
    // best effort
  }
}

export interface BootDesktopOptions {
  /** Override DSH_HOME (default: ~/.dsh-cc-desktop — deliberately separate
   * from the TUI's ~/.dsh-cc profile state; SESSIONS are still shared via
   * the store path in cordis.patch.yml). */
  dshHome?: string
  /** Diagnostic sink — keep it stderr-bound; stdout is the protocol. */
  log?: (line: string) => void
}

export interface BootedHost {
  ctx: Context
  dshHome: string
  profileDir: string
  sessionsRoot: string
  dispose: () => Promise<void>
}

/**
 * Boot the DSH cordis tree in-process for the desktop host.
 *
 * Mirrors dsh-cc-tui's scripts/run.ts with every workspace-source anchor
 * replaced by an INSTALLED-PACKAGE anchor — no DSH monorepo checkout, no
 * ~/.dsh source snapshot:
 *
 *   base patch layer     @deepseek-ai/dsh-base/cordis.patch.yml
 *   windows patch layer  @deepseek-ai/dsh-base/windows.cordis.patch.yml (win32)
 *   desktop layer        packages/host/cordis.patch.yml (this package)
 *   user layer           $DSH_HOME/cordis.patch.yml (optional overlay)
 *   install anchor       this package's package.json — its dependency
 *                        closure covers the official bundle AND the sqlite
 *                        persistence backend that dsh-base does not ship
 *
 * IMPORTANT: the caller must pin process.env.DSH_HOME (and NODE_ENV) BEFORE
 * dynamically importing this module — dsh-app-boot reads the environment on
 * import, and static imports hoist above any runtime assignment.
 */
export async function bootDesktopHost(options: BootDesktopOptions = {}): Promise<BootedHost> {
  const log = options.log ?? ((): void => {})
  const dshHome = options.dshHome ?? process.env.DSH_HOME ?? resolve(homedir(), '.dsh-cc-desktop')
  process.env.DSH_HOME = dshHome

  const profileDir = join(dshHome, 'profiles', 'cc-desktop')
  const rootConfig = join(profileDir, 'cordis.yml')
  const homePatch = join(dshHome, 'cordis.patch.yml')
  const diagFile = join(dshHome, 'last-boot-diagnostic.txt')
  const sessionsRoot =
    process.env.DSH_CC_SESSION_ROOT ?? resolve(homedir(), '.dsh-cc', 'sessions.sqlite')
  const presetRoot = resolve(dirname(require2.resolve('@deepseek-ai/dsh/package.json')), 'config', 'agent-presets')
  process.env.DSH_CC_PRESET_ROOT = presetRoot

  mkdirSync(profileDir, { recursive: true })

  // --- patch stack (same layering discipline as run.ts) --------------------

  const basePatchPath = resolvePackageFile('@deepseek-ai/dsh-base', 'cordis.patch.yml')
  const basePatches: PatchOptions[] = loadOverlayPatches('dsh', basePatchPath)
  log(`patch base: ${basePatchPath}`)

  let windowsPatches: PatchOptions[] = []
  if (process.platform === 'win32') {
    try {
      const winPatchPath = resolvePackageFile('@deepseek-ai/dsh-base', 'windows.cordis.patch.yml')
      windowsPatches = loadOverlayPatches('dsh', winPatchPath)
      log(`patch windows: ${winPatchPath}`)
    } catch {
      log('patch windows: not shipped by this dsh-base build (skipped)')
    }
  }

  const desktopPatchPath = resolve(packageRoot, 'cordis.patch.yml')
  if (!existsSync(desktopPatchPath)) {
    throw new Error(`cc-desktop: desktop patch layer missing at ${desktopPatchPath}`)
  }
  const desktopPatches: PatchOptions[] = loadOverlayPatches('dsh', desktopPatchPath)
  log(`patch desktop: ${desktopPatchPath}`)

  const homePatches: PatchOptions[] = existsSync(homePatch)
    ? loadOverlayPatches('dsh', homePatch)
    : []
  let pluginPatches: PatchOptions[] = []
  try {
    pluginPatches = managedPluginPatches(dshHome)
  } catch (error) {
    log(`warning: Desktop plugin manifest ignored: ${error instanceof Error ? error.message : String(error)}`)
  }

  const allPatches: PatchOptions[] = [
    ...basePatches,
    ...windowsPatches,
    ...desktopPatches,
    ...homePatches,
    ...pluginPatches,
  ]

  // --- module fallback --------------------------------------------------------
  // healProfilesModuleFallback BFS-flattens the anchor's dependency closure
  // into $DSH_HOME/profiles/node_modules so the Loader resolves every plugin
  // row. Anchoring on THIS package (not @deepseek-ai/dsh) pulls the sqlite
  // persistence backend into the closure too — dsh-base depends only on the
  // jsonl backend.
  const installAnchor = resolve(packageRoot, 'package.json')
  healProfilesModuleFallback(installAnchor)
  log(`install anchor: ${installAnchor}`)

  // The Loader must also resolve @dsh-cc/host itself (the front-door row in
  // the desktop patch): link this package into the profiles fallback,
  // mirroring run.ts's external-plugin symlink handling.
  const linkDir = join(dshHome, 'profiles', 'node_modules', '@dsh-cc', 'host')
  try {
    mkdirSync(dirname(linkDir), { recursive: true })
    // NEVER rmSync(recursive) here: linkDir is a junction into this very
    // package, and Node 24 (Electron 43's runtime) follows junctions on
    // recursive rm — see removeLinkOrDir.
    removeLinkOrDir(linkDir)
    symlinkSync(packageRoot, linkDir, 'junction')
  } catch (error) {
    log(
      `warning: could not link @dsh-cc/host into the profiles fallback: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }

  // --- boot --------------------------------------------------------------------
  writeFileSync(rootConfig, '# cc-desktop root — composed from bundle patches\n[]\n')
  writePreBootDiagnostic(diagFile, {
    dshHome,
    profileDir,
    rootConfig,
    installAnchor,
    basePatchPath,
    desktopPatchPath,
    sessionsRoot,
  })

  const app: { current?: Context | undefined } = {}

  // Fail-loud: surface unhandled rejections as stderr + cleanup (run.ts
  // parity; the diagnostic handler below captures the detail first).
  installFailLoud('dsh', process, async () => {
    await app.current?.fiber.dispose()
  })

  app.current = await boot('dsh', rootConfig, allPatches, (hostCtx: Context) => {
    app.current = hostCtx
  })

  // Boot succeeded — schedule diagnostic cleanup (run.ts parity).
  const cleanup = setTimeout(() => {
    try {
      unlinkSync(diagFile)
    } catch {
      // already gone
    }
  }, 5_000)
  cleanup.unref()
  log('boot: cordis tree is up')

  return {
    ctx: app.current,
    dshHome,
    profileDir,
    sessionsRoot,
    dispose: () => app.current?.fiber.dispose() ?? Promise.resolve(),
  }
}

/** Pre-boot state dump (run.ts parity) — the first place to look when a
 * boot fails on the user's machine. */
function writePreBootDiagnostic(
  diagFile: string,
  state: {
    dshHome: string
    profileDir: string
    rootConfig: string
    installAnchor: string
    basePatchPath: string
    desktopPatchPath: string
    sessionsRoot: string
  },
): void {
  try {
    const lines: string[] = []
    lines.push(`cc-desktop boot diagnostic — ${new Date().toISOString()}`)
    lines.push(`node: ${process.version}  platform: ${process.platform}/${process.arch}`)
    lines.push(`electron: ${process.versions.electron ?? '(plain node)'}`)
    lines.push(`DSH_HOME: ${state.dshHome}`)
    lines.push(`profileDir: ${state.profileDir}`)
    lines.push(`rootConfig: ${state.rootConfig}`)
    lines.push(`installAnchor: ${state.installAnchor}`)
    lines.push(`basePatch: ${state.basePatchPath}`)
    lines.push(`desktopPatch: ${state.desktopPatchPath}`)
    lines.push(`sessionsRoot: ${state.sessionsRoot} (${existsSync(state.sessionsRoot) ? 'exists' : 'not created yet'})`)
    lines.push(`DEEPSEEK_API_KEY: ${process.env.DEEPSEEK_API_KEY ? `set (${process.env.DEEPSEEK_API_KEY.length} chars)` : '(unset)'}`)
    lines.push(`DSH_CC_DESKTOP_JSONL: ${process.env.DSH_CC_DESKTOP_JSONL ?? '(unset)'}`)
    const nmDir = join(state.dshHome, 'profiles', 'node_modules', '@deepseek-ai')
    try {
      lines.push(`profiles/node_modules/@deepseek-ai: ${readdirSync(nmDir).length} packages`)
    } catch {
      lines.push('profiles/node_modules/@deepseek-ai: (not created yet)')
    }
    mkdirSync(dirname(diagFile), { recursive: true })
    writeFileSync(diagFile, lines.join('\n') + '\n')
  } catch {
    // Best effort.
  }
}

/** Append boot errors to the diagnostic (called by the boot entries). */
export function appendBootError(diagHome: string, error: unknown): void {
  try {
    const diagFile = join(diagHome, 'last-boot-diagnostic.txt')
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    const existing = readFileSync(diagFile, 'utf8')
    writeFileSync(diagFile, `${existing}\n--- BOOT ERROR ---\n${detail}\n`)
  } catch {
    // Best effort.
  }
}

/** Size guard for the diagnostic log stream (run.ts parity). */
export function statSafe(path: string): number | undefined {
  try {
    return statSync(path).size
  } catch {
    return undefined
  }
}
