'use client'

import { useEffect, useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { KeyRound, Plus, Trash2, Copy, TerminalSquare } from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatDateShort } from '@/lib/utils'
import { createApiKeyAction, revokeApiKeyAction } from '../actions'

export type ApiKeyRow = {
  id: string
  name: string
  keyPrefix: string
  scope: string
  revoked: boolean
  lastUsedAt: string | null
  createdAt: string
}

/** A copyable connection snippet. */
function Snippet({ label, text, copied, onCopy }: { label: string; text: string; copied: boolean; onCopy: (label: string, text: string) => void }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-md bg-muted p-3 pr-12 text-xs leading-relaxed">
        <code>{text}</code>
      </pre>
      <Button
        variant="ghost"
        size="icon"
        className="absolute right-1.5 top-1.5 h-7 w-7 text-muted-foreground"
        title="Copy"
        onClick={() => onCopy(label, text)}
      >
        <Copy className="h-3.5 w-3.5" />
      </Button>
      {copied && (
        <span className="absolute right-10 top-2.5 text-xs text-accent">Copied</span>
      )}
    </div>
  )
}

export function ApiKeysPanel({ keys }: { keys: ApiKeyRow[] }) {
  const [name, setName] = useState('')
  const [scope, setScope] = useState('read')
  const [minted, setMinted] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function handleCreate() {
    if (!name.trim()) return
    const fd = new FormData()
    fd.set('name', name.trim())
    fd.set('scope', scope)
    setName('')
    startTransition(async () => {
      const key = await createApiKeyAction(fd)
      setMinted(key.plaintext)
    })
  }

  return (
    <>
    <Card className="bg-card border-border">
      <CardHeader>
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-muted-foreground" />
          <CardTitle className="text-base">API Keys</CardTitle>
        </div>
        <CardDescription>
          Connect AI agents over MCP. Point Claude Code at{' '}
          <code className="text-xs">/api/mcp/mcp</code> with{' '}
          <code className="text-xs">Authorization: Bearer &lt;key&gt;</code>. Keys act as your
          user — they see and change exactly what you can.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Key name, e.g. Claude Code – laptop"
            className="flex-1"
          />
          <Select value={scope} onValueChange={setScope}>
            <SelectTrigger className="sm:w-[130px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="read">Read-only</SelectItem>
              <SelectItem value="review">Review only</SelectItem>
              <SelectItem value="author">Author</SelectItem>
              <SelectItem value="write">Read + write</SelectItem>
            </SelectContent>
          </Select>
          <Button onClick={handleCreate} disabled={!name.trim() || isPending}>
            <Plus className="mr-2 h-4 w-4" />
            Create Key
          </Button>
        </div>
        {scope === 'review' && (
          <p className="text-xs text-muted-foreground">
            For voice and chat assistants: read, decide on your reviews, comment. Can&apos;t change or delete work.
          </p>
        )}
        {scope === 'author' && (
          <p className="text-xs text-muted-foreground">
            Create and edit specs, plans, tasks and work items, close tasks and resolve work items; can&apos;t delete, archive, activate, ship or approve.
          </p>
        )}

        {minted && (
          <div className="rounded-md border border-warning/40 bg-warning/10 p-3 space-y-2">
            <p className="text-sm font-medium">Copy this key now — it won&apos;t be shown again.</p>
            <div className="flex items-center gap-2">
              <code className="flex-1 break-all rounded bg-muted px-2 py-1 text-xs">{minted}</code>
              <Button
                variant="outline"
                size="icon"
                className="h-7 w-7 shrink-0"
                title="Copy to clipboard"
                onClick={() => navigator.clipboard.writeText(minted)}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setMinted(null)}>Done</Button>
          </div>
        )}

        {keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">No API keys yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {keys.map((key) => (
              <li key={key.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{key.name}</p>
                  <p className="text-xs text-muted-foreground font-mono">
                    {key.keyPrefix}… · {key.lastUsedAt ? `last used ${formatDateShort(new Date(key.lastUsedAt))}` : 'never used'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge variant="secondary" className="text-xs">{key.scope}</Badge>
                  {key.revoked ? (
                    <Badge variant="secondary" className="text-xs bg-destructive/20 text-destructive">revoked</Badge>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      title="Revoke key"
                      disabled={isPending}
                      onClick={() => startTransition(() => revokeApiKeyAction(key.id))}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
    <ConnectCard mintedKey={minted} />
    </>
  )
}

/** Copy-paste client setup, shown alongside key generation. */
function ConnectCard({ mintedKey }: { mintedKey: string | null }) {
  const [origin, setOrigin] = useState('https://your-codeplans-host')
  const [copied, setCopied] = useState<string | null>(null)
  useEffect(() => setOrigin(window.location.origin), [])

  const key = mintedKey ?? 'cpk_your_key'
  const claudeSnippet = `claude mcp add --scope user --transport http codeplans ${origin}/api/mcp/mcp \\
  --header "Authorization: Bearer ${key}"`
  const cursorSnippet = `{
  "mcpServers": {
    "codeplans": {
      "url": "${origin}/api/mcp/mcp",
      "headers": { "Authorization": "Bearer ${key}" }
    }
  }
}`
  const codexSnippet = `export CODEPLANS_API_KEY="${key}"
codex mcp add codeplans \\
  --url ${origin}/api/mcp/mcp \\
  --bearer-token-env-var CODEPLANS_API_KEY`
  const copilotSnippet = `copilot mcp add --transport http codeplans ${origin}/api/mcp/mcp \\
  --header "Authorization: Bearer ${key}"`
  const antigravitySnippet = `{
  "mcpServers": {
    "codeplans": {
      "serverUrl": "${origin}/api/mcp/mcp",
      "headers": { "Authorization": "Bearer ${key}" }
    }
  }
}`

  function copy(label: string, text: string) {
    navigator.clipboard.writeText(text)
    setCopied(label)
    setTimeout(() => setCopied(null), 1500)
  }

  return (
    <Card className="bg-card border-border">
      <CardHeader>
        <div className="flex items-center gap-2">
          <TerminalSquare className="h-5 w-5 text-muted-foreground" />
          <CardTitle className="text-base">Use with your AI coding agent</CardTitle>
        </div>
        <CardDescription>
          {mintedKey
            ? 'Your new key is already filled in below — copy a snippet before navigating away.'
            : 'Generate a key above, then connect your agent. Snippets show a placeholder key.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="claude">
          <TabsList className="bg-muted mb-3 flex-wrap h-auto">
            <TabsTrigger value="claude">Claude Code</TabsTrigger>
            <TabsTrigger value="cursor">Cursor</TabsTrigger>
            <TabsTrigger value="codex">Codex</TabsTrigger>
            <TabsTrigger value="copilot">Copilot</TabsTrigger>
            <TabsTrigger value="antigravity">Antigravity</TabsTrigger>
          </TabsList>
          <TabsContent value="claude" className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Run once in a terminal — <code>--scope user</code> makes the server available in every project:
            </p>
            <Snippet label="claude" text={claudeSnippet} copied={copied === 'claude'} onCopy={copy} />
            <p className="text-xs text-muted-foreground">
              Verify with <code>claude mcp list</code>, then ask Claude to &ldquo;list my CodePlans products&rdquo;.
            </p>
          </TabsContent>
          <TabsContent value="cursor" className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Add to <code>~/.cursor/mcp.json</code> (all projects) or <code>.cursor/mcp.json</code> in a repo (that project only), then enable it under Cursor Settings → MCP:
            </p>
            <Snippet label="cursor" text={cursorSnippet} copied={copied === 'cursor'} onCopy={copy} />
          </TabsContent>
          <TabsContent value="codex" className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Run once in a terminal. Codex reads the key from an env var rather than storing it in{' '}
              <code>~/.codex/config.toml</code> directly:
            </p>
            <Snippet label="codex" text={codexSnippet} copied={copied === 'codex'} onCopy={copy} />
            <p className="text-xs text-muted-foreground">
              Verify with <code>codex mcp list</code>. Re-export <code>CODEPLANS_API_KEY</code> in new shells, or add it to your shell profile.
            </p>
          </TabsContent>
          <TabsContent value="copilot" className="space-y-2">
            <p className="text-xs text-muted-foreground">
              GitHub Copilot CLI — run once in a terminal:
            </p>
            <Snippet label="copilot" text={copilotSnippet} copied={copied === 'copilot'} onCopy={copy} />
            <p className="text-xs text-muted-foreground">
              Verify with <code>copilot mcp list</code>. In VS Code&apos;s Copilot Chat instead, add the same URL/header under a{' '}
              <code>&quot;servers&quot;</code> entry in <code>.vscode/mcp.json</code> with <code>&quot;type&quot;: &quot;http&quot;</code>.
            </p>
          </TabsContent>
          <TabsContent value="antigravity" className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Add to <code>~/.gemini/config/mcp_config.json</code>, then reload MCP servers from the agent panel. Note the field is{' '}
              <code>serverUrl</code>, not <code>url</code>:
            </p>
            <Snippet label="antigravity" text={antigravitySnippet} copied={copied === 'antigravity'} onCopy={copy} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}
