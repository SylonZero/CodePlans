import { beforeAll } from 'vitest'
import { runMigrations } from '@/tests/helpers/db'
import { recordProposalsSuite } from './record-proposals.suite'

beforeAll(async () => {
  await runMigrations()
})

recordProposalsSuite('sqlite')
