-- =========================================================================
-- COMPLETE BULLETPROOF 4-SET EXAM SYSTEM WITH SMART FALLBACK
-- Run this in Supabase SQL Editor: https://supabase.com/dashboard/project/cwgstoqbgicowfdifmpi/sql/new
-- =========================================================================

-- 1) Add set_name to questions table (Sets A, B, C, D, or ALL)
alter table public.questions 
add column if not exists set_name text not null default 'ALL' 
check (set_name in ('A','B','C','D','ALL'));

-- Ensure existing questions are visible to all students
update public.questions set set_name = 'ALL' where set_name = 'A' and not exists (select 1 from public.questions q2 where q2.set_name in ('B','C','D'));

-- 2) Add assigned_set to attempts table
alter table public.attempts 
add column if not exists assigned_set text not null default 'A' 
check (assigned_set in ('A','B','C','D'));

-- 3) Performance Indexes for 500+ Concurrent Students
create index if not exists idx_questions_test_set on public.questions(test_id, set_name);
create index if not exists idx_attempts_test_user on public.attempts(test_id, user_id);
create index if not exists idx_attempts_test_set on public.attempts(test_id, assigned_set);

-- 4) Round-Robin 4-Set Auto Allocation
create or replace function public.start_attempt(p_test_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t public.tests;
  a public.attempts;
  chosen_set text;
  attempt_count int;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  select * into t from public.tests where id = p_test_id and is_active;
  if not found then raise exception 'test_not_available'; end if;

  select * into a from public.attempts where test_id = p_test_id and user_id = auth.uid();
  if found then
    if a.submitted_at is not null then raise exception 'already_submitted'; end if;
  else
    select count(*) into attempt_count from public.attempts where test_id = p_test_id;
    chosen_set := case (attempt_count % 4)
      when 0 then 'A'
      when 1 then 'B'
      when 2 then 'C'
      else 'D'
    end;

    insert into public.attempts (test_id, user_id, assigned_set)
    values (p_test_id, auth.uid(), chosen_set)
    returning * into a;
  end if;

  return jsonb_build_object(
    'attempt_id', a.id,
    'title', t.title,
    'assigned_set', a.assigned_set,
    'started_at', a.started_at,
    'deadline', a.started_at + make_interval(mins => t.duration_minutes),
    'server_now', now(),
    'duration_minutes', t.duration_minutes,
    'max_violations', t.max_violations
  );
end $$;

-- 5) Serve questions for student's assigned set (with Smart Fallback to all questions if specific set is empty)
create or replace function public.get_questions(p_test_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.attempts;
  q_list jsonb;
begin
  select * into a from public.attempts
  where test_id = p_test_id and user_id = auth.uid() and submitted_at is null;

  if not found then
    raise exception 'no_active_attempt';
  end if;

  -- First, try to fetch questions belonging to student's assigned set or common ALL
  select jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'text', q.question_text,
      'options', q.options,
      'marks', q.marks,
      'set_name', q.set_name
    ) order by q.position, q.id
  ) into q_list
  from public.questions q
  where q.test_id = p_test_id 
    and (q.set_name = a.assigned_set or q.set_name = 'ALL');

  -- Smart Fallback: If no questions exist for this set, return all available questions in this test
  if q_list is null or jsonb_array_length(q_list) = 0 then
    select jsonb_agg(
      jsonb_build_object(
        'id', q.id,
        'text', q.question_text,
        'options', q.options,
        'marks', q.marks,
        'set_name', q.set_name
      ) order by q.position, q.id
    ) into q_list
    from public.questions q
    where q.test_id = p_test_id;
  end if;

  return coalesce(q_list, '[]'::jsonb);
end $$;

-- 6) Grade student's attempt
create or replace function public.submit_attempt(
  p_test_id uuid, p_answers jsonb, p_violations int, p_auto boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.attempts;
  t public.tests;
  r record;
  s int := 0;
  tot int := 0;
  chosen int;
  is_corr boolean;
  rev jsonb := '[]'::jsonb;
  has_set_questions boolean;
begin
  select * into a from public.attempts where test_id = p_test_id and user_id = auth.uid() for update;
  if not found then raise exception 'no_attempt'; end if;
  if a.submitted_at is not null then raise exception 'already_submitted'; end if;
  select * into t from public.tests where id = p_test_id;

  select exists (
    select 1 from public.questions 
    where test_id = p_test_id and (set_name = a.assigned_set or set_name = 'ALL')
  ) into has_set_questions;

  for r in
    select q.id, q.question_text, q.options, q.marks, q.position, q.set_name, k.correct_index
    from public.questions q join public.answer_keys k on k.question_id = q.id
    where q.test_id = p_test_id 
      and (not has_set_questions or q.set_name = a.assigned_set or q.set_name = 'ALL')
    order by q.position, q.id
  loop
    tot := tot + r.marks;
    chosen := null;
    is_corr := false;

    if (p_answers ->> (r.id::text)) is not null then
      chosen := (p_answers ->> (r.id::text))::int;
      if chosen = r.correct_index then
        s := s + r.marks;
        is_corr := true;
      end if;
    end if;

    if t.show_score then
      rev := rev || jsonb_build_array(jsonb_build_object(
        'id', r.id,
        'set_name', r.set_name,
        'question_text', r.question_text,
        'options', r.options,
        'marks', r.marks,
        'selected_index', chosen,
        'correct_index', r.correct_index,
        'is_correct', is_corr
      ));
    end if;
  end loop;

  update public.attempts set
    submitted_at = now(),
    score = s,
    total = tot,
    violations = greatest(coalesce(p_violations, 0), 0),
    auto_submitted = coalesce(p_auto, false),
    answers = p_answers,
    late = now() > a.started_at + make_interval(mins => t.duration_minutes) + interval '2 minutes'
  where id = a.id;

  return jsonb_build_object(
    'submitted', true,
    'assigned_set', a.assigned_set,
    'score', case when t.show_score then s end,
    'total', case when t.show_score then tot end,
    'review', case when t.show_score then rev else null end
  );
end $$;

-- 7) Review RPC
create or replace function public.get_attempt_review(p_test_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.attempts;
  t public.tests;
  r record;
  chosen int;
  is_corr boolean;
  rev jsonb := '[]'::jsonb;
  has_set_questions boolean;
begin
  select * into a from public.attempts
  where test_id = p_test_id and user_id = auth.uid() and submitted_at is not null;

  if not found then raise exception 'no_submitted_attempt'; end if;

  select * into t from public.tests where id = p_test_id;
  if not t.show_score and not public.is_admin() then
    raise exception 'results_hidden_by_instructor';
  end if;

  select exists (
    select 1 from public.questions 
    where test_id = p_test_id and (set_name = a.assigned_set or set_name = 'ALL')
  ) into has_set_questions;

  for r in
    select q.id, q.question_text, q.options, q.marks, q.position, q.set_name, k.correct_index
    from public.questions q join public.answer_keys k on k.question_id = q.id
    where q.test_id = p_test_id 
      and (not has_set_questions or q.set_name = a.assigned_set or q.set_name = 'ALL')
    order by q.position, q.id
  loop
    chosen := null;
    is_corr := false;

    if (a.answers ->> (r.id::text)) is not null then
      chosen := (a.answers ->> (r.id::text))::int;
      if chosen = r.correct_index then
        is_corr := true;
      end if;
    end if;

    rev := rev || jsonb_build_array(jsonb_build_object(
      'id', r.id,
      'set_name', r.set_name,
      'question_text', r.question_text,
      'options', r.options,
      'marks', r.marks,
      'selected_index', chosen,
      'correct_index', r.correct_index,
      'is_correct', is_corr
    ));
  end loop;

  return jsonb_build_object(
    'assigned_set', a.assigned_set,
    'score', a.score,
    'total', a.total,
    'violations', a.violations,
    'submitted_at', a.submitted_at,
    'review', rev
  );
end $$;

grant execute on function public.start_attempt(uuid)                      to authenticated;
grant execute on function public.get_questions(uuid)                      to authenticated;
grant execute on function public.submit_attempt(uuid, jsonb, int, boolean) to authenticated;
grant execute on function public.get_attempt_review(uuid)                   to authenticated;
