# Solenne

A focused digital gifting experience that turns a personal photograph into a living ASCII portrait framed by blooming ASCII flowers, shared through a private permanent link.

## Architecture Overview

- **Frontend:** React + TypeScript + Vite (`src/`), deployed on Vercel with strict Content Security Policy and security headers (`vercel.json`).
- **Authentication:** Supabase Email/Password + Google OAuth + optional Cloudflare Turnstile CAPTCHA. Anonymous sign-in is disabled for creators.
- **Private Storage:** Uploaded photographs are verified server-side (magic bytes, dimensions, pixel limits, per-creator quotas) and stored in a private `experience-photos` bucket accessed only via short-lived signed URLs.
- **Database:** PostgreSQL + Row Level Security (`supabase/schema.sql`) with database-level workflow triggers, length/size constraints, and creator quotas.

## Setup

### 1. Supabase Database & Private Storage

1. Create a Supabase project.
2. Under **Authentication → Providers**, disable anonymous sign-ins and enable **Email** (and optionally **Google OAuth** with your Google Client ID/Secret and redirect URL `https://<your-domain>/create`).
3. Under **Authentication → Protection**, enable **Cloudflare Turnstile CAPTCHA** and set `VITE_TURNSTILE_SITE_KEY` in `.env.local` / Vercel.
4. Apply the schema migrations in `supabase/migrations/` (or [`supabase/schema.sql`](supabase/schema.sql) on a fresh database).

### 2. Deploy Supabase Edge Functions & Secrets

Deploy the backend functions in `supabase/functions/`:
- `upload-experience-photo` (validates magic bytes, dimensions, MIME type, and per-user quotas before writing to private `experience-photos`)
- `publish-gift` (validates creator ownership, draft photo, and publish rate limit before issuing a permanent UUID v4 shareable link)
- `get-gift` (returns published gifts and short-lived 15-minute signed photo URLs)
- `manage-gift` (creator-owned gift revocation and permanent deletion of rows + storage objects)

Set server-only secrets in Supabase (`supabase secrets set`):
- `ALLOWED_ORIGIN` (your Vercel production origin, e.g. `https://sollene-giftyourlovedones.vercel.app`)

### 3. Frontend Environment Variables (`.env.local` / Vercel)

Copy `.env.example` to `.env.local` and set:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_TURNSTILE_SITE_KEY` (optional, required if Supabase Auth CAPTCHA is enabled)

Never place `SUPABASE_SERVICE_ROLE_KEY` in any `VITE_*` variable or client file.

## Testing

```sh
npm test
npm run build
```
