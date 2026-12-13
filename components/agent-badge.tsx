'use client'

import { Bot, ShieldCheck } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

// One treatment for agent provenance everywhere a review or approval shows:
// an icon plus words (never colour alone), the same colour each time, and the
// key and time on hover.
const AGENT_STYLE = 'border-chart-4/50 bg-chart-4/10 text-chart-4'

function when(at: string | null | undefined) {
  return at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null
}

export function agentDetail(keyName: string | null | undefined, at?: string | null) {
  return ['Recorded through an agent', keyName ? `with the API key "${keyName}"` : null, when(at) ? `on ${when(at)}` : null].filter(Boolean).join(' ')
}

/** "via agent" on a decision, request or withdrawal that an agent carried. */
export function AgentBadge({ keyName, at, className }: { keyName?: string | null; at?: string | null; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn('inline-flex h-5 items-center gap-1 rounded-md border px-1.5 text-[10px] font-medium', AGENT_STYLE, className)}>
          <Bot aria-hidden className="h-3 w-3" />via agent
        </span>
      </TooltipTrigger>
      <TooltipContent>{agentDetail(keyName, at)}</TooltipContent>
    </Tooltip>
  )
}

/** The small glyph on an approved chip whose approval was agent-recorded; the detail is on hover and for screen readers. */
export function AgentGlyph({ detail, className }: { detail: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={`Approval recorded through an agent: ${detail}`} className={cn('inline-flex items-center', className)}>
          <Bot aria-hidden className="h-3.5 w-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent>Approval recorded through an agent: {detail}</TooltipContent>
    </Tooltip>
  )
}

/** A ratified approval: given outside CodePlans and vouched for here, with the ratifier's note. */
export function RatifiedBadge({ note, className }: { note: string | null; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn('inline-flex h-5 items-center gap-1 rounded-md border border-border px-1.5 text-[10px] font-medium text-foreground', className)}>
          <ShieldCheck aria-hidden className="h-3 w-3" />Ratified
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">Approval given outside CodePlans{note ? `: ${note}` : ''}</TooltipContent>
    </Tooltip>
  )
}
