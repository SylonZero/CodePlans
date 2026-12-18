import { createCodePlansMcpHandler } from '@/lib/mcp/server'

// The voice toolset: a small, instructed surface for local voice clients
// (the CodePlans Voice Assistant). Key scope still decides what may be done.
const authedHandler = createCodePlansMcpHandler('voice')

export { authedHandler as GET, authedHandler as POST, authedHandler as DELETE }
