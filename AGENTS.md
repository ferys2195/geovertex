<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Mandatory Architecture Rules
- Setiap kali membuat file baru, mengubah struktur folder, merestrukturisasi kode, atau menambahkan fitur baru, AI WAJIB membaca dan mematuhi aturan arsitektur di [ARCHITECTURE.md](ARCHITECTURE.md).
- Jangan melanggar batas arsitektur (seperti pemisahan layer, fitur modular, atau aturan impor) yang didefinisikan di `ARCHITECTURE.md`.
- Jika terdapat ketidakjelasan atau potensi konflik arsitektur, jelaskan dan tanyakan kepada pengguna terlebih dahulu sebelum mengeksekusi.
- **Important:** `ARCHITECTURE.md` is partly stale. It still describes the older static portfolio (`about/`, `projects/`, `contact/`, `lib/data/`), while this repo is GeoVertex, a Supabase-backed GIS SaaS. Follow its layering, public-API, Server Component, SSOT/DRY, and no-`any` rules, but use the real structure below instead of creating old portfolio folders.

# Actual Repo Map
- App routes: `/` (`features/home`), `/login` (`features/auth`), `/dashboard` (`features/dashboard`), `/project/[id]` (`features/project`); API routes `app/api/invite`, `app/api/keep-alive`, and `app/auth/callback` (Supabase OAuth code exchange).
- Feature public API: cross-feature and `app/` imports must go through `features/*/index.ts`; internal files use relative imports. Shared global code lives in `lib/` (`supabase/`, `export/`, `email/`, `gis/`, `templates.ts`, `types.ts`).
- Project editor is client-heavy: `features/project/store/useProjectStore.ts` (Zustand) is the central state; side effects/Supabase/GIS calculations/Leaflet events live in `features/project/hooks/`; UI components read/update the store.
- `features/project/constants/mapLayers.config.ts` defines basemaps (OSM default, Esri satellite, Google satellite, OpenTopoMap). Edit this config rather than hard-coding tile URLs.
- Top-level `components/*` modals/shells (`ExportModal`, `ShareModal`, `Sidebar`, `Navbar`, etc.) are legacy duplicates; use `features/project/components/`. Exceptions still used: `components/MapContainer.tsx` (home sandbox) and `components/theme-provider.tsx` (root layout).
- `@/lib/gis` is the canonical GIS barrel (area/length, UTM conversion, GPX parsing). Top-level `lib/gisCalc.ts`, `lib/gpx.ts`, `lib/utm.ts` are thin re-export shims.

# Commands & Verification
- `npm install` then `npm run dev` (`http://localhost:3000`).
- Checks: `npm run typecheck` (`tsc --noEmit`, strict), `npm run lint`, `npm run build`.
- No test script or test framework is configured; verify with typecheck/lint/build plus manual browser flows from `DEV_GUIDE.md`.
- ESLint warns at 250 lines/file, 100 lines/function, 100 chars/line. Prettier config uses `semi: false`, `printWidth: 80`, and Tailwind class sorting; `npm run format` rewrites all `**/*.{ts,tsx}`, so prefer formatting only touched files to avoid huge diffs.
- Keep new user-facing copy in Indonesian (matches existing UI); code comments are mixed Indonesian/English.

# Environment & Demo Behavior
- Copy `.env.example` to `.env.local`. Required for cloud/auth: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Missing Supabase vars silently fall back to placeholder credentials in `lib/supabase/*`, so real auth/DB failures may look like empty data.
- Offline demo mode is controlled by `isDevModeAllowed()` in `lib/utils.ts`: enabled when `NODE_ENV !== "production"` or `NEXT_PUBLIC_ALLOW_DEMO_MODE=true`. In demo/no-session mode `/dashboard` uses mock projects (`demo-proj-*`) and `/project/[id]` uses an in-memory demo project; production redirects unauthenticated users to `/login` and hides the demo button. Do not loosen this guard.
- Database schema is manual: paste `supabase/schema.sql` into the Supabase SQL editor (enables PostGIS, creates `profiles`, `projects`, `project_members`, `map_features`, RLS policies, and signup trigger). There is no migration/CLI setup.
- `app/api/invite` uses Resend only when `RESEND_API_KEY` is set; otherwise it logs a mock email. Resend's `onboarding@resend.dev` sandbox restriction is intentionally treated as a simulated success. `NEXT_PUBLIC_APP_URL` is used for invite links.
- `app/api/keep-alive` is invoked daily by Vercel Cron (`vercel.json`, `0 3 * * *`) to prevent Supabase Free Plan auto-pause; it requires `Authorization: Bearer $CRON_SECRET` and returns 401 without it. Keep this check and `dynamic = "force-dynamic"`.

# GIS / Data Gotchas
- Client feature coordinates in `MapFeatureExportData.latLngs` are `[lat, lng]`; GeoJSON/PostGIS payloads are `[lng, lat]`. Conversion happens in `useAutoSave.ts` and `useProjectInit.ts` — do not mix orientations.
- Imported GPX features are temporary by design (`isTemporary: true`), persisted only in `localStorage` under `geovertex_gpx_temp_<projectId>` via `features/project/utils/gpxLocalStorage.ts`, and excluded from Supabase auto-save. They only become DB rows after explicit promotion; never auto-save temp GPX.
- Auto-save (`features/project/hooks/useAutoSave.ts`) debounces 2s, deletes removed IDs, upserts `map_features` with real UUIDs, and skips `demo-proj*` projects/loading state. Preserve those guards.
- Docs: `DEV_GUIDE.md` (offline demo walkthrough), `DEPLOY_GUIDE.md` (Supabase/OAuth/Vercel/cron setup), `issue.md` (GPX temporary-layer design), `geovertex_saas_prd.md` (product spec). Some README claims (CartoDB basemaps, old feature list) are outdated; trust code/config.
