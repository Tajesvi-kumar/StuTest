-- =========================================================================
-- UPDATE: Add Question Solutions & Review Capabilities to Exam Portal
-- Run this in Supabase SQL Editor: https://supabase.com/dashboard/project/cwgstoqbgicowfdifmpi/sql/new
-- =========================================================================

-- 1) Update submit_attempt to include full question-by-question review in response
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
begin
  select * into a from public.attempts where test_id = p_test_id and user_id = auth.uid() for update;
  if not found then raise exception 'no_attempt'; end if;
  if a.submitted_at is not null then raise exception 'already_submitted'; end if;
  select * into t from public.tests where id = p_test_id;

  for r in
    select q.id, q.question_text, q.options, q.marks, q.position, k.correct_index
    from public.questions q join public.answer_keys k on k.question_id = q.id
    where q.test_id = p_test_id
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
    'score', case when t.show_score then s end,
    'total', case when t.show_score then tot end,
    'review', case when t.show_score then rev else null end
  );
end $$;

-- 2) Create get_attempt_review RPC so students can view review from dashboard anytime
create or replace function public.get_attempt_review(p_test_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.attempts;
  t public.tests;
  r record;
  chosen int;
  is_corr boolean;
  rev jsonb := '[]'::jsonb;
begin
  select * into a from public.attempts
  where test_id = p_test_id and user_id = auth.uid() and submitted_at is not null;

  if not found then raise exception 'no_submitted_attempt'; end if;

  select * into t from public.tests where id = p_test_id;
  if not t.show_score and not public.is_admin() then
    raise exception 'results_hidden_by_instructor';
  end if;

  for r in
    select q.id, q.question_text, q.options, q.marks, q.position, k.correct_index
    from public.questions q join public.answer_keys k on k.question_id = q.id
    where q.test_id = p_test_id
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
      'question_text', r.question_text,
      'options', r.options,
      'marks', r.marks,
      'selected_index', chosen,
      'correct_index', r.correct_index,
      'is_correct', is_corr
    ));
  end loop;

  return jsonb_build_object(
    'score', a.score,
    'total', a.total,
    'violations', a.violations,
    'submitted_at', a.submitted_at,
    'review', rev
  );
end $$;

-- Permissions
grant execute on function public.submit_attempt(uuid, jsonb, int, boolean) to authenticated;
grant execute on function public.get_attempt_review(uuid)                   to authenticated;
