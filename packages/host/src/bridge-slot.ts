import type { Bridge } from '@dsh-cc/core'

/**
 * Module-level bridge slot. The boot entry (headless.ts / worker.ts)
 * installs the transport BEFORE booting the cordis tree; the cc-desktop-host
 * plugin reads it during apply().
 *
 * The slot lives on globalThis behind a registered symbol, NOT in module
 * state: the Loader imports the plugin through the package's `lib/` build
 * while the dev nail may run the boot entries from `src/` under tsx — two
 * module instances of this file coexist in one process, and a plain
 * module-level `let` would leave the plugin side forever undefined.
 * Symbol.for is process-global and immune to that split (and to any future
 * duplicate copies of the package in the tree).
 */
const BRIDGE_SLOT = Symbol.for('dsh-cc.desktop.bridge')

const store = globalThis as unknown as Record<PropertyKey, Bridge | undefined>

export function setBridge(bridge: Bridge): void {
  store[BRIDGE_SLOT] = bridge
}

export function getBridge(): Bridge | undefined {
  return store[BRIDGE_SLOT]
}
