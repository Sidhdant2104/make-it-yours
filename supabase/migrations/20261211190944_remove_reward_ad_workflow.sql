-- Forward Migration: Remove obsolete rewarded-ad verification logic while preserving
-- creator authentication, ownership enforcement, rate limits, quotas, and private storage.

-- 1. Normalize any legacy ad-workflow statuses safely back to draft
update public.experiences
set status = 'draft'
where status in ('pending_reward', 'reward_verified');

-- 2. Update INSERT RLS policy before dropping reward_status column
drop policy if exists "Authenticated creators can add experiences" on public.experiences;
create policy "Authenticated creators can add experiences"
  on public.experiences for insert to authenticated
  with check (
    auth.uid() = creator_id
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and status = 'draft'
    and is_public = false
  );

-- 3. Update workflow, quota, and cleanup functions so none reference reward_status or reward_transactions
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
      NEW.published_at := OLD.published_at;
      NEW.updated_at := now();
      return NEW;
    end if;

    if NEW.status = 'published' or NEW.is_public = true then
      raise exception 'Gifts must be published through the publish service' using errcode = '42501';
    end if;

    if OLD.status = 'draft' and NEW.status = 'draft' then
      NEW.status := 'draft';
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
    and status = 'draft';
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

create or replace function public.cleanup_expired_drafts()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed_count integer := 0;
begin
  delete from public.experiences
  where status = 'draft'
    and updated_at < now() - interval '7 days';
  get diagnostics removed_count = row_count;

  delete from public.rate_limits
  where window_start < now() - interval '1 day';

  return removed_count;
end;
$$;

-- 4. Tighten status CHECK constraint and drop obsolete reward columns/table
alter table public.experiences drop constraint if exists experiences_status_check;
alter table public.experiences add constraint experiences_status_check
  check (status in ('draft', 'published', 'revoked'));

alter table public.experiences drop constraint if exists experiences_reward_status_check;
alter table public.experiences drop column if exists reward_status;

drop table if exists public.reward_transactions;
