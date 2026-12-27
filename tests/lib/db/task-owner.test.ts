import { beforeAll } from 'vitest'
import { runMigrations } from '@/tests/helpers/db'
import { taskOwnerSuite } from './task-owner.suite'

beforeAll(async () => {
  await runMigrations()
})

taskOwnerSuite('sqlite')
