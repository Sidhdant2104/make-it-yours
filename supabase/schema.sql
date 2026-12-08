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

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='experiences' and policyname='Public can view public experiences') then
    create policy "Public can view public experiences" on public.experiences for select using (is_public = true);
  end if;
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

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('experience-photos','experience-photos',true,5242880,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=true,file_size_limit=5242880,allowed_mime_types=array['image/jpeg','image/png','image/webp'];

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='Public can view experience photos') then
    create policy "Public can view experience photos" on storage.objects for select using (bucket_id = 'experience-photos');
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='Authenticated users can upload experience photos') then
    create policy "Authenticated users can upload experience photos" on storage.objects for insert to authenticated with check (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]);
  end if;
  if not exists (select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname='Authenticated users can update experience photos') then
    create policy "Authenticated users can update experience photos" on storage.objects for update to authenticated using (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]) with check (bucket_id = 'experience-photos' and auth.uid()::text = (storage.foldername(name))[1]);
  end if;
end $$;
