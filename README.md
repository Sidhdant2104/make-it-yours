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

The app uses anonymous Supabase Auth sessions for creator ownership. Public links can read only public experiences; the dashboard filters records to the current creator session. Photo uploads are limited to 5 MB and the bucket policies restrict uploads to the creator's folder.

## Routes

- `/` landing page and interactive living dust portrait preview
- `/create` creator studio with live preview
- `/preview?slug=…` private creator preview
- `/e/:slug` public recipient experience
- `/dashboard` experiences created in this browser or Supabase session

`supabase/schema.sql` contains the experiences table, row-level security policies, and public image bucket setup. Social metadata is updated client-side for the recipient experience; production social crawlers that do not execute JavaScript will see the static metadata in `index.html`.
