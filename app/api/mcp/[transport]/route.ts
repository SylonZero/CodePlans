import { createCodePlansMcpHandler } from '@/lib/mcp/server'

// The full toolset: every registered tool, the contract the CLI depends on.
const authedHandler = createCodePlansMcpHandler('full')

export { authedHandler as GET, authedHandler as POST, authedHandler as DELETE }
