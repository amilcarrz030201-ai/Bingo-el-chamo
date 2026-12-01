-- =========================================================================
-- BINGO EL CHAMO NAVIDEÑO - SUPABASE SQL SCHEMA & REALTIME SETUP
-- Ejecuta este script en Supabase -> SQL Editor -> New Query -> Run
-- =========================================================================

-- 1. Tabla principal de perfiles de jugadores
create table if not exists public.profiles (
  id uuid default gen_random_uuid() primary key,
  email text unique not null,
  name text,
  role text default 'PLAYER',
  balance numeric default 0,
  gender text default 'MALE',
  pago_movil_phone text,
  pago_movil_bank text,
  pago_movil_id text,
  avatar text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- 2. Tabla extendida de usuarios (baneos y estadísticas)
create table if not exists public.users (
  id text primary key,
  email text unique not null,
  name text,
  balance numeric default 0,
  gender text default 'MALE',
  avatar text default '👤',
  is_banned boolean default false,
  banned_reason text,
  registered_at text,
  is_online boolean default true,
  pago_movil_phone text,
  pago_movil_bank text,
  pago_movil_id text,
  stats_cartones integer default 0,
  stats_bingos integer default 0,
  stats_victorias integer default 0,
  updated_at timestamptz default now()
);

-- 3. Estado global sincronizado de la sala (Tómbola, Temporizador, Pozo, Cartones, Torneo, Mantenimiento)
create table if not exists public.bingo_sync_state (
  id text primary key,
  state jsonb not null,
  updated_at timestamptz default now()
);

-- 4. Chat en vivo de jugadores
create table if not exists public.chat_messages (
  id text primary key,
  sender_email text not null,
  sender_name text not null,
  sender_avatar text,
  role text default 'PLAYER',
  text text not null,
  timestamp text,
  created_at bigint not null
);

-- 5. Ganancias del Administrador (20% por partida)
create table if not exists public.admin_earnings (
  id text primary key,
  game_id text,
  game_type text default 'JUEGO_NORMAL',
  date text,
  timestamp bigint,
  gross_pot numeric default 0,
  net_plata_en_juego numeric default 0,
  winner_prize numeric default 0,
  winner_email text,
  winner_name text,
  winner_avatar text,
  admin_earnings_20 numeric default 0,
  carton_id integer,
  pattern_name text,
  is_duo_win boolean default false,
  duo_partner_email text,
  duo_partner_name text
);

-- 6. Notificaciones en tiempo real
create table if not exists public.notifications (
  id text primary key,
  user_email text not null,
  type text default 'SYSTEM',
  title text,
  message text,
  read boolean default false,
  timestamp bigint,
  from_email text,
  from_name text,
  from_avatar text,
  data text
);

-- 7. Solicitudes de recargas y retiros
create table if not exists public.recharge_requests (
  id text primary key,
  email text not null,
  monto numeric default 0,
  ref text,
  bank text,
  estado text default 'PENDIENTE',
  fecha text,
  notes text,
  created_at bigint
);

create table if not exists public.withdraw_requests (
  id text primary key,
  email text not null,
  user_name text,
  monto numeric default 0,
  datos text,
  estado text default 'PENDIENTE',
  fecha text,
  notes text,
  created_at bigint
);

-- Habilitar RLS con acceso para la app
alter table public.profiles enable row level security;
alter table public.users enable row level security;
alter table public.bingo_sync_state enable row level security;
alter table public.chat_messages enable row level security;
alter table public.admin_earnings enable row level security;
alter table public.notifications enable row level security;
alter table public.recharge_requests enable row level security;
alter table public.withdraw_requests enable row level security;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'profiles', 'users', 'bingo_sync_state', 'chat_messages',
    'admin_earnings', 'notifications', 'recharge_requests', 'withdraw_requests'
  ] loop
    execute format('drop policy if exists "allow_all_%s" on public.%I', tbl, tbl);
    execute format('create policy "allow_all_%s" on public.%I for all using (true) with check (true)', tbl, tbl);
  end loop;
end $$;

-- Activar Realtime en PostgreSQL
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'profiles', 'users', 'bingo_sync_state', 'chat_messages',
    'admin_earnings', 'notifications', 'recharge_requests', 'withdraw_requests'
  ] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    exception when duplicate_object then
      null;
    end;
  end loop;
end $$;
