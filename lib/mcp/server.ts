import { createMcpHandler, withMcpAuth } from 'mcp-handler'
import { verifyApiKey } from '@/lib/mcp/auth'
import { registerTools } from '@/lib/mcp/register-tools'
import { TOOLSET_INSTRUCTIONS, type Toolset } from '@/lib/mcp/toolsets'

/**
 * The CodePlans MCP handler for one toolset. `full` is the default surface at
 * /api/mcp/mcp (the CLI's contract); `voice` is a small toolset for local
 * voice clients at /api/mcp/voice/mcp, with instructions tuned for them. A
 * key's scope decides what it may do, whichever path it takes.
 */
export function createCodePlansMcpHandler(toolset: Toolset) {
  const handler = createMcpHandler(
    (server) => {
      registerTools(server, toolset)
    },
    { instructions: TOOLSET_INSTRUCTIONS[toolset] },
    { basePath: toolset === 'voice' ? '/api/mcp/voice' : '/api/mcp' },
  )
  // Bearer-token auth: cpk_ keys resolve to a CodePlans user; every tool call
  // then runs through the existing user-scoped queries and mutations.
  return withMcpAuth(
    handler,
    async (_req, token) => {
      const verified = await verifyApiKey(token)
      if (!verified) return undefined
      return {
        token: token!,
        clientId: verified.userId,
        scopes:
          verified.scope === 'write' ? ['read', 'write']
            : verified.scope === 'review' ? ['read', 'review']
              : verified.scope === 'author' ? ['read', 'author']
                : ['read'],
        extra: { userId: verified.userId, keyId: verified.keyId, keyName: verified.keyName, keyPrefix: verified.keyPrefix },
      }
    },
    { required: true },
  )
}
