'use client'
import { useState } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { motion } from 'motion/react'
import type { RegisterTab } from '@/lib/wiki/atlas'
import { WikiRow } from './row'

const FIRST = 10

export function WorkRegister({ tabs }: { tabs: RegisterTab[] }) {
  const [tab, setTab] = useState<string>(
    (tabs.find((t) => t.rows.length) ?? tabs[0]).id,
  )
  const [all, setAll] = useState(false)
  return (
    <Tabs.Root
      value={tab}
      onValueChange={(next) => {
        setTab(next)
        setAll(false)
      }}
    >
      <Tabs.List className="wiki-tabs" aria-label="Work register">
        {tabs.map((t) => (
          <Tabs.Trigger
            key={t.id}
            value={t.id}
            className={t.count ? 'wiki-tab' : 'wiki-tab wiki-tab-zero'}
          >
            <span className="wiki-tab-label">{t.label}</span>
            <b>{t.count}</b>
            <span className="wiki-tab-note">{t.note}</span>
            {tab === t.id && (
              <motion.i
                layoutId="wiki-tab-line"
                className="wiki-tab-line"
                transition={{ type: 'spring', duration: 0.35, bounce: 0.1 }}
              />
            )}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {tabs.map((t) => (
        <Tabs.Content key={t.id} value={t.id}>
          {(all ? t.rows : t.rows.slice(0, FIRST)).map((r) => (
            <WikiRow key={r.key} row={r} />
          ))}
          {!t.rows.length && <p className="wiki-none">{t.empty}</p>}
          {!all && t.rows.length > FIRST && (
            <button className="wiki-more" onClick={() => setAll(true)}>
              Show all {t.rows.length}
            </button>
          )}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  )
}
