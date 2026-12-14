-- ===========================================================================
-- Narsil — leaderboard names without email addresses (App Review 5.1.2)
-- ---------------------------------------------------------------------------
-- The Hall boards used to fall back to the part of a member's email before
-- the "@" when they had no display name — publishing it to every player.
-- Members without a name now appear as "Member".
--
-- This file only re-creates the three board functions, copied from their
-- source files (quiz-halls.sql and quiz-levels.sql, which carry the same
-- fix). Run it instead of re-running quiz-levels.sql: that file also
-- defines the quiz-score functions that integrity-guards.sql later hardens,
-- and re-running it would undo those guards.
--
-- REQUIRES: quiz-levels.sql (11), quiz-scores.sql (27), quiz-halls.sql (37)
--
-- HOW TO RUN:
--   Supabase → SQL Editor → paste → Run. Safe to re-run.
-- ===========================================================================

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
  where rank <= 50
    or (my_rank is not null and rank between greatest(1, my_rank - 1) and my_rank + 1);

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
  where rank <= 50
    or (my_rank is not null and rank between greatest(1, my_rank - 1) and my_rank + 1);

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
      rank <= 50
      or rank between greatest(1, my_rank - 1) and my_rank + 1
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
