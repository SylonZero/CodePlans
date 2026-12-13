'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { setProductAgentDecisionsAction, setProductWorkflowAction } from '../../collab-actions'
import type { AgentDecisions, WorkflowLevel } from '@/lib/db/schema.sqlite'

export const WORKFLOW_COPY: Record<WorkflowLevel, { label: string; description: string }> = {
  open: { label: 'Open', description: 'Anyone can request a review; nothing waits on one.' },
  guided: { label: 'Guided', description: 'Reviewers are added from responsibilities automatically, and activating unapproved work asks for confirmation.' },
  gated: { label: 'Gated', description: 'Reviewers are added from responsibilities automatically, and specs and plans need an approval of their current version before they become active or their tasks start.' },
}

export const AGENT_DECISIONS_COPY: Record<AgentDecisions, { label: string; description: string }> = {
  allowed: { label: 'Allowed', description: 'People can record their own review decisions through an agent with their API key. Each one is shown as agent-recorded.' },
  blocked: { label: 'Blocked', description: 'Review decisions can only be recorded in the app. Agents can still request reviews and comment.' },
}

export function WorkflowCard({ productId, productSlug, level, inherited, orgDefault, available, canManage, agentDecisions, orgAgentDecisions }: {
  productId: string
  productSlug: string
  level: WorkflowLevel
  inherited: boolean
  orgDefault: WorkflowLevel
  available: WorkflowLevel[]
  canManage: boolean
  agentDecisions: { value: AgentDecisions; inherited: boolean }
  orgAgentDecisions: AgentDecisions
}) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [error, setError] = useState('')
  const value = inherited ? 'inherit' : level
  return (
    <Card className="bg-card border-border">
      <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-medium">Review workflow: {WORKFLOW_COPY[level].label}{inherited ? ' (workspace default)' : ''}</p>
          <p className="text-sm text-muted-foreground">{WORKFLOW_COPY[level].description}</p>
        </div>
        {canManage && (
          <Select value={value} disabled={pending} onValueChange={(v) => start(async () => {
            setError('')
            const r = await setProductWorkflowAction(productId, v === 'inherit' ? null : (v as WorkflowLevel), `/products/${productSlug}`)
            if (!r.ok) setError(r.error)
            else router.refresh()
          })}>
            <SelectTrigger className="sm:w-[260px]" aria-label="Review workflow"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="inherit">Workspace default ({WORKFLOW_COPY[orgDefault].label})</SelectItem>
              {available.map((l) => <SelectItem key={l} value={l}>{WORKFLOW_COPY[l].label}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </CardContent>
      <CardContent className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-medium">Decisions through agents: {AGENT_DECISIONS_COPY[agentDecisions.value].label}{agentDecisions.inherited ? ' (workspace default)' : ''}</p>
          <p className="text-sm text-muted-foreground">{AGENT_DECISIONS_COPY[agentDecisions.value].description}</p>
        </div>
        {canManage && (
          <Select value={agentDecisions.inherited ? 'inherit' : agentDecisions.value} disabled={pending} onValueChange={(v) => start(async () => {
            setError('')
            const r = await setProductAgentDecisionsAction(productId, v === 'inherit' ? null : (v as AgentDecisions), `/products/${productSlug}`)
            if (!r.ok) setError(r.error)
            else router.refresh()
          })}>
            <SelectTrigger className="sm:w-[260px]" aria-label="Decisions through agents"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="inherit">Workspace default ({AGENT_DECISIONS_COPY[orgAgentDecisions].label})</SelectItem>
              <SelectItem value="allowed">{AGENT_DECISIONS_COPY.allowed.label}</SelectItem>
              <SelectItem value="blocked">{AGENT_DECISIONS_COPY.blocked.label}</SelectItem>
            </SelectContent>
          </Select>
        )}
      </CardContent>
      {error && <p role="alert" className="px-6 text-sm text-destructive">{error}</p>}
    </Card>
  )
}
