-- ============================================================================
-- Easy Roll — College Classroom Attendance Database Schema & Security (Supabase)
-- Run this entire script in your Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- 1. User Profiles (Role is ALWAYS assigned server-side; defaults to 'student')
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role text not null default 'student' check (role in ('admin', 'faculty', 'student')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_role text not null default 'student' check (requested_role in ('student', 'faculty')),
  department text not null default '',
  semester text not null default '',
  subject text not null default '',
  roll_no text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.profiles add column if not exists status text not null default 'pending' check (status in ('pending', 'approved', 'rejected'));
alter table public.profiles add column if not exists requested_role text not null default 'student' check (requested_role in ('student', 'faculty'));
alter table public.profiles add column if not exists department text not null default '';
alter table public.profiles add column if not exists semester text not null default '';
alter table public.profiles add column if not exists subject text not null default '';
alter table public.profiles add column if not exists roll_no text not null default '';
update public.profiles set status = 'approved' where role = 'admin';

-- Trigger: auto-create profile on signup, forcing role = 'student' and status = 'pending'
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req text;
begin
  v_req := case
    when lower(coalesce(new.raw_user_meta_data ->> 'requested_role', '')) = 'faculty' then 'faculty'
    else 'student'
  end;
  insert into public.profiles (id, email, full_name, role, status, requested_role, department, semester, subject, roll_no)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, ''), '@', 1)),
    'student',
    'pending',
    v_req,
    coalesce(new.raw_user_meta_data ->> 'department', ''),
    coalesce(new.raw_user_meta_data ->> 'semester', ''),
    coalesce(new.raw_user_meta_data ->> 'subject', ''),
    coalesce(new.raw_user_meta_data ->> 'roll_no', '')
  )
  on conflict (id) do update
    set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 2. Institution & Attendance Settings (singleton row id = 1)
create table if not exists public.app_settings (
  id int primary key check (id = 1),
  institution text not null default 'My College',
  department text not null default 'Department',
  term text not null default 'Fall 2026',
  instructor text not null default 'Faculty',
  default_threshold numeric(5,2) not null default 75 check (default_threshold > 0 and default_threshold <= 100),
  late_weight numeric(3,2) not null default 1 check (late_weight in (0, 0.5, 1)),
  excused_policy text not null default 'exclude' check (excused_policy in ('exclude', 'present')),
  campus_lat double precision,
  campus_lng double precision,
  campus_radius_m int not null default 200 check (campus_radius_m between 20 and 5000),
  updated_at timestamptz not null default now()
);
alter table public.app_settings add column if not exists campus_lat double precision;
alter table public.app_settings add column if not exists campus_lng double precision;
alter table public.app_settings add column if not exists campus_radius_m int not null default 200;

insert into public.app_settings (id, institution, department, term, instructor)
values (1, 'National Institute of Electronics and Information Technology', '', 'Fall 2026', 'Faculty')
on conflict (id) do nothing;

-- 2b. College Departments (shared across Courses, Take Attendance, Faculty & CRs)
create table if not exists public.departments (
  name text primary key,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

insert into public.departments (name) values
  ('Information Technology'),
  ('Electronics & Communication'),
  ('Electrical Engineering'),
  ('Mechanical Engineering'),
  ('Civil Engineering'),
  ('Data Science & AI'),
  ('Mathematics & Humanities'),
  ('Business Administration')
on conflict (name) do nothing;

-- 3. Courses
create table if not exists public.courses (
  id text primary key,
  code text not null,
  semester text not null default '',
  department text not null default '',
  faculty_name text not null default '',
  faculty_email text not null default '',
  title text not null,
  room text not null default '',
  schedule text not null default '',
  credits int not null default 4,
  threshold numeric(5,2) not null default 75 check (threshold > 0 and threshold <= 100),
  default_slot text not null default 'Lecture 1 (09:00)',
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.courses add column if not exists semester text not null default '';
alter table public.courses add column if not exists department text not null default '';
alter table public.courses add column if not exists faculty_name text not null default '';
alter table public.courses add column if not exists faculty_email text not null default '';

-- 4. Students Enrolled per Course
create table if not exists public.students (
  id text primary key,
  course_id text not null references public.courses (id) on delete cascade,
  roll text not null,
  name text not null,
  email text not null default '',
  year text not null default '',
  created_at timestamptz not null default now(),
  unique (course_id, roll)
);
create index if not exists idx_students_course_id on public.students (course_id);

-- 5. Course-level Class CR Assignments (Faculty assign CRs by department, name & email)
create table if not exists public.course_editors (
  id uuid primary key default gen_random_uuid(),
  course_id text not null references public.courses (id) on delete cascade,
  user_id uuid references auth.users (id) on delete cascade,
  cr_name text not null default '',
  department text not null default '',
  semester text not null default '',
  email text not null,
  role text not null default 'cr' check (role in ('cr')),
  assigned_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (course_id, email)
);
alter table public.course_editors add column if not exists cr_name text not null default '';
alter table public.course_editors add column if not exists department text not null default '';
alter table public.course_editors add column if not exists semester text not null default '';
create index if not exists idx_course_editors_course on public.course_editors (course_id);
create index if not exists idx_course_editors_email on public.course_editors (lower(email));
create index if not exists idx_course_editors_dept on public.course_editors (department);

-- 6. Attendance Sessions (records & notes stored as JSONB keyed by student.id)
create table if not exists public.sessions (
  id text primary key,
  course_id text not null references public.courses (id) on delete cascade,
  date date not null,
  slot text not null,
  topic text not null default '',
  records jsonb not null default '{}'::jsonb,
  notes jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (course_id, date, slot)
);
create index if not exists idx_sessions_course_date on public.sessions (course_id, date);

-- 6b. Main Attendance (Day Attendance) — strictly SEPARATE from subject-wise sessions
create table if not exists public.daily_attendance (
  id text primary key,
  department text not null default '',
  semester text not null default '',
  date date not null,
  notes_header text not null default '',
  records jsonb not null default '{}'::jsonb,
  notes jsonb not null default '{}'::jsonb,
  students_meta jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (department, semester, date)
);
create index if not exists idx_daily_attendance_date on public.daily_attendance (date, department, semester);

-- 6c. Master Department-wise Student Directory (Admin-managed in Settings)
create table if not exists public.student_directory (
  id text primary key,
  department text not null default '',
  semester text not null default '',
  roll text not null,
  name text not null,
  gender text not null default '',
  caste text not null default '',
  email text not null default '',
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (department, roll)
);
create index if not exists idx_student_directory_dept_sem on public.student_directory (department, semester);

-- 7. Live GPS + Camera Check-In Windows (created by Faculty or Class CR)
create table if not exists public.checkin_sessions (
  id text primary key,
  course_id text not null references public.courses (id) on delete cascade,
  date date not null,
  slot text not null,
  code text not null,
  expires_at timestamptz not null,
  is_active boolean not null default true,
  require_gps boolean not null default true,
  require_camera boolean not null default true,
  campus_lat double precision,
  campus_lng double precision,
  campus_radius_m int not null default 200,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists idx_checkin_sessions_course on public.checkin_sessions (course_id, is_active);

-- 8. Student Check-In Proofs (GPS coordinates + watermarked live camera selfie)
create table if not exists public.checkin_submissions (
  id text primary key,
  checkin_session_id text not null references public.checkin_sessions (id) on delete cascade,
  course_id text not null references public.courses (id) on delete cascade,
  student_id text not null references public.students (id) on delete cascade,
  submitted_by uuid references auth.users (id) on delete set null,
  student_roll text not null,
  student_name text not null,
  lat double precision,
  lng double precision,
  accuracy_m double precision,
  distance_m double precision,
  within_geofence boolean not null default false,
  photo_data_url text,
  code_entered text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (checkin_session_id, student_id)
);
create index if not exists idx_checkin_sub_session on public.checkin_submissions (checkin_session_id);
create index if not exists idx_checkin_sub_course on public.checkin_submissions (course_id);

-- ============================================================================
-- Helper Security Functions (SECURITY DEFINER avoids recursive RLS checks)
-- ============================================================================

create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_user_role() = 'admin', false);
$$;

create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select status = 'approved' or role = 'admin' from public.profiles where id = auth.uid()),
    false
  );
$$;

create or replace function public.is_faculty()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    public.current_user_role() in ('admin', 'faculty') and public.is_approved(),
    false
  );
$$;

create or replace function public.is_course_cr(p_course_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_approved() and exists (
    select 1
    from public.course_editors ce
    where ce.course_id = p_course_id
      and (
        ce.user_id = auth.uid()
        or lower(ce.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      )
  );
$$;

create or replace function public.can_edit_attendance(p_course_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_faculty() or public.is_course_cr(p_course_id);
$$;

-- ============================================================================
-- Row Level Security (RLS) Policies
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.app_settings enable row level security;
alter table public.departments enable row level security;
alter table public.daily_attendance enable row level security;
alter table public.student_directory enable row level security;
alter table public.courses enable row level security;
alter table public.students enable row level security;
alter table public.course_editors enable row level security;
alter table public.sessions enable row level security;
alter table public.checkin_sessions enable row level security;
alter table public.checkin_submissions enable row level security;

-- PROFILES
drop policy if exists "profiles_select_self_or_faculty" on public.profiles;
create policy "profiles_select_self_or_faculty" on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_faculty());

drop policy if exists "profiles_update_own_name" on public.profiles;
create policy "profiles_update_own_name" on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (
    id = auth.uid()
    and role = (select role from public.profiles where id = auth.uid())
    and status = (select status from public.profiles where id = auth.uid())
  );

drop policy if exists "profiles_admin_update_role" on public.profiles;
create policy "profiles_admin_update_role" on public.profiles
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- APP SETTINGS (authenticated read, faculty/admin write)
drop policy if exists "settings_select_auth" on public.app_settings;
create policy "settings_select_auth" on public.app_settings
  for select to authenticated
  using (public.is_approved());

drop policy if exists "settings_write_faculty" on public.app_settings;
create policy "settings_write_faculty" on public.app_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- DEPARTMENTS (authenticated read, faculty/admin write)
drop policy if exists "departments_select_auth" on public.departments;
create policy "departments_select_auth" on public.departments
  for select to authenticated
  using (public.is_approved());

drop policy if exists "departments_insert_faculty" on public.departments;
create policy "departments_insert_faculty" on public.departments
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists "departments_delete_faculty" on public.departments;
create policy "departments_delete_faculty" on public.departments
  for delete to authenticated
  using (public.is_admin());

-- DAILY / MAIN ATTENDANCE (separate from subject-wise sessions)
drop policy if exists "daily_attendance_select_auth" on public.daily_attendance;
create policy "daily_attendance_select_auth" on public.daily_attendance
  for select to authenticated
  using (public.is_approved());

drop policy if exists "daily_attendance_insert_editors" on public.daily_attendance;
create policy "daily_attendance_insert_editors" on public.daily_attendance
  for insert to authenticated
  with check (
    public.is_faculty()
    or (
      public.is_approved()
      and exists (
        select 1 from public.course_editors ce
        where (ce.user_id = auth.uid() or lower(ce.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
          and (ce.department = '' or ce.department = public.daily_attendance.department or public.daily_attendance.department = '')
          and (ce.semester = '' or ce.semester = public.daily_attendance.semester or public.daily_attendance.semester = '')
      )
    )
  );

drop policy if exists "daily_attendance_update_editors" on public.daily_attendance;
create policy "daily_attendance_update_editors" on public.daily_attendance
  for update to authenticated
  using (
    public.is_faculty()
    or (
      public.is_approved()
      and exists (
        select 1 from public.course_editors ce
        where (ce.user_id = auth.uid() or lower(ce.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
          and (ce.department = '' or ce.department = public.daily_attendance.department or public.daily_attendance.department = '')
          and (ce.semester = '' or ce.semester = public.daily_attendance.semester or public.daily_attendance.semester = '')
      )
    )
  )
  with check (
    public.is_faculty()
    or (
      public.is_approved()
      and exists (
        select 1 from public.course_editors ce
        where (ce.user_id = auth.uid() or lower(ce.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
          and (ce.department = '' or ce.department = public.daily_attendance.department or public.daily_attendance.department = '')
          and (ce.semester = '' or ce.semester = public.daily_attendance.semester or public.daily_attendance.semester = '')
      )
    )
  );

drop policy if exists "daily_attendance_delete_faculty" on public.daily_attendance;
create policy "daily_attendance_delete_faculty" on public.daily_attendance
  for delete to authenticated
  using (public.is_faculty());

-- STUDENT DIRECTORY (Admin-managed in Settings)
drop policy if exists "student_directory_select_auth" on public.student_directory;
create policy "student_directory_select_auth" on public.student_directory
  for select to authenticated
  using (public.is_approved());

drop policy if exists "student_directory_insert_admin" on public.student_directory;
create policy "student_directory_insert_admin" on public.student_directory
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists "student_directory_update_admin" on public.student_directory;
create policy "student_directory_update_admin" on public.student_directory
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "student_directory_delete_admin" on public.student_directory;
create policy "student_directory_delete_admin" on public.student_directory
  for delete to authenticated
  using (public.is_admin());

-- COURSES (authenticated read, faculty/admin write)
drop policy if exists "courses_select_auth" on public.courses;
create policy "courses_select_auth" on public.courses
  for select to authenticated
  using (public.is_approved());

drop policy if exists "courses_insert_faculty" on public.courses;
create policy "courses_insert_faculty" on public.courses
  for insert to authenticated
  with check (public.is_faculty());

drop policy if exists "courses_update_faculty" on public.courses;
create policy "courses_update_faculty" on public.courses
  for update to authenticated
  using (public.is_faculty())
  with check (public.is_faculty());

drop policy if exists "courses_delete_faculty" on public.courses;
create policy "courses_delete_faculty" on public.courses
  for delete to authenticated
  using (public.is_faculty());

-- STUDENTS (authenticated read, faculty/admin write)
drop policy if exists "students_select_auth" on public.students;
create policy "students_select_auth" on public.students
  for select to authenticated
  using (public.is_approved());

drop policy if exists "students_insert_faculty" on public.students;
create policy "students_insert_faculty" on public.students
  for insert to authenticated
  with check (public.is_faculty());

drop policy if exists "students_update_faculty" on public.students;
create policy "students_update_faculty" on public.students
  for update to authenticated
  using (public.is_faculty())
  with check (public.is_faculty());

drop policy if exists "students_delete_faculty" on public.students;
create policy "students_delete_faculty" on public.students
  for delete to authenticated
  using (public.is_faculty());

-- COURSE EDITORS / CLASS CRs (faculty manage; CRs can read their own assignment)
drop policy if exists "course_editors_select" on public.course_editors;
create policy "course_editors_select" on public.course_editors
  for select to authenticated
  using (
    public.is_faculty()
    or user_id = auth.uid()
    or lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "course_editors_insert_faculty" on public.course_editors;
create policy "course_editors_insert_faculty" on public.course_editors
  for insert to authenticated
  with check (public.is_faculty());

drop policy if exists "course_editors_delete_faculty" on public.course_editors;
create policy "course_editors_delete_faculty" on public.course_editors
  for delete to authenticated
  using (public.is_faculty());

-- SESSIONS (authenticated read; faculty OR assigned CR can insert/update; ONLY faculty can delete)
drop policy if exists "sessions_select_auth" on public.sessions;
create policy "sessions_select_auth" on public.sessions
  for select to authenticated
  using (public.is_approved());

drop policy if exists "sessions_insert_editor" on public.sessions;
create policy "sessions_insert_editor" on public.sessions
  for insert to authenticated
  with check (public.can_edit_attendance(course_id));

drop policy if exists "sessions_update_editor" on public.sessions;
create policy "sessions_update_editor" on public.sessions
  for update to authenticated
  using (public.can_edit_attendance(course_id))
  with check (public.can_edit_attendance(course_id));

drop policy if exists "sessions_delete_faculty" on public.sessions;
create policy "sessions_delete_faculty" on public.sessions
  for delete to authenticated
  using (public.is_faculty());

-- CHECK-IN SESSIONS (authenticated read; faculty OR assigned CR manage)
drop policy if exists "checkin_sessions_select_auth" on public.checkin_sessions;
create policy "checkin_sessions_select_auth" on public.checkin_sessions
  for select to authenticated
  using (public.is_approved());

drop policy if exists "checkin_sessions_insert_editor" on public.checkin_sessions;
create policy "checkin_sessions_insert_editor" on public.checkin_sessions
  for insert to authenticated
  with check (public.can_edit_attendance(course_id));

drop policy if exists "checkin_sessions_update_editor" on public.checkin_sessions;
create policy "checkin_sessions_update_editor" on public.checkin_sessions
  for update to authenticated
  using (public.can_edit_attendance(course_id))
  with check (public.can_edit_attendance(course_id));

drop policy if exists "checkin_sessions_delete_editor" on public.checkin_sessions;
create policy "checkin_sessions_delete_editor" on public.checkin_sessions
  for delete to authenticated
  using (public.can_edit_attendance(course_id));

-- CHECK-IN SUBMISSIONS (students read own & submit only against live open PIN; faculty/CR read all & review)
drop policy if exists "checkin_sub_select" on public.checkin_submissions;
create policy "checkin_sub_select" on public.checkin_submissions
  for select to authenticated
  using (public.can_edit_attendance(course_id) or submitted_by = auth.uid());

drop policy if exists "checkin_sub_insert_student" on public.checkin_submissions;
create policy "checkin_sub_insert_student" on public.checkin_submissions
  for insert to authenticated
  with check (
    submitted_by = auth.uid()
    and status = 'pending'
    and exists (
      select 1
      from public.checkin_sessions cs
      where cs.id = checkin_session_id
        and cs.course_id = course_id
        and cs.is_active = true
        and cs.expires_at > now()
        and cs.code = code_entered
    )
  );

drop policy if exists "checkin_sub_update_editor" on public.checkin_submissions;
create policy "checkin_sub_update_editor" on public.checkin_submissions
  for update to authenticated
  using (public.can_edit_attendance(course_id))
  with check (public.can_edit_attendance(course_id));

drop policy if exists "checkin_sub_delete_faculty" on public.checkin_submissions;
create policy "checkin_sub_delete_faculty" on public.checkin_submissions
  for delete to authenticated
  using (public.is_faculty());

-- ============================================================================
-- AFTER CREATING YOUR FIRST ACCOUNT IN THE APP, RUN THIS TO MAKE IT ADMIN:
--
--   update public.profiles
--   set role = 'admin'
--   where lower(email) = 'your.email@college.edu';
--
-- Promote additional teachers to 'faculty':
--
--   update public.profiles
--   set role = 'faculty'
--   where lower(email) = 'professor@college.edu';
--
-- (Admins can also change roles directly inside Easy Roll -> Settings!)
-- ============================================================================

-- ============================================================================
-- Separate Common Portal Passcodes for Faculty & Student Login (bcrypt hashed)
-- ============================================================================
create extension if not exists pgcrypto;

create table if not exists public.portal_passcodes (
  portal text primary key check (portal in ('faculty', 'student')),
  passcode_hash text not null,
  updated_at timestamptz not null default now()
);

alter table public.portal_passcodes enable row level security;
-- No direct client policies on portal_passcodes: accessed ONLY via SECURITY DEFINER RPCs below.

create or replace function public.verify_portal_passcode(p_portal text, p_passcode text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
begin
  if p_portal not in ('faculty', 'student') then
    return false;
  end if;
  select passcode_hash into v_hash from public.portal_passcodes where portal = p_portal;
  if v_hash is null then
    return true;
  end if;
  return (v_hash = crypt(coalesce(p_passcode, ''), v_hash));
end;
$$;
grant execute on function public.verify_portal_passcode(text, text) to anon, authenticated;

create or replace function public.set_portal_passcode(p_portal text, p_new_passcode text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_other text;
  v_other_hash text;
begin
  if not public.is_admin() then
    raise exception 'Only Admin can change portal passcodes';
  end if;
  if p_portal not in ('faculty', 'student') then
    raise exception 'Invalid portal';
  end if;
  if length(coalesce(p_new_passcode, '')) < 6 then
    raise exception 'Portal password must be at least 6 characters';
  end if;
  v_other := case when p_portal = 'faculty' then 'student' else 'faculty' end;
  select passcode_hash into v_other_hash from public.portal_passcodes where portal = v_other;
  if v_other_hash is not null and v_other_hash = crypt(p_new_passcode, v_other_hash) then
    raise exception 'Faculty and Student common passwords must be different!';
  end if;

  insert into public.portal_passcodes (portal, passcode_hash, updated_at)
  values (p_portal, crypt(p_new_passcode, gen_salt('bf')), now())
  on conflict (portal) do update
    set passcode_hash = excluded.passcode_hash,
        updated_at = now();
end;
$$;
grant execute on function public.set_portal_passcode(text, text) to authenticated;

create or replace function public.get_portal_passcode_status()
returns table (portal text, is_set boolean, updated_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select p.portal, true as is_set, p.updated_at
  from public.portal_passcodes p
  where public.is_admin();
$$;
grant execute on function public.get_portal_passcode_status() to authenticated;
