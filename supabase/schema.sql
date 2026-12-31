-- Skema Database PostgreSQL (Supabase) untuk Absensi Staf Tokyo Education Centre
-- Jalankan SQL ini di Supabase SQL Editor setelah proyek Supabase dibuat.

create table if not exists public.tec_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.tec_users (
  id text primary key,
  nip text unique not null,
  name text not null,
  role text not null check (role in ('ADMIN', 'STAFF')),
  position text not null default 'Staf',
  active boolean not null default true,
  password_hash text not null,
  face_registered boolean not null default false,
  face_embedding_encrypted jsonb,
  face_registered_at timestamptz,
  face_background_score_at_enroll numeric(5, 3),
  face_background_flag_at_enroll boolean not null default false,
  device_binding jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.tec_attendance_logs (
  id text primary key,
  user_id text not null references public.tec_users(id) on delete cascade,
  user_nip text not null,
  user_name text not null,
  date_key text not null,
  type text not null check (type in ('MASUK', 'PULANG')),
  is_late boolean not null default false,
  late_minutes integer not null default 0,
  server_timestamp timestamptz not null,
  device_timestamp timestamptz,
  clock_offset_seconds integer not null default 0,
  time_source text,
  simulation_active boolean not null default false,
  latitude double precision,
  longitude double precision,
  accuracy_meters double precision,
  altitude_meters double precision,
  distance_meters double precision,
  face_score numeric(5, 3),
  background_score numeric(5, 3),
  background_details jsonb,
  liveness_score numeric(5, 3),
  liveness_details jsonb,
  status text not null check (status in ('VALID', 'FLAGGED', 'REJECTED')),
  admin_decision jsonb,
  flag_reasons jsonb not null default '[]'::jsonb,
  device_fingerprint_prefix text,
  device_label text,
  snapshot_encrypted jsonb,
  created_at_ms bigint not null
);

create index if not exists idx_tec_attendance_date_key on public.tec_attendance_logs (date_key desc);
create index if not exists idx_tec_attendance_status on public.tec_attendance_logs (status);
create index if not exists idx_tec_attendance_user_date on public.tec_attendance_logs (user_id, date_key);

-- Aktifkan Row Level Security (RLS) pada seluruh tabel public
-- Akses dilakukan secara eksklusif dari backend Vercel menggunakan service_role key
alter table public.tec_config enable row level security;
alter table public.tec_users enable row level security;
alter table public.tec_attendance_logs enable row level security;
