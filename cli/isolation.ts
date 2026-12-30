import { promptFor, type Proposal, type Preflight } from '../shared/intelligence.ts'
export const sdkVersion = '2.0.16'

type Model = {
  id: string
  provider?: { kind: string; id: string }
  policy?: { state: string }
  customModel?: object
  billing?: { multiplier?: number }
}
type Identity = { isAuthenticated: boolean; login?: string; authType?: string; host?: string }
interface Client {
  start(): Promise<void>
  stop(): Promise<unknown>
  getAuthStatus(): Promise<Identity>
  listModels(): Promise<Model[]>
  deleteSession(id: string): Promise<void>
  createSession(options: ReturnType<typeof sessionOptions>): Promise<{
    sessionId: string
    disconnect(): Promise<void>
    rpc: { model: { getCurrent(): Promise<{ modelId?: string; providerId?: string }> } }
    sendAndWait(
      input: { prompt: string },
      timeout: number,
    ): Promise<{ data: { content: string } } | undefined>
  }>
}
export function sessionOptions(cwd: string, p: Proposal) {
  return {
    model: p.model,
    workingDirectory: cwd,
    configDirectory: cwd,
    enableConfigDiscovery: false,
    systemMessage: { mode: 'replace' as const, content: promptFor(p.action, p.target) },
    permissions: { onRequest: async () => ({ kind: 'reject' as const }) },
    inference: { allowMultipleToolCalls: false },
    tools: {
      availableTools: [],
      definitions: [],
      manageScheduleEnabled: false,
      search: { enabled: false },
      imageGeneration: { enabled: false },
      programmaticToolCalling: { enabled: false },
    },
    github: {
      telemetryEnabled: false,
      interactiveUser: false,
      mcp: { enableAllTools: false, additionalToolsets: [], additionalTools: [] },
    },
    hooks: { enableRepositoryHooks: false, enableHostHooks: false, directories: [] },
    mcp: { servers: {}, enableApps: false, oauthTokenStorage: 'in-memory' as const },
    extensions: { enabled: false },
    plugins: { directories: [] },
    instructions: {
      skipCustomInstructions: true,
      onDemandDiscovery: false,
      includeAdditionalDirectories: false,
      directories: [],
    },
    interaction: { commands: [], autoModeRecovery: false },
    agents: { includedBuiltinAgents: [], localDiscoveryOnly: true, definitions: [], directories: [] },
    skills: { enabled: false, includedBuiltinSkills: [], directories: [] },
    filesystem: { trackFileChanges: false, additionalDirectories: [] },
    git: { enableHostGitOperations: false, coauthorEnabled: false },
    execution: { maxToolTurns: 1, autopilot: { continuationEnabled: false, maxContinues: 0 } },
    state: {
      infiniteSessions: { enabled: false },
      skipEmbeddingRetrieval: true,
      embeddingCacheStorage: 'in-memory' as const,
      enableCrossSessionStore: false,
      memory: { enabled: false },
    },
  }
}
function identity(user: Identity) {
  if (
    !user.isAuthenticated ||
    !user.login ||
    !user.authType ||
    !['account', 'user', 'gh-cli'].includes(user.authType)
  )
    throw new Error('copilotDenied')
  return { account: user.login, host: user.host ?? 'github.com', auth: user.authType }
}
function same(user: Identity, p: Proposal) {
  const { account, host, auth } = identity(user)
  if (account !== p.account || host !== p.host || auth !== p.auth) throw new Error('accountMismatch')
}
export async function execute(client: Client, cwd: string, p?: Proposal) {
  await client.start()
  try {
    const principal = identity(await client.getAuthStatus())
    const models = (await client.listModels())
      .filter(
        (m) =>
          m.id.toLowerCase() !== 'auto' &&
          m.provider?.kind === 'copilot' &&
          !m.customModel &&
          m.policy?.state !== 'disabled',
      )
      .map((m) => ({ id: m.id, provider: m.provider!.id, multiplier: m.billing?.multiplier }))
    if (!models.length) throw new Error('copilotDenied')
    if (!p) return { ...principal, models } satisfies Preflight
    same(await client.getAuthStatus(), p)
    if (!models.some((m) => m.id === p.model && m.provider === p.provider)) throw new Error('modelMismatch')
    const session = await client.createSession(sessionOptions(cwd, p))
    try {
      async function ensureSelection() {
        const snapshot = await session.rpc.model.getCurrent()
        if (snapshot.modelId !== p!.model || snapshot.providerId !== p!.provider)
          throw new Error('modelMismatch')
        same(await client.getAuthStatus(), p!)
      }
      await ensureSelection()
      const result = await session.sendAndWait({ prompt: p.text }, 85000)
      await ensureSelection()
      const text = result?.data.content
      if (!text?.trim() || text.length > 100000) throw new Error('copilotFailed')
      return { text }
    } finally {
      await session.disconnect().catch(() => {})
      await client.deleteSession(session.sessionId).catch(() => {})
    }
  } finally {
    await client.stop().catch(() => {})
  }
}
