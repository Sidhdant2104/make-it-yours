# Solenne

An authenticated digital gifting experience built with React, Vite, TypeScript, WebGL ASCII shaders, MediaPipe Vision, and Supabase.

## Run locally

```sh
npm install
npm run dev
```

## Security & Backend Setup (Required)

Solenne fails closed when Supabase is not configured. Creators must sign in with an email/password or Google account; recipients open published `/e/:slug` gifts without an account.

### 1. Supabase Database & Private Storage

1. Create a Supabase project.
2. Under **Authentication → Providers**, disable anonymous sign-ins and enable **Email** (and optionally **Google OAuth** with your Google Client ID/Secret and redirect URL `https://<your-domain>/create`).
3. Under **Authentication → Protection**, enable **Cloudflare Turnstile CAPTCHA** and set `VITE_TURNSTILE_SITE_KEY` in `.env.local` / Vercel.
4. Run [`supabase/schema.sql`](supabase/schema.sql) (or [`supabase/migrations/20261211155137_security_hardening_and_ads.sql`](supabase/migrations/20261211155137_security_hardening_and_ads.sql) for existing deployments) in the Supabase SQL Editor.

### 2. Deploy Supabase Edge Functions & Secrets

Deploy the backend functions in `supabase/functions/`:
- `upload-experience-photo` (validates magic bytes, dimensions, MIME type, and per-user quotas before writing to private `experience-photos`)
- `create-reward-session` (issues unique nonces bound to authenticated creator + draft)
- `gam-ssv-callback` (verifies Google Ad Manager / AdMob ECDSA-SHA256 SSV callbacks idempotently)
- `publish-gift` (consumes verified reward transaction and publishes UUID v4 slug)
- `get-gift` (returns published gifts and short-lived 15-minute signed photo URLs)
- `manage-gift` (creator-owned gift revocation and permanent deletion of rows + storage objects)

Set server-only secrets in Supabase (`supabase secrets set`):
- `GAM_REWARDED_AD_UNIT_PATH` (e.g. `/1234567/solenne_rewarded_unlock`)
- `ALLOWED_ORIGIN` (your Vercel production origin, e.g. `https://solenne.vercel.app`)

### 3. Google Ad Manager Rewarded Ads

1. Create a Rewarded Ad unit in Google Ad Manager and configure Server-Side Verification (SSV) pointing to:
   `https://<project>.supabase.co/functions/v1/gam-ssv-callback`
2. Set `VITE_GAM_AD_UNIT_PATH` in `.env.local` and Vercel environment variables, and `GAM_REWARDED_AD_UNIT_PATH` in Supabase Edge Function secrets.
3. Link generation stays locked until the backend verifies the SSV callback signature and updates `reward_transactions`.

### 4. Frontend Environment Variables (`.env.local` / Vercel)

Copy `.env.example` to `.env.local` and set:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_TURNSTILE_SITE_KEY` (optional, required if Supabase Auth CAPTCHA is enabled)
- `VITE_GAM_AD_UNIT_PATH`

Never place `SUPABASE_SERVICE_ROLE_KEY` in any `VITE_*` variable or client file.

## Testing

```sh
npm test
npm run build
```
