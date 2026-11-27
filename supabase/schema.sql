-- Mes Frais : schéma de l'espace partagé (projet Supabase « mes-frais »).
-- Déjà installé sur le projet. Ce fichier sert seulement à réinstaller sur un autre projet
-- (Supabase → SQL Editor → coller → Run), puis déployer la fonction functions/api/index.ts
-- (nom « api », vérification JWT désactivée) et mettre l'adresse + la clé publique dans js/config.js.
-- Accès uniquement par la fonction « api » (clé secrète) : aucune politique RLS pour anon/authenticated.

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  invite_code text not null unique check (invite_code ~ '^[A-Z2-9]{12}$'),
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  token_hash text not null unique,
  is_admin boolean not null default false,
  revoked boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen timestamptz
);
create index members_team_idx on public.members(team_id);

create table public.receipts (
  id uuid primary key,
  team_id uuid not null references public.teams(id) on delete cascade,
  date date not null,
  seq integer not null check (seq > 0),
  ext text not null check (ext ~ '^[a-z0-9]{2,5}$'),
  file_name text not null,
  merchant text check (char_length(merchant) <= 200),
  amount numeric(14,2),
  vat numeric(14,2),
  currency text check (char_length(currency) <= 5),
  category text check (char_length(category) <= 60),
  payment text check (char_length(payment) <= 30),
  note text check (char_length(note) <= 500),
  mime text,
  size integer,
  pages integer,
  source text,
  original_name text,
  has_file boolean not null default false,
  has_preview boolean not null default false,
  added_by uuid references public.members(id) on delete set null,
  added_by_name text,
  updated_by_name text,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (team_id, date, seq)
);
create index receipts_sync_idx on public.receipts(team_id, updated_at);

alter table public.teams enable row level security;
alter table public.members enable row level security;
alter table public.receipts enable row level security;
revoke all on public.teams, public.members, public.receipts from anon, authenticated;

-- Enregistre (ou met à jour) un ticket. Le numéro du jour est attribué ici, sous verrou,
-- pour que deux personnes n'obtiennent jamais le même nom de fichier. Un numéro n'est jamais réutilisé.
create or replace function public.save_receipt(p_team uuid, p_member uuid, p_member_name text, p jsonb)
returns public.receipts
language plpgsql
set search_path = public
as $$
declare
  v_id uuid := (p->>'id')::uuid;
  v_date date := (p->>'date')::date;
  v_ext text := lower(coalesce(p->>'ext', 'jpg'));
  v_seq integer;
  v_exists boolean;
  v_old public.receipts;
  v_row public.receipts;
begin
  if v_id is null or v_date is null then
    raise exception 'ticket incomplet';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_team::text), hashtext(v_date::text));
  select * into v_old from public.receipts where id = v_id for update;
  v_exists := found;
  if v_exists and v_old.team_id <> p_team then
    raise exception 'interdit';
  end if;
  if v_exists then
    v_ext := v_old.ext;
  end if;
  if v_exists and v_old.date = v_date then
    v_seq := v_old.seq;
  else
    select coalesce(max(seq), 0) + 1 into v_seq
      from public.receipts where team_id = p_team and date = v_date and id <> v_id;
  end if;

  insert into public.receipts as r (
    id, team_id, date, seq, ext, file_name, merchant, amount, vat, currency, category, payment, note,
    mime, size, pages, source, original_name, has_file, has_preview,
    added_by, added_by_name, updated_by_name, deleted, created_at, updated_at)
  values (
    v_id, p_team, v_date, v_seq, v_ext,
    to_char(v_date, 'DD.MM.YYYY') || '_' || v_seq || '.' || v_ext,
    nullif(p->>'merchant', ''), (p->>'amount')::numeric, (p->>'vat')::numeric,
    nullif(p->>'currency', ''), nullif(p->>'category', ''), nullif(p->>'payment', ''), nullif(p->>'note', ''),
    p->>'mime', (p->>'size')::integer, (p->>'pages')::integer, p->>'source', p->>'original_name',
    coalesce((p->>'has_file')::boolean, false), coalesce((p->>'has_preview')::boolean, false),
    p_member, p_member_name, p_member_name, false,
    coalesce((p->>'created_at')::timestamptz, now()), now())
  on conflict (id) do update set
    date = excluded.date,
    seq = excluded.seq,
    file_name = excluded.file_name,
    merchant = excluded.merchant,
    amount = excluded.amount,
    vat = excluded.vat,
    currency = excluded.currency,
    category = excluded.category,
    payment = excluded.payment,
    note = excluded.note,
    has_file = r.has_file or excluded.has_file,
    has_preview = r.has_preview or excluded.has_preview,
    updated_by_name = p_member_name,
    deleted = false,
    updated_at = now()
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function public.save_receipt(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_receipt(uuid, uuid, text, jsonb) to service_role;

-- Stockage privé des photos et PDF : {team}/{ticket}/file.ext, thumb.jpg, preview.jpg
insert into storage.buckets (id, name, public, file_size_limit)
values ('tickets', 'tickets', false, 52428800)
on conflict (id) do nothing;

-- Comptes (e-mail + mot de passe) : une personne retrouve son nom et ses droits sur tous ses appareils.
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) between 3 and 200),
  name text not null check (char_length(name) between 1 and 60),
  pass_hash text not null,
  is_admin boolean not null default false,
  revoked boolean not null default false,
  failed_logins integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
create unique index accounts_email_active on public.accounts(email) where not revoked;
create index accounts_team_idx on public.accounts(team_id);
alter table public.accounts enable row level security;
revoke all on public.accounts from anon, authenticated;

alter table public.members add column account_id uuid references public.accounts(id) on delete set null;
create index members_account_idx on public.members(account_id);
