-- ========================================================
-- ADD_SCHOOLS_TABLE.sql
-- Inter-school Competition: Schools Table & 2-Student Profiles
-- ========================================================

-- 1. Create schools table
CREATE TABLE IF NOT EXISTS public.schools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text UNIQUE NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- 2. Enable RLS on schools
ALTER TABLE public.schools ENABLE ROW LEVEL SECURITY;

-- 3. RLS Policies for schools
DROP POLICY IF EXISTS "Allow public read schools" ON public.schools;
CREATE POLICY "Allow public read schools" 
  ON public.schools 
  FOR SELECT 
  USING (true);

DROP POLICY IF EXISTS "Allow insert schools" ON public.schools;
CREATE POLICY "Allow insert schools" 
  ON public.schools 
  FOR INSERT 
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow delete schools" ON public.schools;
CREATE POLICY "Allow delete schools" 
  ON public.schools 
  FOR DELETE 
  USING (true);

-- 4. Seed default Vasai Virar schools
INSERT INTO public.schools (name)
VALUES 
  ('VVCMC School No. 1 (Virar)'),
  ('VVCMC School No. 2 (Vasai)'),
  ('VVCMC School No. 3 (Nallasopara)'),
  ('St. Augustine High School'),
  ('National English High School'),
  ('Carmel Convent High School'),
  ('Holy Cross High School'),
  ('Expert High School & Jr. College')
ON CONFLICT (name) DO NOTHING;

-- 5. Add school_name, student1_name, student2_name to profiles table
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS school_name text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS student1_name text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS student2_name text;

-- 6. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
