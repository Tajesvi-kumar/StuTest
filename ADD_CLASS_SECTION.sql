-- ============================================================================
-- SQL Migration: Add Class & Section to Profiles
-- Run this in your Supabase SQL Editor:
-- https://supabase.com/dashboard/project/cwgstoqbgicowfdifmpi/sql/new
-- ============================================================================

-- 1. Add class_name and section columns to public.profiles if they don't already exist
ALTER TABLE public.profiles 
ADD COLUMN IF NOT EXISTS class_name text,
ADD COLUMN IF NOT EXISTS section text;

-- 2. Notify PostgREST to reload schema cache
NOTIFY pgrst, 'reload schema';
