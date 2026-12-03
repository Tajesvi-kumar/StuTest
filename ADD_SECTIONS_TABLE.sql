-- ========================================================
-- ADD_SECTIONS_TABLE.sql
-- Run this in your Supabase SQL Editor to enable dynamic
-- Section management & sync across all devices!
-- ========================================================

-- 1. Create sections table
CREATE TABLE IF NOT EXISTS public.sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  position int DEFAULT 0,
  created_at timestamptz DEFAULT now()
);

-- 2. Enable Row Level Security (RLS)
ALTER TABLE public.sections ENABLE ROW LEVEL SECURITY;

-- 3. Allow everyone (public & students) to read sections list
DROP POLICY IF EXISTS "Allow public read sections" ON public.sections;
CREATE POLICY "Allow public read sections"
  ON public.sections
  FOR SELECT
  USING (true);

-- 4. Allow insert/update/delete
DROP POLICY IF EXISTS "Allow insert sections" ON public.sections;
CREATE POLICY "Allow insert sections"
  ON public.sections
  FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow update sections" ON public.sections;
CREATE POLICY "Allow update sections"
  ON public.sections
  FOR UPDATE
  USING (true);

DROP POLICY IF EXISTS "Allow delete sections" ON public.sections;
CREATE POLICY "Allow delete sections"
  ON public.sections
  FOR DELETE
  USING (true);

-- 5. Seed default sections (A, B, C, D)
INSERT INTO public.sections (name, position)
VALUES
  ('A', 1),
  ('B', 2),
  ('C', 3),
  ('D', 4)
ON CONFLICT (name) DO NOTHING;

-- 6. Ensure profiles table has class_name and section columns
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS class_name text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS section text;

-- 7. Reload schema cache for PostgREST
NOTIFY pgrst, 'reload schema';
