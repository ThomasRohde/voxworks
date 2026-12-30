// Never imported by the browser or CLI entry point. This one-shot child has a minimal environment.
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { execute } from './isolation.ts'
import type { Proposal } from '../shared/intelligence.ts'

process.once(
  'message',
  async ({
    root,
    cwd,
    proposal,
    probe,
  }: {
    root: string
    cwd: string
    proposal?: Proposal
    probe: boolean
  }) => {
    try {
      const sdk = await import(pathToFileURL(join(root, 'dist', 'index.js')).href)
      const client = new sdk.CopilotClient({
        mode: 'empty',
        github: { useLoggedInUser: !probe },
        plugins: { builtinDirectories: [] },
        observability: { logLevel: 'none' },
        runtime: sdk.RuntimeConnection.forInProcess({ baseDirectory: cwd, sessionIdleTimeoutSeconds: 90 }),
      })
      let result
      if (probe) {
        await client.start()
        try {
          const status = await client.getStatus()
          result = {
            protocol: status.protocolVersion,
            version: status.version,
            authenticated: (await client.getAuthStatus()).isAuthenticated,
          }
        } finally {
          await client.stop()
        }
      } else result = await execute(client, cwd, proposal)
      process.send!({ result }, () => process.exit(0))
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      const error = ['accountMismatch', 'modelMismatch', 'copilotDenied'].includes(code)
        ? code
        : 'copilotFailed'
      process.send!({ error }, () => process.exit(1))
    }
  },
)
