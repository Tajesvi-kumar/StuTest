-- ============================================================================
-- SQL Migration: Add Target Class to Tests (Class 1 to Class 10 Support)
-- Run this in your Supabase SQL Editor:
-- https://supabase.com/dashboard/project/cwgstoqbgicowfdifmpi/sql/new
-- ============================================================================

-- 1. Add target_class column to public.tests
ALTER TABLE public.tests
ADD COLUMN IF NOT EXISTS target_class text NOT NULL DEFAULT 'ALL';

-- 2. Add class_name and section to public.profiles if not present
ALTER TABLE public.profiles
ADD COLUMN IF NOT EXISTS class_name text,
ADD COLUMN IF NOT EXISTS section text;

-- 3. Notify PostgREST schema cache to refresh
NOTIFY pgrst, 'reload schema';
