import { defineConfig } from 'drizzle-kit'

// Migrations live in git (./drizzle). Locally DATABASE_URL is the Docker Postgres
// (npm run db:local); production is Caashflow's own Neon project. Never point this at
// Neon while developing.
export default defineConfig({
  schema: './lib/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL! },
})
