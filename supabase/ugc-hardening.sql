-- ===========================================================================
-- Narsil — user-generated content hardening (App Review 1.2)
-- ---------------------------------------------------------------------------
-- Closes the gaps a review on 2026-12-13 found in moderation.sql:
--
--   1. Comment author spoofing. `author_name` / `author_avatar` came from the
--      client, so a direct API insert could post as "Narsil Support" with any
--      image. A trigger now sets both from the poster's own profile.
--   2. Display names are public (comments, Hall boards) but were unfiltered.
--      Names that fail the comment word filter are cleared (shown as
--      "Member"); names are trimmed to 60 characters. Never raises: a real
--      surname that trips the filter must not break sign-up or sign-in.
--   3. Suspended members' comments stayed visible after "Remove + suspend".
--      They are now hidden from everyone.
--   4. Hall boards listed suspended members and members the viewer blocked.
--      Both are left out (ranks are unchanged). The three board functions are
--      copied from leaderboard-names.sql with only that filter added.
--
-- REQUIRES: admin-dashboard.sql (suspended_at), moderation.sql (41),
--           leaderboard-names.sql (42)
--
-- HOW TO RUN:
--   Supabase → SQL Editor → paste → Run. Safe to re-run. If you ever re-run
--   moderation.sql or leaderboard-names.sql, run this file again after it.
-- ===========================================================================

-- ── Helpers ──────────────────────────────────────────────────────────────

-- Is this member suspended? (is_suspended() only answers for the caller.)
create or replace function public.is_user_suspended(target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
     where id = target and suspended_at is not null
  );
$$;

grant execute on function public.is_user_suspended(uuid) to authenticated, anon;

-- Should a Hall board row for `target` be shown to the caller?
create or replace function public.board_row_visible(target uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select target = auth.uid()
      or (
        not public.is_user_suspended(target)
        and not exists (
          select 1 from public.user_blocks b
           where b.blocker_id = auth.uid() and b.blocked_id = target
        )
      );
$$;

grant execute on function public.board_row_visible(uuid) to authenticated;

-- ── 1. Comment author comes from the profile ────────────────────────────
-- Fires before comments_language_guard (triggers run in name order), so the
-- word filter checks the name that will actually be shown.

create or replace function public.comments_author_from_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_avatar text;
begin
  select full_name, avatar_url into v_name, v_avatar
    from public.profiles where id = new.user_id;
  new.author_name := coalesce(nullif(btrim(v_name), ''), 'Member');
  new.author_avatar := v_avatar;
  return new;
end;
$$;

drop trigger if exists comments_author_from_profile on public.comments;
create trigger comments_author_from_profile
  before insert on public.comments
  for each row execute function public.comments_author_from_profile();

-- ── 2. Display names pass the word filter ────────────────────────────────

create or replace function public.profiles_name_guard()
returns trigger
language plpgsql
as $$
begin
  if new.full_name is not null then
    new.full_name := nullif(left(btrim(new.full_name), 60), '');
    if public.contains_blocked_language(new.full_name) then
      new.full_name := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_name_guard on public.profiles;
create trigger profiles_name_guard
  before insert or update of full_name on public.profiles
  for each row execute function public.profiles_name_guard();

-- Clean names already stored.
update public.profiles
   set full_name = null
 where full_name is not null
   and public.contains_blocked_language(full_name);

-- ── 3. Suspended members' comments are hidden ────────────────────────────
-- Same policy as moderation.sql (blocked authors hidden from the blocker),
-- plus suspended authors hidden from everyone. RLS also filters realtime.

drop policy if exists "Comments are public" on public.comments;
create policy "Comments are public"
  on public.comments for select
  using (
    not public.is_user_suspended(comments.user_id)
    and (
      auth.uid() is null
      or not exists (
        select 1
          from public.user_blocks b
         where b.blocker_id = auth.uid()
           and b.blocked_id = comments.user_id
      )
    )
  );

-- ── 4. Hall boards (from leaderboard-names.sql, plus the visibility filter) ─

-- ── quiz_month_board ──────────────────────────────────────────────────────

drop function if exists public.quiz_month_board(date);

create or replace function public.quiz_month_board(p_month date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  month_start date := date_trunc(
    'month', coalesce(p_month, (timezone('utc', now()))::date)
  )::date;
  month_end date := (month_start + interval '1 month')::date;
  my_level integer;
  my_rank integer;
  my_points integer;
  result jsonb;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  select level_id into my_level from public.quiz_progress where user_id = uid;
  my_level := coalesce(my_level, 0);

  with totals as (
    select d.user_id, sum(d.points)::integer as points, max(d.finished_at) as last_at
    from public.quiz_daily_scores d
    where d.play_date >= month_start and d.play_date < month_end
    group by d.user_id
  ),
  ranked as (
    select
      t.user_id,
      t.points,
      rank() over (order by t.points desc, t.last_at asc, t.user_id asc) as rank
    from totals t
  )
  select rank, points into my_rank, my_points from ranked where user_id = uid;

  with totals as (
    select d.user_id, sum(d.points)::integer as points, max(d.finished_at) as last_at
    from public.quiz_daily_scores d
    where d.play_date >= month_start and d.play_date < month_end
    group by d.user_id
  ),
  ranked as (
    select
      t.user_id,
      t.points,
      rank() over (order by t.points desc, t.last_at asc, t.user_id asc) as rank,
      coalesce(qp.level_id, 0) as level_id,
      -- Public name: never the email address or its prefix (guideline 5.1.2).
      coalesce(nullif(trim(p.full_name), ''), 'Member') as display_name,
      p.avatar_url
    from totals t
    left join public.profiles p on p.id = t.user_id
    left join public.quiz_progress qp on qp.user_id = t.user_id
  )
  select jsonb_agg(
    jsonb_build_object(
      'rank', rank,
      'user_id', user_id,
      'display_name', display_name,
      'avatar_url', avatar_url,
      'points', points,
      'level_id', level_id,
      'is_you', user_id = uid
    )
    order by rank asc
  )
  into result
  from ranked
  where (rank <= 50
    or (my_rank is not null and rank between greatest(1, my_rank - 1) and my_rank + 1))
    -- Ranks stay true; suspended members and members you blocked just
    -- aren't listed (App Review 1.2).
    and public.board_row_visible(user_id);

  return jsonb_build_object(
    'level_id', my_level,
    'rank', my_rank,
    'points', my_points,
    'played', my_rank is not null,
    'rows', coalesce(result, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.quiz_month_board(date) from public;
grant execute on function public.quiz_month_board(date) to authenticated;

-- ── quiz_discover_board ───────────────────────────────────────────────────
-- quiz_scores.quiz_id is "<kind>:<topic>:<difficulty>" (see badgeId in
-- src/lib/quiz/topic.ts); score is the correct-answer count of the best run.

drop function if exists public.quiz_discover_board(text);

create or replace function public.quiz_discover_board(p_difficulty text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  my_level integer;
  my_rank integer;
  my_points integer;
  result jsonb;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;
  if p_difficulty not in ('apprentice', 'scholar', 'master') then
    raise exception 'unknown difficulty %', p_difficulty;
  end if;

  select level_id into my_level from public.quiz_progress where user_id = uid;
  my_level := coalesce(my_level, 0);

  with totals as (
    select s.user_id, sum(s.score)::integer as points, max(s.updated_at) as last_at
    from public.quiz_scores s
    where s.quiz_id like '%:' || p_difficulty and s.score > 0
    group by s.user_id
  ),
  ranked as (
    select
      t.user_id,
      t.points,
      rank() over (order by t.points desc, t.last_at asc, t.user_id asc) as rank
    from totals t
  )
  select rank, points into my_rank, my_points from ranked where user_id = uid;

  with totals as (
    select s.user_id, sum(s.score)::integer as points, max(s.updated_at) as last_at
    from public.quiz_scores s
    where s.quiz_id like '%:' || p_difficulty and s.score > 0
    group by s.user_id
  ),
  ranked as (
    select
      t.user_id,
      t.points,
      rank() over (order by t.points desc, t.last_at asc, t.user_id asc) as rank,
      coalesce(qp.level_id, 0) as level_id,
      -- Public name: never the email address or its prefix (guideline 5.1.2).
      coalesce(nullif(trim(p.full_name), ''), 'Member') as display_name,
      p.avatar_url
    from totals t
    left join public.profiles p on p.id = t.user_id
    left join public.quiz_progress qp on qp.user_id = t.user_id
  )
  select jsonb_agg(
    jsonb_build_object(
      'rank', rank,
      'user_id', user_id,
      'display_name', display_name,
      'avatar_url', avatar_url,
      'points', points,
      'level_id', level_id,
      'is_you', user_id = uid
    )
    order by rank asc
  )
  into result
  from ranked
  where (rank <= 50
    or (my_rank is not null and rank between greatest(1, my_rank - 1) and my_rank + 1))
    -- Ranks stay true; suspended members and members you blocked just
    -- aren't listed (App Review 1.2).
    and public.board_row_visible(user_id);

  return jsonb_build_object(
    'level_id', my_level,
    'rank', my_rank,
    'points', my_points,
    'played', my_rank is not null,
    'rows', coalesce(result, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.quiz_discover_board(text) from public;
grant execute on function public.quiz_discover_board(text) to authenticated;

-- ── quiz_level_board ───────────────────────────────────────────────────────
-- Top 50 in caller's level today + neighbor window around caller.
-- Exposes display name / avatar via security definer (profiles are owner-only).

create or replace function public.quiz_level_board(p_play_date date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  today date := coalesce(p_play_date, (timezone('utc', now()))::date);
  my_level integer;
  my_rank integer;
  my_points integer;
  result jsonb;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  select level_id, points into my_level, my_points
  from public.quiz_daily_scores
  where user_id = uid and play_date = today;

  if my_level is null then
    select level_id into my_level from public.quiz_progress where user_id = uid;
    my_level := coalesce(my_level, 0);
    return jsonb_build_object(
      'level_id', my_level,
      'rank', null,
      'rows', '[]'::jsonb,
      'played_today', false
    );
  end if;

  -- Rank among same level today (points desc, earlier finish wins ties).
  select r.rank into my_rank
  from (
    select
      user_id,
      rank() over (
        order by points desc, finished_at asc, user_id asc
      ) as rank
    from public.quiz_daily_scores
    where play_date = today and level_id = my_level
  ) r
  where r.user_id = uid;

  with ranked as (
    select
      d.user_id,
      d.points,
      d.level_id,
      rank() over (
        order by d.points desc, d.finished_at asc, d.user_id asc
      ) as rank,
      -- Public name: never the email address or its prefix (guideline 5.1.2).
      coalesce(nullif(trim(p.full_name), ''), 'Member') as display_name,
      p.avatar_url
    from public.quiz_daily_scores d
    left join public.profiles p on p.id = d.user_id
    where d.play_date = today and d.level_id = my_level
  ),
  picked as (
    select *
    from ranked
    where
      (rank <= 50
      or rank between greatest(1, my_rank - 1) and my_rank + 1)
      -- Ranks stay true; suspended members and members you blocked just
      -- aren't listed (App Review 1.2).
      and public.board_row_visible(user_id)
  )
  select jsonb_agg(
    jsonb_build_object(
      'rank', rank,
      'user_id', user_id,
      'display_name', display_name,
      'avatar_url', avatar_url,
      'points', points,
      'is_you', user_id = uid
    )
    order by rank asc
  )
  into result
  from (
    select distinct on (rank) *
    from picked
    order by rank, user_id
  ) x;

  return jsonb_build_object(
    'level_id', my_level,
    'rank', my_rank,
    'points', my_points,
    'played_today', true,
    'rows', coalesce(result, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.quiz_level_board(date) from public;
grant execute on function public.quiz_level_board(date) to authenticated;
