# HIMS local PostgreSQL with Docker Compose

This repository uses a hybrid database setup:

- **Local development:** PostgreSQL 16 in Docker Compose.
- **Production on Vercel:** Supabase-hosted PostgreSQL through `DATABASE_URL`.
- **Authentication:** Supabase Auth remains the identity provider in both environments.
- **ORM:** Drizzle uses the same schema definitions in `src/db/schema.ts`.

Docker Compose in this repository runs PostgreSQL only. It does not run the Vercel application or replace Supabase Auth.

## Requirements

- Docker Desktop (Windows/macOS) or Docker Engine + Compose plugin (Linux)
- Node.js and npm
- Git

## First-time local setup

1. Copy `.env.example` to `.env` in the repository root.
2. Keep the sample local PostgreSQL settings for a disposable development database, or change the password. If you change `POSTGRES_PASSWORD`, update the password in `DATABASE_URL` too. URL-encode special characters in the URL password.
3. Start PostgreSQL:

   ```bash
   npm run db:up
   ```

4. Confirm the container is healthy:

   ```bash
   npm run db:status
   docker compose logs postgres
   ```

5. Initialize the local database schema once:

   **PowerShell**
   ```powershell
   Get-Content -Raw .\supabase\schema.sql | docker compose exec -T postgres psql -U hims_user -d hims
   ```

   **macOS / Linux / Git Bash**
   ```bash
   docker compose exec -T postgres psql -U hims_user -d hims < supabase/schema.sql
   ```

   These commands use the default sample user/database from `.env.example`. If you changed them, substitute your values. The SQL file is designed to create the HIMS application tables; run it against a fresh local database.

6. Install dependencies if needed and start the API/frontend:

   ```bash
   npm install
   npm run dev
   ```

The local backend reads `DATABASE_URL` from `.env`. Supabase Auth still requires valid `SUPABASE_URL` and `SUPABASE_ANON_KEY` values. The Vite client also uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as configured by the application.

## Useful commands

| Command | Purpose |
| --- | --- |
| `npm run db:up` | Start local PostgreSQL in the background |
| `npm run db:down` | Stop the container; preserve the data volume |
| `npm run db:status` | Show container status |
| `npm run db:logs` | Follow PostgreSQL logs |
| `npm run db:generate` | Generate Drizzle migration files from schema changes |
| `npm run db:migrate` | Apply generated Drizzle migrations |
| `npm run db:studio` | Open Drizzle Studio |

Do not run `docker compose down -v` unless you intentionally want to permanently delete the local PostgreSQL data volume.

## Production on Vercel

Do not use `localhost` or the Docker connection string in Vercel.

In Vercel Project Settings → Environment Variables, set:

- `DATABASE_URL`: the PostgreSQL connection string from Supabase (use Supabase's transaction pooler for the Vercel serverless API).
- `SUPABASE_URL` and `SUPABASE_ANON_KEY`: the Supabase project URL and public anon/publishable key used by the server authentication verifier.
- `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`: the matching public Supabase values used by the browser application, if required by the current Vite configuration.

Apply variables to Production (and Preview if you deploy preview builds), then redeploy. Never commit `.env`, database passwords, service-role keys, or production connection strings.

## Data separation

The local Docker database and Supabase production database are separate databases. Local test data does not automatically appear in production, and production data is not copied to local Docker. Use deliberate, secured backup/restore procedures if data needs to be moved.
