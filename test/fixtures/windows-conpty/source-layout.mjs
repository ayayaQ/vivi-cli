// SPDX-License-Identifier: Apache-2.0
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

export function conptySourcePaths(repository) {
  const source = resolve(repository, 'src')
  // The regression harness can target a historical checkout with flat source paths.
  const grouped = existsSync(resolve(source, 'terminal'))
  const terminal = grouped ? resolve(source, 'terminal') : source
  return {
    decoder: resolve(terminal, 'windows-input.ts'),
    diagnostic: resolve(terminal, 'input-diagnostic.ts'),
    tui: resolve(terminal, grouped ? 'tui/tui.ts' : 'tui.ts')
  }
}
