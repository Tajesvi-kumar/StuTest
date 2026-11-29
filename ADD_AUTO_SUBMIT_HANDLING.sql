-- =========================================================================
-- AUTO-SUBMIT & ABANDONED ATTEMPT HANDLING FOR EXAM PORTAL
-- Run this in Supabase SQL Editor if you want to optimize attempt policies
-- Project: https://supabase.com/dashboard/project/cwgstoqbgicowfdifmpi/sql/new
-- =========================================================================

-- 1. Ensure auto_submitted column exists in attempts
alter table public.attempts 
add column if not exists auto_submitted boolean not null default false;

-- 2. Performance index for active attempts
create index if not exists idx_attempts_active on public.attempts (test_id, user_id, submitted_at);

-- 3. Function to automatically finalize any abandoned attempts
create or replace function public.finalize_abandoned_attempt(p_test_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.attempts;
begin
  select * into a from public.attempts
  where test_id = p_test_id and user_id = auth.uid() and submitted_at is null;

  if not found then
    return jsonb_build_object('success', false, 'message', 'No active in-progress attempt found');
  end if;

  -- Call standard submit_attempt
  return public.submit_attempt(p_test_id, coalesce(a.answers, '{}'::jsonb), coalesce(a.violations, 0), true);
end $$;

grant execute on function public.finalize_abandoned_attempt(uuid) to authenticated;
