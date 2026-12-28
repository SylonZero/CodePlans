import { beforeAll } from 'vitest'
import { runMigrations } from '@/tests/helpers/db'
import { restrictedProductSuite } from './restricted-product.suite'

beforeAll(async () => {
  await runMigrations()
})

restrictedProductSuite('sqlite')
