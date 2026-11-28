# MCQ Test Portal (Supabase) — Complete Project Spec for Antigravity

> **Kaise use karein (Hinglish):**
> 1. Antigravity mein naya folder/workspace kholein (e.g. `mcq-portal`).
> 2. Is poori file ko us folder mein `SPEC.md` naam se save karein.
> 3. Agent ko yeh prompt dein: **"Read SPEC.md fully and build the whole project exactly as specified. Create all files listed in section 4. Do not skip the security rules in section 6."**
> 4. Supabase ka setup section 2 ke hisaab se khud karein (agent ye nahi kar sakta). **`service_role` key kabhi agent ya code ko na dein.**

---

## 1. Goal

A web app where students take an MCQ test:

- Student logs in, clicks **Start Test**, screen goes **fullscreen**.
- Tab switch / window blur / fullscreen exit is **detected**, warned, counted, and the test **auto-submits** after the max violations.
- Correct answers **never reach the student's browser**. Grading happens on the server (Supabase Postgres function).
- Teacher/Admin has a separate dashboard to add questions (form + CSV upload), manage tests, and view results.

Honest limitation (show this in the student instructions screen too): a normal browser **cannot block** opening other tabs; it can only detect and penalize. Real lockdown needs Safe Exam Browser or an Electron kiosk app (out of scope for v1).

## 2. Supabase setup (user does this manually)

1. supabase.com → New project → region **Mumbai (ap-south-1)** → save DB password.
2. SQL Editor → paste all SQL from **section 3** → Run.
3. Authentication → Providers → Email enabled. For easy testing turn off "Confirm email".
4. Sign up once in the app. Then run in SQL Editor (replace the email) to become teacher:
   ```sql
   update public.profiles set role = 'admin'
   where id = (select id from auth.users where email = 'TEACHER_EMAIL_HERE');
   ```
5. Project Settings → API → copy **Project URL** and **anon / publishable key** into `config.js`. Never use the `service_role` key anywhere in the frontend.
6. Deploy the folder (static) to Netlify / Vercel / GitHub Pages. Add the deployed URL in Authentication → URL Configuration → Site URL.

## 3. Database SQL (run once, in order)

```sql
create extension if not exists pgcrypto;

-- ---------- TABLES ----------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role text not null default 'student' check (role in ('student','admin')),
  created_at timestamptz not null default now()
);

create table public.tests (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  duration_minutes int not null default 30 check (duration_minutes > 0),
  max_violations int not null default 3 check (max_violations >= 0),
  is_active boolean not null default false,
  show_score boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.questions (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references public.tests(id) on delete cascade,
  position int not null default 0,
  question_text text not null,
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4),
  marks int not null default 1 check (marks > 0)
);
create index on public.questions(test_id, position);

-- Correct answers live ONLY here. Students have no policy on this table.
create table public.answer_keys (
  question_id uuid primary key references public.questions(id) on delete cascade,
  correct_index int not null check (correct_index between 0 and 3)
);

create table public.attempts (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references public.tests(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  score int,
  total int,
  violations int not null default 0,
  auto_submitted boolean not null default false,
  late boolean not null default false,
  answers jsonb,
  unique (test_id, user_id)            -- one attempt per student per test
);

-- ---------- HELPERS ----------
create or replace function public.is_admin() returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)));
  return new;
end $$;

create trigger on_auth_user_created
after insert on auth.users for each row execute function public.handle_new_user();

-- ---------- ROW LEVEL SECURITY ----------
alter table public.profiles    enable row level security;
alter table public.tests       enable row level security;
alter table public.questions   enable row level security;
alter table public.answer_keys enable row level security;
alter table public.attempts    enable row level security;

-- profiles: see own row; admin sees/edits all. Students cannot change their role.
create policy profiles_select on public.profiles for select using (id = auth.uid() or public.is_admin());
create policy profiles_admin  on public.profiles for all using (public.is_admin()) with check (public.is_admin());

-- tests: students see only active tests; admin everything
create policy tests_select on public.tests for select using (is_active or public.is_admin());
create policy tests_admin  on public.tests for all using (public.is_admin()) with check (public.is_admin());

-- questions + answer_keys: ADMIN ONLY. Students get questions via get_questions() RPC only.
create policy questions_admin   on public.questions   for all using (public.is_admin()) with check (public.is_admin());
create policy answer_keys_admin on public.answer_keys for all using (public.is_admin()) with check (public.is_admin());

-- attempts: student reads own; admin reads/deletes all. NO insert/update policy for students
-- (they can only change attempts through the RPC functions below).
create policy attempts_select on public.attempts for select using (user_id = auth.uid() or public.is_admin());
create policy attempts_delete on public.attempts for delete using (public.is_admin());

-- ---------- RPC FUNCTIONS ----------
-- 1) Start (or resume) an attempt. Deadline is decided by the SERVER clock.
create or replace function public.start_attempt(p_test_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.tests; a public.attempts;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  select * into t from public.tests where id = p_test_id and is_active;
  if not found then raise exception 'test_not_available'; end if;

  select * into a from public.attempts where test_id = p_test_id and user_id = auth.uid();
  if found then
    if a.submitted_at is not null then raise exception 'already_submitted'; end if;
  else
    insert into public.attempts (test_id, user_id) values (p_test_id, auth.uid()) returning * into a;
  end if;

  return jsonb_build_object(
    'attempt_id', a.id, 'title', t.title,
    'started_at', a.started_at,
    'deadline', a.started_at + make_interval(mins => t.duration_minutes),
    'server_now', now(),
    'duration_minutes', t.duration_minutes,
    'max_violations', t.max_violations);
end $$;

-- 2) Questions WITHOUT answers, only while an unfinished attempt exists.
create or replace function public.get_questions(p_test_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.attempts
                 where test_id = p_test_id and user_id = auth.uid() and submitted_at is null) then
    raise exception 'no_active_attempt';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', q.id, 'text', q.question_text,
                                        'options', q.options, 'marks', q.marks) order by q.position, q.id)
    from public.questions q where q.test_id = p_test_id), '[]'::jsonb);
end $$;

-- 3) Grade on the server. Client sends {question_id: chosen_original_index}.
create or replace function public.submit_attempt(
  p_test_id uuid, p_answers jsonb, p_violations int, p_auto boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a public.attempts; t public.tests; r record; s int := 0; tot int := 0; chosen int;
begin
  select * into a from public.attempts where test_id = p_test_id and user_id = auth.uid() for update;
  if not found then raise exception 'no_attempt'; end if;
  if a.submitted_at is not null then raise exception 'already_submitted'; end if;
  select * into t from public.tests where id = p_test_id;

  for r in
    select q.id, q.marks, k.correct_index
    from public.questions q join public.answer_keys k on k.question_id = q.id
    where q.test_id = p_test_id
  loop
    tot := tot + r.marks;
    if (p_answers ->> (r.id::text)) is not null then
      chosen := (p_answers ->> (r.id::text))::int;
      if chosen = r.correct_index then s := s + r.marks; end if;
    end if;
  end loop;

  update public.attempts set
    submitted_at = now(), score = s, total = tot,
    violations = greatest(coalesce(p_violations, 0), 0),
    auto_submitted = coalesce(p_auto, false),
    answers = p_answers,
    late = now() > a.started_at + make_interval(mins => t.duration_minutes) + interval '2 minutes'
  where id = a.id;

  return jsonb_build_object('submitted', true,
    'score', case when t.show_score then s end,
    'total', case when t.show_score then tot end);
end $$;

-- ---------- FUNCTION PERMISSIONS ----------
revoke all on function public.start_attempt(uuid)                      from public, anon;
revoke all on function public.get_questions(uuid)                      from public, anon;
revoke all on function public.submit_attempt(uuid, jsonb, int, boolean) from public, anon;
grant execute on function public.is_admin()                            to authenticated;
grant execute on function public.start_attempt(uuid)                   to authenticated;
grant execute on function public.get_questions(uuid)                   to authenticated;
grant execute on function public.submit_attempt(uuid, jsonb, int, boolean) to authenticated;
```

## 4. Tech stack and files to create

Plain static site, **no build step**, `@supabase/supabase-js` v2 via CDN (`https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2`). Mobile-friendly, light + dark mode, Hinglish/simple English UI text.

```
mcq-portal/
├── config.js        # SUPABASE_URL, SUPABASE_ANON_KEY (only these two)
├── shared.js        # supabase client, auth helpers, getProfile(), escapeHtml(), toast
├── style.css        # shared styles (CSS variables, dark mode via prefers-color-scheme)
├── index.html       # login/signup + student app (list tests, instructions, test, result)
├── student.js       # student logic (section 5)
├── admin.html       # teacher dashboard (redirects non-admins to index.html)
├── admin.js         # admin logic (section 5)
├── sample_questions.csv
├── README.md        # setup + deploy steps from section 2
└── .gitignore
```

## 5. Functional requirements

### 5.1 Auth (index.html)
- Email + password sign up (with Full name) and login via `supabase.auth`.
- After login read own `profiles.role`. Admin → link/button to `admin.html`. Student → test list.
- Logout button everywhere.

### 5.2 Student flow (student.js)
1. List tests from `tests` (RLS already returns only active ones). Show title, duration. If the student already has a submitted attempt (query own `attempts`), show "Submit ho chuka hai" (+ score if `show_score` and score not null) and disable Start.
2. **Instructions screen**: duration, number of rules, max violations, the honest note about browser limits, a **Start Test** button.
3. On click (must be a user gesture): `document.documentElement.requestFullscreen()`, then `rpc('start_attempt')`, then `rpc('get_questions')`. If fullscreen fails, show a message and do not start.
4. **Shuffle** question order and each question's option order on the client. Keep a map so answers are sent as the **original option index** (0–3). Persist nothing sensitive locally.
5. **Timer** uses `deadline` and `server_now` from `start_attempt`: compute offset = `server_now - Date.now()` once, then remaining = `deadline - (Date.now()+offset)`. At 0 → auto-submit. Refreshing the page must **resume** with the same deadline (call `start_attempt` again; it resumes) — it must never reset the clock.
6. UI: one question at a time, Prev/Next, Clear, question palette (answered/current), sticky top bar (title, timer, violations x/max), Submit with confirm showing attempted count.
7. **Anti-cheat detection** (active only during the test):
   - `document.visibilitychange` (hidden), `window.blur`, `fullscreenchange` (exited).
   - Debounce 1.5 s so one action isn't counted twice.
   - On violation: increment counter, show a full-screen overlay warning ("Violation x/max") with a button that re-enters fullscreen and returns to the test.
   - If violations > `max_violations` → auto-submit with `p_auto = true`.
   - Block right-click, copy, paste, cut, text selection on questions, F12, Ctrl+C/V/U/S/P, Ctrl+Shift+I/J. (Best-effort deterrent only.)
   - Warn on `beforeunload` during the test.
8. Submit: `rpc('submit_attempt', {p_test_id, p_answers, p_violations, p_auto})`. Exit fullscreen. Show "Test submit ho gaya"; show score only if the RPC returned one (`show_score` true), else "Result teacher release karenge".
9. Handle RPC errors by message: `already_submitted`, `test_not_available`, `no_active_attempt`, network errors (retry button on submit — do not lose answers; keep them in memory).

### 5.3 Admin dashboard (admin.js)
Guard: on load, if not logged in or `role != 'admin'`, redirect to `index.html`.

Tabs:
1. **Tests** — create/edit/delete a test: title, duration, max violations, `show_score`, `is_active` toggle. Select a test to manage its questions and results.
2. **Questions** (for the selected test)
   - Form: question, 4 options, correct option (A–D), marks. Save = insert into `questions`, then insert `answer_keys` row with the returned question id.
   - Edit and delete. List shows question, options and the marked correct answer (admin can see keys).
   - **CSV upload** + paste box. Columns: `Question,A,B,C,D,Correct,Marks` (header optional; quoted fields with commas must work; `Correct` is A/B/C/D; `Marks` defaults to 1). Show a preview and a count of valid/skipped rows before importing. Insert questions in a batch, then the answer keys in a batch.
   - Button to download `sample_questions.csv`.
3. **Results** (for the selected test) — table from `attempts` joined with `profiles.full_name`: name, score/total, attempted count, violations, auto-submitted?, late?, submitted time. Sort by score. **Export CSV** button. Button to **delete an attempt** (allows a student to retake; confirm first).
4. Show a clear message if an activated test has 0 questions.

## 6. Security rules (must follow)

- Frontend uses **only** the anon key. Never write or request the `service_role` key anywhere.
- Never `select` from `questions` or `answer_keys` in student code; students get questions only via `get_questions`.
- Never trust the client for score, time or attempt status — all are decided in SQL functions.
- Render all user/DB text with `textContent` or an `escapeHtml()` helper. Never `innerHTML` with raw DB values.
- Violation count is sent by the client, so treat it as informational only. Say so in README.
- Do not log answers or tokens to the console.
- `.gitignore` must exclude `.env`, `node_modules`, `.DS_Store`.

## 7. sample_questions.csv

```csv
Question,A,B,C,D,Correct,Marks
2 + 2 kitna hota hai?,3,4,5,6,B,1
Bharat ki rajdhani kya hai?,Mumbai,Kolkata,New Delhi,Chennai,C,1
"Water ka formula kya hai, simple?",H2O,CO2,O2,NaCl,A,2
```

## 8. Acceptance checklist (agent must self-verify, user will test)

- [ ] Student cannot read `answer_keys` or `questions` directly (query returns empty/denied in browser console).
- [ ] Network tab during the test never shows a correct answer or `correct_index`.
- [ ] Second `start_attempt` after submit fails with `already_submitted`.
- [ ] Refreshing mid-test resumes with the same remaining time.
- [ ] Switching tab / exiting fullscreen shows the warning and increments the counter; exceeding max auto-submits.
- [ ] Editing the score or time in dev tools has no effect on the stored result.
- [ ] CSV upload of the sample file adds 3 questions with correct keys.
- [ ] Non-admin opening `admin.html` is redirected.
- [ ] Layout works on a phone and in dark mode.

## 9. Future (not in v1)

Per-question negative marking, question images, random subset of questions per student, Safe Exam Browser / Electron kiosk wrapper for true lockdown, email/Google login options, webcam proctoring.
