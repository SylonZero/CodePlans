import { beforeAll } from 'vitest'
import { runMigrations } from '@/tests/helpers/db'
import { capabilityDeliveriesSuite } from './capability-deliveries.suite'

beforeAll(async () => {
  await runMigrations()
})

capabilityDeliveriesSuite('sqlite')
