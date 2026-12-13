-- ===========================================================================
-- Narsil — moderation for user-generated content (App Review guideline 1.2)
-- ---------------------------------------------------------------------------
-- REQUIRES: comments.sql (3), admin-dashboard.sql (8), admin-users-enrich.sql (18)
--
-- Apple requires apps with user-generated content to have:
--   · a method for filtering objectionable material   → section 2 (word filter)
--   · a way to report offensive content + timely
--     responses                                        → section 3 + Admin → Reports
--   · the ability to block abusive users               → section 4
--   · published contact information                   → /support page + Profile
-- This file also limits posting to real accounts (section 1): an anonymous
-- guest could otherwise post, get suspended, reinstall and post again.
--
-- HOW TO RUN: Supabase → SQL Editor → New query → paste this file → Run.
-- Safe to re-run.
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- 1. Posting comments needs a real (non-guest) account
-- ---------------------------------------------------------------------------

-- True for anonymous (guest) sessions. Supabase puts `is_anonymous` in the JWT.
create or replace function public.is_guest_session()
returns boolean
language sql
stable
as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
$$;

grant execute on function public.is_guest_session() to authenticated, anon;

drop policy if exists "Users can post their own comments" on public.comments;
create policy "Users can post their own comments"
  on public.comments for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and not public.is_suspended()
    and not public.is_guest_session()
  );


-- ---------------------------------------------------------------------------
-- 2. Word filter
--    Blocks slurs, strong profanity and self-harm taunts in comments and in
--    the author name shown with them. Whole words only (\m … \M), so art
--    words that merely contain these letters (Dickens, cocktail, spice,
--    Scunthorpe) are not caught. Extend the list here if reports show gaps.
-- ---------------------------------------------------------------------------

create or replace function public.contains_blocked_language(input text)
returns boolean
language sql
immutable
as $$
  select coalesce(input, '') ~* (
    '\m('
    || '(mother)?f+u+c+k+(s|er|ers|ing|in|ed|face|head|wit)?'
    || '|(bull)?s+h+i+t+(s|ty|ter|head|face)?'
    || '|c+u+n+t+s?'
    || '|b+i+t+c+h+(es|y)?'
    || '|a+s+s+h+o+l+e+s?'
    || '|dickheads?'
    || '|wh+o+r+e+s?'
    || '|s+l+u+t+s?'
    || '|porn|porno|pornography'
    || '|n+i+g+g+(a|as|er|ers|uh)'
    || '|f+a+g+(s|got|gots)?'
    || '|retards?|retarded'
    || '|kikes?|spics?|chinks?|gooks?|wetbacks?|beaners?|ragheads?|towelheads?|trann(y|ies)'
    || '|kys|kill\s+your\s*self|kill\s+yourselves'
    || ')\M'
  );
$$;

grant execute on function public.contains_blocked_language(text) to authenticated, anon;

create or replace function public.comments_language_guard()
returns trigger
language plpgsql
as $$
begin
  if public.contains_blocked_language(new.body) then
    raise exception 'This comment contains language that isn''t allowed on Narsil.'
      using errcode = 'P0001', hint = 'blocked_language';
  end if;
  if public.contains_blocked_language(new.author_name) then
    raise exception 'Your display name contains language that isn''t allowed on Narsil.'
      using errcode = 'P0001', hint = 'blocked_language';
  end if;
  return new;
end;
$$;

drop trigger if exists comments_language_guard on public.comments;
create trigger comments_language_guard
  before insert or update of body, author_name on public.comments
  for each row execute function public.comments_language_guard();


-- ---------------------------------------------------------------------------
-- 3. Reports
--    Anyone with a session (guests too — they can read comments) can report a
--    comment, an uploaded artwork or a user. Only admins can read reports.
--    The trigger fills in who is reported and what the content said, so the
--    client can't misreport either.
-- ---------------------------------------------------------------------------

create table if not exists public.content_reports (
  id               uuid primary key default gen_random_uuid(),
  reporter_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  target_type      text not null check (target_type in ('comment', 'artwork', 'user')),
  target_id        text not null,
  reported_user_id uuid references auth.users(id) on delete set null,
  reason           text not null check (reason in ('spam', 'harassment', 'hate', 'sexual', 'violence', 'other')),
  details          text check (char_length(details) <= 500),
  content_snapshot text,
  status           text not null default 'open' check (status in ('open', 'removed', 'dismissed')),
  created_at       timestamptz not null default now(),
  resolved_at      timestamptz,
  resolved_by      uuid references auth.users(id) on delete set null
);

create index if not exists content_reports_status_idx
  on public.content_reports (status, created_at desc);

-- One report per person per item; a repeat tap is not a second report.
create unique index if not exists content_reports_once
  on public.content_reports (reporter_id, target_type, target_id);

alter table public.content_reports enable row level security;

drop policy if exists "Signed-in users can report" on public.content_reports;
create policy "Signed-in users can report"
  on public.content_reports for insert
  to authenticated
  with check (auth.uid() = reporter_id);

drop policy if exists "Admins read reports" on public.content_reports;
create policy "Admins read reports"
  on public.content_reports for select
  to authenticated
  using (public.is_admin());

create or replace function public.content_reports_fill()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  new.reporter_id := auth.uid();
  new.status := 'open';
  new.resolved_at := null;
  new.resolved_by := null;
  new.reported_user_id := null;
  new.content_snapshot := null;

  if new.target_type = 'comment' then
    select c.user_id, left(coalesce(c.author_name, '') || ': ' || c.body, 2000)
      into new.reported_user_id, new.content_snapshot
      from public.comments c
     where c.id::text = new.target_id;
  elsif new.target_type = 'artwork' then
    select a.created_by, left(a.title || coalesce(' — ' || a.description, ''), 2000)
      into new.reported_user_id, new.content_snapshot
      from public.artworks a
     where a.id = new.target_id;
  elsif new.target_type = 'user' then
    begin
      new.reported_user_id := new.target_id::uuid;
    exception when invalid_text_representation then
      new.reported_user_id := null;
    end;
  end if;
  return new;
end;
$$;

drop trigger if exists content_reports_fill on public.content_reports;
create trigger content_reports_fill
  before insert on public.content_reports
  for each row execute function public.content_reports_fill();


-- ---------------------------------------------------------------------------
-- 4. Blocking
--    A user hides another user's comments for themselves. The comment read
--    policy applies it server-side, which also filters the realtime stream.
-- ---------------------------------------------------------------------------

create table if not exists public.user_blocks (
  blocker_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

alter table public.user_blocks enable row level security;

drop policy if exists "Users read their blocks" on public.user_blocks;
create policy "Users read their blocks"
  on public.user_blocks for select
  to authenticated
  using (auth.uid() = blocker_id);

drop policy if exists "Users block others" on public.user_blocks;
create policy "Users block others"
  on public.user_blocks for insert
  to authenticated
  with check (auth.uid() = blocker_id);

drop policy if exists "Users unblock others" on public.user_blocks;
create policy "Users unblock others"
  on public.user_blocks for delete
  to authenticated
  using (auth.uid() = blocker_id);

-- Replace the open read policy: everyone still reads every thread, minus the
-- authors they have blocked.
drop policy if exists "Comments are public" on public.comments;
create policy "Comments are public"
  on public.comments for select
  using (
    auth.uid() is null
    or not exists (
      select 1
        from public.user_blocks b
       where b.blocker_id = auth.uid()
         and b.blocked_id = comments.user_id
    )
  );


-- ---------------------------------------------------------------------------
-- 5. Admin: list and resolve reports (Admin → Reports in the app)
-- ---------------------------------------------------------------------------

create or replace function public.admin_list_reports(
  filter_status text default 'open',
  page_limit    int  default 30,
  page_offset   int  default 0
)
returns json
language plpgsql
stable
security definer set search_path = public
as $$
declare
  f     text := coalesce(nullif(trim(filter_status), ''), 'open');
  total bigint;
  rows  json;
begin
  perform public.require_admin();

  select count(*) into total
    from public.content_reports r
   where f = 'all' or r.status = f;

  select coalesce(json_agg(t), '[]'::json) into rows
  from (
    select r.id,
           r.target_type,
           r.target_id,
           r.reason,
           r.details,
           r.content_snapshot,
           r.status,
           r.created_at,
           r.resolved_at,
           r.reported_user_id,
           rp.full_name     as reported_name,
           rp.email         as reported_email,
           rp.suspended_at  as reported_suspended_at,
           r.reporter_id,
           ep.full_name     as reporter_name,
           (select count(*)
              from public.content_reports x
             where x.target_type = r.target_type
               and x.target_id = r.target_id) as report_count,
           case r.target_type
             when 'comment' then exists (
               select 1 from public.comments c where c.id::text = r.target_id)
             when 'artwork' then exists (
               select 1 from public.artworks a where a.id = r.target_id and not a.hidden)
             else true
           end as content_live
      from public.content_reports r
      left join public.profiles rp on rp.id = r.reported_user_id
      left join public.profiles ep on ep.id = r.reporter_id
     where f = 'all' or r.status = f
     order by r.created_at desc
     limit  greatest(1, least(coalesce(page_limit, 30), 100))
     offset greatest(0, coalesce(page_offset, 0))
  ) t;

  return json_build_object('total', total, 'rows', rows);
end;
$$;

grant execute on function public.admin_list_reports(text, int, int) to authenticated;

-- action: 'remove' (delete the comment / hide the artwork),
--         'remove_and_suspend' (also suspend the author),
--         'dismiss' (nothing wrong). Closes every open report on that item.
create or replace function public.admin_resolve_report(
  report_id uuid,
  action    text
)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  r public.content_reports;
begin
  perform public.require_admin();

  if action not in ('remove', 'remove_and_suspend', 'dismiss') then
    raise exception 'Unknown action: %', action using errcode = '22023';
  end if;

  select * into r from public.content_reports where id = report_id;
  if not found then
    raise exception 'No such report.' using errcode = 'P0002';
  end if;

  if action in ('remove', 'remove_and_suspend') then
    if r.target_type = 'comment' then
      delete from public.comments where id::text = r.target_id;
    elsif r.target_type = 'artwork' then
      update public.artworks set hidden = true where id = r.target_id;
    end if;
  end if;

  if action = 'remove_and_suspend'
     and r.reported_user_id is not null
     and r.reported_user_id <> auth.uid() then
    perform public.admin_set_user_suspended(r.reported_user_id, true);
  end if;

  update public.content_reports
     set status      = case when action = 'dismiss' then 'dismissed' else 'removed' end,
         resolved_at = now(),
         resolved_by = auth.uid()
   where target_type = r.target_type
     and target_id   = r.target_id
     and status      = 'open';
end;
$$;

grant execute on function public.admin_resolve_report(uuid, text) to authenticated;

-- Badge count for the admin console (0 for everyone else).
create or replace function public.admin_open_report_count()
returns int
language sql
stable
security definer set search_path = public
as $$
  select case
           when public.is_admin()
             then (select count(*)::int from public.content_reports where status = 'open')
           else 0
         end;
$$;

grant execute on function public.admin_open_report_count() to authenticated;
