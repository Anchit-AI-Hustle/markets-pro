-- Markets Pro broker relay & anonymous telemetry schema.
--
-- All broker tokens and order journals are readable/writable ONLY via the
-- service role (serverless relay). RLS is enabled with NO anon/authenticated
-- policies so a publishable key in the browser can never read a broker token
-- or tamper with the daily-cap order journal.

create table if not exists public.mp_broker_link (
  user_id      uuid        not null references auth.users (id) on delete cascade,
  provider     text        not null,
  access_token text        not null,
  account      text        not null default '',
  expires_at   timestamptz,
  updated_at   timestamptz not null default now(),
  primary key (user_id, provider)
);

alter table public.mp_broker_link enable row level security;

create table if not exists public.mp_broker_order (
  id              bigserial   primary key,
  user_id         uuid        not null references auth.users (id) on delete cascade,
  provider        text        not null,
  symbol          text        not null,
  side            text        not null check (side in ('buy', 'sell')),
  quantity        integer     not null check (quantity > 0),
  notional        numeric     not null check (notional >= 0),
  currency        text        not null,
  broker_order_id text,
  error           text,
  placed_at       timestamptz not null default now()
);

create index if not exists mp_broker_order_cap_idx
  on public.mp_broker_order (user_id, currency, side, placed_at desc);

alter table public.mp_broker_order enable row level security;

create table if not exists public.mp_pulse (
  day   date    not null default current_date,
  event text    not null,
  count integer not null default 0,
  primary key (day, event)
);

alter table public.mp_pulse enable row level security;

create table if not exists public.mp_error (
  id         bigserial   primary key,
  message    text        not null,
  source     text,
  release    text,
  agent      text,
  created_at timestamptz not null default now()
);

alter table public.mp_error enable row level security;

create or replace function public.mp_pulse_bump(events text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev text;
begin
  foreach ev in array events loop
    insert into public.mp_pulse (day, event, count)
    values (current_date, ev, 1)
    on conflict (day, event)
    do update set count = public.mp_pulse.count + 1;
  end loop;
end;
$$;

revoke all on function public.mp_pulse_bump(text[]) from public;
grant execute on function public.mp_pulse_bump(text[]) to service_role;
