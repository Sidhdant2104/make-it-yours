create table if not exists public.experiences (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  creator_id uuid references auth.users(id) on delete cascade,
  recipient_name text not null,
  message text not null default '',
  template_id text not null default 'dust-portrait',
  theme jsonb not null default '{}'::jsonb,
  uploaded_image_url text,
  animation_config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  is_public boolean not null default true
);

alter table public.experiences enable row level security;

-- The URL slug is a bearer secret. Rotate legacy low-entropy slugs before
-- exposing them through the one-row lookup function.
update public.experiences
set slug = gen_random_uuid()::text
where slug !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

-- Public clients may fetch one gift only when they know its unguessable URL.
drop policy if exists "Public can view public experiences" on public.experiences;
revoke select on public.experiences from anon, public;
grant select, insert, update, delete on public.experiences to authenticated;

drop policy if exists "Creators can view their experiences" on public.experiences;
create policy "Creators can view their experiences"
  on public.experiences for select to authenticated
  using (auth.uid() = creator_id);

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='experiences' and policyname='Authenticated creators can add experiences') then
    create policy "Authenticated creators can add experiences" on public.experiences for insert to authenticated with check (auth.uid() = creator_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='experiences' and policyname='Creators can update their experiences') then
    create policy "Creators can update their experiences" on public.experiences for update to authenticated using (auth.uid() = creator_id) with check (auth.uid() = creator_id);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='experiences' and policyname='Creators can delete their experiences') then
    create policy "Creators can delete their experiences" on public.experiences for delete to authenticated using (auth.uid() = creator_id);
  end if;
end $$;

create or replace function public.get_public_experience(p_slug text)
returns table (
  id uuid,
  slug text,
  recipient_name text,
  message text,
  theme jsonb,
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
         e.uploaded_image_url, e.animation_config, e.created_at
  from public.experiences as e
  where e.slug = p_slug
    and e.is_public = true
    and e.slug ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  limit 1;
$$;
revoke all on function public.get_public_experience(text) from public;
grant execute on function public.get_public_experience(text) to anon, authenticated;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('experience-photos','experience-photos',true,5242880,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=true,file_size_limit=5242880,allowed_mime_types=array['image/jpeg','image/png','image/webp'];

-- Public bucket URLs remain usable by recipients, but anonymous clients cannot
-- list object names. Uploads and replacements stay scoped to the creator folder.
drop policy if exists "Public can view experience photos" on storage.objects;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='Authenticated users can view their experience photos') then
    create policy "Authenticated users can view their experience photos" on storage.objects for select to authenticated using (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]);
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='Authenticated users can upload experience photos') then
    create policy "Authenticated users can upload experience photos" on storage.objects for insert to authenticated with check (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]);
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='Authenticated users can update experience photos') then
    create policy "Authenticated users can update experience photos" on storage.objects for update to authenticated using (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]) with check (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]);
  end if;
end $$;
