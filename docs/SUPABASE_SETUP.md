# Supabase & Deployment Setup Guide

## 1. Supabase PostgreSQL & Storage Setup

1. Create a Supabase project (Free tier works for development and small pilots; monitor storage/egress and note that inactive Free projects pause after 7 days of inactivity and can be restored from the Supabase dashboard).
2. Open **SQL Editor** in your Supabase project and run the versioned migrations in order:
   - `supabase/migrations/0001_initial_schema.sql`
   - `supabase/migrations/0002_builtin_reference_status.sql`
   - `supabase/migrations/0003_phase4_quota_and_notes.sql`
3. Verify under **Storage** that the three private buckets exist (`public = false`):
   - `source-uploads`
   - `note-exports`
   - `formatting-references`
4. Copy your project credentials from **Project Settings -> API** into server-side environment variables (never prefix with `VITE_`):
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`

## 2. Environment Variables Required

Configure these in Google AI Studio Secrets (for development) and Vercel Project Environment Variables (for deployment):

- `GEMINI_API_KEY` — Server-side only Gemini API key
- `GEMINI_MODEL` — Text model ID (default: `gemini-3.1-flash-lite`, free-tier Flash-Lite for high daily API call limits)
- `SUPABASE_URL` — Supabase project URL
- `SUPABASE_ANON_KEY` — Supabase anon key
- `SUPABASE_SERVICE_ROLE_KEY` — Server-side service role key (never expose to browser)
- `DAILY_NOTE_QUOTA` — Default `6` successful generations per user per UTC day
- `SESSION_TTL_DAYS` — Default `14`

## 3. Vercel Compatibility & Plan Eligibility Notes

- `vercel.json` routes `/api/(.*)` to `api/index.ts` (Express app exported without calling `listen()`), while `server.ts` serves both `vite.middlewares` (dev) and `dist/` (production) for Google AI Studio.
- Heavy OCR (Tesseract.js + PDF.js) will run in the browser (Phase 3) to stay within Vercel serverless function duration limits.
- Direct-to-storage signed URLs will be used for file uploads so large payloads do not pass through serverless functions.
- **Important hosting disclosure:** Check Vercel's current Hobby plan terms before public release. Vercel Hobby is restricted to personal, non-commercial use. Public student deployment may require a paid Vercel Pro plan or an alternative eligible host.
