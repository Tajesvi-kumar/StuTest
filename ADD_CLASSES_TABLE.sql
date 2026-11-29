-- ========================================================
-- ADD_CLASSES_TABLE.sql
-- Run this in your Supabase SQL Editor to enable dynamic class
-- management and sync custom classes across all devices!
-- ========================================================

-- 1. Create classes table
CREATE TABLE IF NOT EXISTS public.classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  position int DEFAULT 0,
  created_at timestamptz DEFAULT now()
);

-- 2. Enable Row Level Security (RLS)
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;

-- 3. Allow everyone (public & students) to read classes list
DROP POLICY IF EXISTS "Allow public read classes" ON public.classes;
CREATE POLICY "Allow public read classes" 
  ON public.classes 
  FOR SELECT 
  USING (true);

-- 4. Allow insert/update/delete for authenticated users & anon
DROP POLICY IF EXISTS "Allow insert classes" ON public.classes;
CREATE POLICY "Allow insert classes" 
  ON public.classes 
  FOR INSERT 
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow update classes" ON public.classes;
CREATE POLICY "Allow update classes" 
  ON public.classes 
  FOR UPDATE 
  USING (true);

DROP POLICY IF EXISTS "Allow delete classes" ON public.classes;
CREATE POLICY "Allow delete classes" 
  ON public.classes 
  FOR DELETE 
  USING (true);

-- 5. Seed default classes (Class 1 to 10)
INSERT INTO public.classes (name, position)
VALUES 
  ('Class 1', 1),
  ('Class 2', 2),
  ('Class 3', 3),
  ('Class 4', 4),
  ('Class 5', 5),
  ('Class 6', 6),
  ('Class 7', 7),
  ('Class 8', 8),
  ('Class 9', 9),
  ('Class 10', 10)
ON CONFLICT (name) DO NOTHING;

-- 6. Reload schema cache for PostgREST
NOTIFY pgrst, 'reload schema';
