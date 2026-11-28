import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The uploader accepts dedicated public output, without metadata/source maps.
function clean(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.name.startsWith('.')) rmSync(path, { recursive: true, force: true })
    else if (entry.name.endsWith('.map')) rmSync(path, { force: true })
    else if (entry.isDirectory()) clean(path)
    else if (entry.name.endsWith('.js')) stripMapComment(path)
  }
}

// A leftover `sourceMappingURL` would point at the map we just removed, and
// `wrangler deploy` refuses to upload a file whose map is missing.
function stripMapComment(path) {
  const code = readFileSync(path, 'utf8')
  const stripped = code.replace(/\n\/\/# sourceMappingURL=[^\n]*\s*$/, '\n')
  if (stripped !== code) writeFileSync(path, stripped)
}

// fileURLToPath keeps this correct on Windows paths with spaces.
clean(fileURLToPath(new URL('../dist', import.meta.url)))
