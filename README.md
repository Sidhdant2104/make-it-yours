# Solenne

An immersive gifting experience built with React, Vite, TypeScript, Three.js, React Three Fiber, Framer Motion, and Supabase.

## Run locally

```sh
npm install
npm run dev
```

With no Supabase environment variables, gifts are stored in this browser's `localStorage`. This mode is useful for trying the creator, preview, and dashboard on one device; a local-only gift link is not available to other devices.

## Enable cross-device sharing

1. Create a Supabase project and enable anonymous sign-ins under **Authentication → Providers**.
2. Run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor.
3. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
4. Restart Vite. New gifts and photos will be saved to Supabase and public `/e/:slug` links will load on other devices.

The app uses anonymous Supabase Auth sessions for creator ownership. Creator rows can only be read by their owner; recipient links use opaque, cryptographically random tokens resolved through a single-row database function. Photo uploads are limited to 5 MB and uploads are restricted to the creator's folder. Photo files are delivered from a public bucket, so anyone who obtains a photo URL can fetch that image. Before opening anonymous creation to the public, configure CAPTCHA under Supabase Auth → Protection; otherwise automated visitors can create sessions and consume storage or database quota.

## Routes

- `/` landing page and interactive living dust portrait preview
- `/create` creator studio with live preview
- `/preview?slug=…` private creator preview
- `/e/:slug` public recipient experience
- `/dashboard` experiences created in this browser or Supabase session

`supabase/schema.sql` contains the experiences table, owner-only row-level policies, token-based lookup function, and image bucket setup. If the project was initialized with an earlier schema, run `supabase/security-hardening.sql` to rotate old gift links and remove broad public listing access. Social metadata is updated client-side for the recipient experience; production social crawlers that do not execute JavaScript will see the static metadata in `index.html`.
