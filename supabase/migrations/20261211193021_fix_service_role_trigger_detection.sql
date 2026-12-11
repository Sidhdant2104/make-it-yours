-- Fix service_role detection inside experience workflow and quota triggers.
-- PostgREST with modern Supabase secret keys (sb_secret_...) sets the Postgres
-- session role (`current_setting('role', true) = 'service_role'`) and/or
-- `request.jwt.claims` JSON rather than the legacy `request.jwt.claim.role` GUC.
-- Without checking those settings, service_role Edge Function updates (such as
-- publish-gift setting status='published' and slug) fell through into the
-- non-service user branch and failed with 42501 ('Immutable gift identifiers
-- cannot be modified').

create or replace function public.enforce_experience_workflow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  );
  is_service boolean := (
    coalesce(current_setting('role', true), '') = 'service_role'
    or jwt_role = 'service_role'
  );
begin
  if is_service then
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
  jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    ''
  );
  is_service boolean := (
    coalesce(current_setting('role', true), '') = 'service_role'
    or jwt_role = 'service_role'
  );
  is_anon boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
  hourly_count integer;
  draft_count integer;
  total_active integer;
begin
  if is_service then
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
