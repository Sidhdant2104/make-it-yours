-- Solenne Canonical Database & Storage Schema (includes security hardening & rewarded ad workflow)

create table if not exists public.experiences (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  creator_id uuid references auth.users(id) on delete cascade,
  recipient_name text not null,
  message text not null default '',
  template_id text not null default 'dust-portrait',
  theme jsonb not null default '{}'::jsonb,
  storage_path text,
  uploaded_image_url text,
  animation_config jsonb not null default '{}'::jsonb,
  status text not null default 'draft',
  reward_status text not null default 'none',
  is_public boolean not null default false,
  published_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint experiences_status_check check (status in ('draft', 'pending_reward', 'reward_verified', 'published', 'revoked')),
  constraint experiences_reward_status_check check (reward_status in ('none', 'pending', 'verified', 'consumed', 'failed')),
  constraint experiences_recipient_name_len_check check (char_length(trim(recipient_name)) between 1 and 80),
  constraint experiences_message_len_check check (char_length(message) <= 500),
  constraint experiences_theme_size_check check (pg_column_size(theme) <= 2048),
  constraint experiences_animation_config_size_check check (pg_column_size(animation_config) <= 2048),
  constraint experiences_slug_uuid_check check (slug ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  constraint experiences_storage_path_check check (
    storage_path is null
    or storage_path ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f-]+\.(jpg|jpeg|png|webp)$'
  ),
  constraint experiences_uploaded_image_url_check check (
    uploaded_image_url is null
    or uploaded_image_url ~* '^https://[a-z0-9.-]+\.supabase\.co/storage/v1/object/public/experience-photos/'
  )
);

alter table public.experiences enable row level security;

create table if not exists public.reward_transactions (
  id uuid primary key default gen_random_uuid(),
  transaction_nonce text unique not null,
  experience_id uuid not null references public.experiences(id) on delete cascade,
  creator_id uuid not null references auth.users(id) on delete cascade,
  ad_provider text not null default 'google_ad_manager',
  status text not null default 'pending' check (status in ('pending', 'verified', 'consumed', 'failed', 'expired')),
  provider_event_id text unique,
  reward_item text,
  reward_amount integer,
  verified_at timestamptz,
  consumed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  created_at timestamptz not null default now()
);

create index if not exists idx_reward_transactions_creator on public.reward_transactions(creator_id, created_at desc);
create index if not exists idx_reward_transactions_experience on public.reward_transactions(experience_id, status);

alter table public.reward_transactions enable row level security;
revoke all on public.reward_transactions from anon, public, authenticated;
grant select on public.reward_transactions to authenticated;

drop policy if exists "Creators can view own reward transactions" on public.reward_transactions;
create policy "Creators can view own reward transactions"
  on public.reward_transactions for select to authenticated
  using (auth.uid() = creator_id);

create table if not exists public.rate_limits (
  key text primary key,
  count integer not null default 0,
  window_start timestamptz not null default now()
);

alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from anon, public, authenticated;

create or replace function public.enforce_experience_workflow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  if jwt_role = 'service_role' then
    NEW.updated_at := now();
    return NEW;
  end if;

  if TG_OP = 'INSERT' then
    NEW.status := 'draft';
    NEW.reward_status := 'none';
    NEW.is_public := false;
    NEW.published_at := null;
    NEW.revoked_at := null;
    NEW.uploaded_image_url := null;
    NEW.updated_at := now();
    return NEW;
  end if;

  if TG_OP = 'UPDATE' then
    if NEW.creator_id is distinct from OLD.creator_id or NEW.slug is distinct from OLD.slug then
      raise exception 'Immutable gift identifiers cannot be modified' using errcode = '42501';
    end if;

    if OLD.status = 'published' and NEW.status = 'revoked' then
      NEW.is_public := false;
      NEW.revoked_at := coalesce(NEW.revoked_at, now());
      NEW.reward_status := OLD.reward_status;
      NEW.published_at := OLD.published_at;
      NEW.updated_at := now();
      return NEW;
    end if;

    if NEW.status in ('reward_verified', 'published')
       or NEW.reward_status in ('verified', 'consumed')
       or NEW.is_public = true then
      raise exception 'Reward verification is required before publishing' using errcode = '42501';
    end if;

    if OLD.status in ('draft', 'pending_reward') and NEW.status in ('draft', 'pending_reward') then
      NEW.status := 'draft';
      NEW.reward_status := 'none';
      NEW.is_public := false;
      NEW.published_at := null;
      NEW.revoked_at := null;
      NEW.uploaded_image_url := null;
      NEW.updated_at := now();
      return NEW;
    end if;

    raise exception 'Invalid experience state transition' using errcode = '42501';
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_enforce_experience_workflow on public.experiences;
create trigger trg_enforce_experience_workflow
  before insert or update on public.experiences
  for each row execute function public.enforce_experience_workflow();

create or replace function public.enforce_creator_quotas()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  is_anon boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
  hourly_count integer;
  draft_count integer;
  total_active integer;
begin
  if jwt_role = 'service_role' then
    return NEW;
  end if;

  if is_anon then
    raise exception 'Please sign in with an email or Google account to create gifts' using errcode = '42501';
  end if;

  select count(*) into hourly_count
  from public.experiences
  where creator_id = NEW.creator_id
    and created_at > now() - interval '1 hour';
  if hourly_count >= 10 then
    raise exception 'Hourly gift creation limit reached. Please wait before creating more.' using errcode = '54000';
  end if;

  select count(*) into draft_count
  from public.experiences
  where creator_id = NEW.creator_id
    and status in ('draft', 'pending_reward');
  if draft_count >= 5 then
    raise exception 'Maximum active draft limit (5) reached. Publish or delete an existing draft.' using errcode = '54000';
  end if;

  select count(*) into total_active
  from public.experiences
  where creator_id = NEW.creator_id
    and status <> 'revoked';
  if total_active >= 25 then
    raise exception 'Creator gift quota (25) reached. Delete an older gift to create a new one.' using errcode = '54000';
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_enforce_creator_quotas on public.experiences;
create trigger trg_enforce_creator_quotas
  before insert on public.experiences
  for each row execute function public.enforce_creator_quotas();

create or replace function public.check_and_increment_rate_limit(
  p_key text,
  p_max integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.rate_limits%rowtype;
  v_now timestamptz := now();
begin
  insert into public.rate_limits as rl (key, count, window_start)
  values (p_key, 1, v_now)
  on conflict (key) do update
    set
      count = case
        when rl.window_start + make_interval(secs => p_window_seconds) <= v_now then 1
        else rl.count + 1
      end,
      window_start = case
        when rl.window_start + make_interval(secs => p_window_seconds) <= v_now then v_now
        else rl.window_start
      end
  returning * into v_row;

  return v_row.count <= p_max;
end;
$$;

revoke all on function public.check_and_increment_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_and_increment_rate_limit(text, integer, integer) to service_role;

create or replace function public.cleanup_expired_drafts()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed_count integer := 0;
begin
  update public.reward_transactions
  set status = 'expired'
  where status = 'pending' and expires_at < now();

  delete from public.reward_transactions
  where status in ('expired', 'failed')
    and created_at < now() - interval '7 days';

  delete from public.experiences
  where status in ('draft', 'pending_reward')
    and updated_at < now() - interval '7 days';
  get diagnostics removed_count = row_count;

  delete from public.rate_limits
  where window_start < now() - interval '1 day';

  return removed_count;
end;
$$;

revoke all on function public.cleanup_expired_drafts() from public, anon, authenticated;
grant execute on function public.cleanup_expired_drafts() to service_role;

revoke all on public.experiences from anon, public;
grant select, insert, update, delete on public.experiences to authenticated;

drop policy if exists "Creators can view their experiences" on public.experiences;
create policy "Creators can view their experiences"
  on public.experiences for select to authenticated
  using (auth.uid() = creator_id);

drop policy if exists "Authenticated creators can add experiences" on public.experiences;
create policy "Authenticated creators can add experiences"
  on public.experiences for insert to authenticated
  with check (
    auth.uid() = creator_id
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and status = 'draft'
    and reward_status = 'none'
    and is_public = false
  );

drop policy if exists "Creators can update their experiences" on public.experiences;
create policy "Creators can update their experiences"
  on public.experiences for update to authenticated
  using (auth.uid() = creator_id)
  with check (auth.uid() = creator_id);

drop policy if exists "Creators can delete their experiences" on public.experiences;
create policy "Creators can delete their experiences"
  on public.experiences for delete to authenticated
  using (auth.uid() = creator_id);

create or replace function public.get_public_experience(p_slug text)
returns table (
  id uuid,
  slug text,
  recipient_name text,
  message text,
  theme jsonb,
  storage_path text,
  uploaded_image_url text,
  animation_config jsonb,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.slug, e.recipient_name, e.message, e.theme,
         e.storage_path, e.uploaded_image_url, e.animation_config, e.created_at
  from public.experiences as e
  where e.slug = p_slug
    and e.status = 'published'
    and e.is_public = true
    and e.revoked_at is null
    and e.slug ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  limit 1;
$$;
revoke all on function public.get_public_experience(text) from public, anon, authenticated;
grant execute on function public.get_public_experience(text) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('experience-photos', 'experience-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Public can view experience photos" on storage.objects;
drop policy if exists "Authenticated users can view their experience photos" on storage.objects;
drop policy if exists "Authenticated users can upload experience photos" on storage.objects;
drop policy if exists "Authenticated users can update experience photos" on storage.objects;
drop policy if exists "Authenticated users can delete their experience photos" on storage.objects;

create policy "Authenticated users can view their experience photos"
  on storage.objects for select to authenticated
  using (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]);

create policy "Authenticated users can delete their experience photos"
  on storage.objects for delete to authenticated
  using (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]);
