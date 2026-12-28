import {
  AppWindow,
  Box,
  Bug,
  Cloud,
  Database,
  Eye,
  FileText,
  GitBranch,
  Package,
  Server,
  Sparkles,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import type { Mix, Row } from '@/lib/wiki/atlas'
import { WORK_KINDS } from '@/lib/wiki/atlas'

const ASSET_ICONS: Record<string, LucideIcon> = {
  app: AppWindow,
  service: Server,
  library: Package,
  datastore: Database,
  platform: Cloud,
}
export function AssetIcon({ type, size = 14 }: { type: string; size?: number }) {
  const Icon = ASSET_ICONS[type] ?? Box
  return <Icon size={size} strokeWidth={1.75} aria-hidden />
}

const ROW_ICONS: Record<Row['icon'], [LucideIcon, string]> = {
  bug: [Bug, 'Bug'],
  ux: [Eye, 'UX'],
  debt: [Wrench, 'Tech debt'],
  feature: [Sparkles, 'Feature'],
  plan: [GitBranch, 'Plan'],
  spec: [FileText, 'Spec'],
}
export function RowIcon({ icon }: { icon: Row['icon'] }) {
  const [Icon, label] = ROW_ICONS[icon]
  return (
    <Icon
      size={14}
      strokeWidth={1.75}
      className={`wiki-ink-${icon}`}
      aria-label={label}
    />
  )
}

/** Open work as one bar, split by kind. Its length compares with `max` (square root, so small counts still show). */
export function MixBar({
  mix,
  max,
  width,
}: {
  mix: Mix
  max?: number
  width?: number
}) {
  const total = WORK_KINDS.reduce((n, [k]) => n + mix[k], 0)
  if (!total) return null
  return (
    <span className="wiki-mix" style={{ width }} aria-hidden>
      <span
        style={{
          width: max
            ? `${Math.max(9, 100 * Math.sqrt(total / max))}%`
            : '100%',
        }}
      >
        {WORK_KINDS.map(([k]) =>
          mix[k] ? (
            <i key={k} className={`wiki-fill-${k}`} style={{ flexGrow: mix[k] }} />
          ) : null,
        )}
      </span>
    </span>
  )
}
