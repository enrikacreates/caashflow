import 'server-only'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as tables from './schema'
import * as relations from './relations'

const schema = { ...tables, ...relations }

// One small pool per server instance. Neon needs SSL; the local Docker Postgres doesn't.
const g = globalThis as unknown as { cfPool?: Pool }
const pool =
  g.cfPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
    ssl: process.env.DATABASE_URL?.includes('neon.tech') ? { rejectUnauthorized: true } : undefined,
  })
if (process.env.NODE_ENV !== 'production') g.cfPool = pool

export const db = drizzle(pool, { schema })
export { schema }
export type DB = typeof db
