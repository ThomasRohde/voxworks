import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

function launch(exe: string, args: string[]) {
  return new Promise<void>((ok, fail) => {
    const child = spawn(exe, args, { stdio: 'ignore', detached: true, windowsHide: true })
    child.once('error', fail)
    child.once('spawn', () => {
      child.unref()
      ok()
    })
  })
}
function browsers() {
  if (process.env.VOXWORKS_BROWSER) return [resolve(process.env.VOXWORKS_BROWSER)]
  if (process.platform !== 'win32') return []
  return ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']
    .flatMap((file) =>
      [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].flatMap(
        (base) => (base ? [join(base, file)] : []),
      ),
    )
    .filter((f) => existsSync(f))
}
export async function showApp(url: string) {
  const directory = process.env.VOXWORKS_BROWSER_PROFILE
  const profile = directory
    ? ['--user-data-dir=' + resolve(directory), '--no-first-run', '--no-default-browser-check']
    : []
  for (const exe of browsers()) {
    try {
      await launch(exe, ['--app=' + url, ...profile])
      return
    } catch {
      /* Try the next installed browser. */
    }
  }
  if (directory) throw new Error('No application browser available for the isolated profile')
  if (process.platform === 'win32') return launch('rundll32.exe', ['url.dll,FileProtocolHandler', url])
  return launch(process.platform === 'darwin' ? 'open' : 'xdg-open', [url])
}
export function showHome(dir: string) {
  return launch(
    process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open',
    [dir],
  )
}
