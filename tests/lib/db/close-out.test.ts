import { beforeAll } from 'vitest'
import { runMigrations } from '@/tests/helpers/db'
import { closeOutSuite } from './close-out.suite'

beforeAll(async () => {
  await runMigrations()
})

closeOutSuite('sqlite')
