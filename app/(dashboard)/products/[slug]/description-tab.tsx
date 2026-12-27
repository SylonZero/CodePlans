'use client'

import { useState, useTransition } from 'react'
import { AlignLeft, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { MarkdownContent } from '@/components/markdown-content'
import { RichTextEditor } from '@/components/rich-text-editor'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { TabsContent } from '@/components/ui/tabs'
import { updateProductDescriptionAction } from '../../actions'

/**
 * The product page's Description tab: rendered markdown, with an Edit button that
 * swaps in the rich text editor. Owns its TabsContent so an unsaved draft survives
 * switching to another tab (inactive tab content is unmounted).
 */
export function DescriptionTab({ productId, productSlug, description, canEdit }: {
  productId: string
  productSlug: string
  description: string
  canEdit: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(description)
  const [isPending, startTransition] = useTransition()

  function startEditing() {
    setDraft(description)
    setEditing(true)
  }

  function save() {
    startTransition(async () => {
      try {
        const result = await updateProductDescriptionAction(productId, productSlug, draft)
        if (result?.error) {
          toast.error(result.error)
          return
        }
        toast.success('Description saved')
        setEditing(false)
      } catch {
        toast.error('Could not save the description. Your draft is still here.')
      }
    })
  }

  return (
    <TabsContent value="description">
      <Card className="bg-card border-border">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <AlignLeft className="h-4 w-4" />
            Description
          </CardTitle>
          {canEdit && !editing && (
            <Button variant="outline" size="sm" onClick={startEditing}>
              <Pencil className="mr-2 h-3.5 w-3.5" />
              Edit
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {editing ? (
            <div className="space-y-3">
              <RichTextEditor value={draft} onChange={setDraft} autoFocus size="fill" />
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setEditing(false)} disabled={isPending}>Cancel</Button>
                <Button size="sm" onClick={save} disabled={isPending}>{isPending ? 'Saving…' : 'Save'}</Button>
              </div>
            </div>
          ) : description.trim() ? (
            <MarkdownContent>{description}</MarkdownContent>
          ) : (
            <p className="text-sm italic text-muted-foreground">No description yet.</p>
          )}
        </CardContent>
      </Card>
    </TabsContent>
  )
}
