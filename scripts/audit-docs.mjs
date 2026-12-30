// The native Windows shell is powershell.exe. PowerShell Core on macOS and Linux installs pwsh.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const windows = process.platform === 'win32'
const script = fileURLToPath(new URL('./audit-docs.ps1', import.meta.url))
const result = spawnSync(windows ? 'powershell.exe' : 'pwsh', [
  '-NoProfile', '-NonInteractive',
  ...(windows ? ['-ExecutionPolicy', 'Bypass'] : []),
  '-File', script, ...process.argv.slice(2),
], { stdio: 'inherit' })

if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
