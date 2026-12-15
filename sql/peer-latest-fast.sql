-- ---------------------------------------------------------------------------
-- Fast peer_ig_latest (15 Dec 2026; applied as migration peer_latest_fast).
--
-- Why: Supabase warned that the project was using up its Disk IO budget. 94%
-- of all temp-file writes since July came from the old peer_ig_latest view.
-- Every read rebuilt it from scratch: it sorted all ~455,000 daily metric
-- rows to find each post's latest counts and then the medians, spilling to
-- disk (~30 MB a read, 13 seconds). The Listening tabs and the digest read it
-- in pages of 1,000, so one desk view rebuilt it up to ~45 times.
--
-- Now the latest counts and each account's median live in two small tables
-- that the metrics writes keep current (one statement trigger per collector
-- batch, so one recompute per account read). The view is plain joins, so the
-- page's filters and order reach the indexes. Same columns, same meaning.
-- ---------------------------------------------------------------------------

-- Each post's most recent counts.
create table if not exists public.peer_ig_media_latest (
  media_id        text primary key references public.peer_ig_media(media_id) on delete cascade,
  collected_date  date not null,
  like_count      bigint,
  comments_count  bigint,
  followers_count bigint
);

-- Each account's median engagement over its settled posts (3+ days old when
-- counted) from the last 120 days.
create table if not exists public.peer_ig_baseline (
  username          text primary key,
  median_engagement double precision,
  baseline_posts    bigint not null,
  computed_at       timestamptz not null default now()
);

create index if not exists peer_ig_media_time_idx on public.peer_ig_media ("timestamp" desc, media_id);

-- Recompute the baselines of some accounts (all when users is null).
create or replace function public.peer_ig_refresh_baseline(users text[] default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from peer_ig_baseline b where users is null or b.username = any(users);
  insert into peer_ig_baseline (username, median_engagement, baseline_posts)
  select m.username,
         percentile_cont(0.5) within group (order by coalesce(l.like_count, 0) + coalesce(l.comments_count, 0)),
         count(*)
    from peer_ig_media m
    join peer_ig_media_latest l using (media_id)
   where (users is null or m.username = any(users))
     and (l.collected_date - m.timestamp::date) >= 3
     and m.timestamp > now() - interval '120 days'
   group by m.username;
end
$$;

-- After each collector batch: carry the new counts over and refresh the
-- medians of the accounts touched. Two triggers because a trigger with
-- transition tables can only watch one event; an upsert fires both.
create or replace function public.peer_ig_metrics_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare users text[];
begin
  insert into peer_ig_media_latest as t (media_id, collected_date, like_count, comments_count, followers_count)
  select distinct on (n.media_id) n.media_id, n.collected_date, n.like_count, n.comments_count, n.followers_count
    from new_rows n
   order by n.media_id, n.collected_date desc
  on conflict (media_id) do update
     set collected_date = excluded.collected_date, like_count = excluded.like_count,
         comments_count = excluded.comments_count, followers_count = excluded.followers_count
   where excluded.collected_date >= t.collected_date;
  select array_agg(distinct m.username) into users
    from peer_ig_media m where m.media_id in (select media_id from new_rows);
  if users is not null then perform peer_ig_refresh_baseline(users); end if;
  return null;
end
$$;

drop trigger if exists peer_ig_metrics_sync_ins on public.peer_ig_media_metrics;
create trigger peer_ig_metrics_sync_ins after insert on public.peer_ig_media_metrics
  referencing new table as new_rows for each statement execute function public.peer_ig_metrics_sync();
drop trigger if exists peer_ig_metrics_sync_upd on public.peer_ig_media_metrics;
create trigger peer_ig_metrics_sync_upd after update on public.peer_ig_media_metrics
  referencing new table as new_rows for each statement execute function public.peer_ig_metrics_sync();

-- Fill both from what is already stored.
insert into public.peer_ig_media_latest (media_id, collected_date, like_count, comments_count, followers_count)
select distinct on (x.media_id) x.media_id, x.collected_date, x.like_count, x.comments_count, x.followers_count
  from public.peer_ig_media_metrics x
 order by x.media_id, x.collected_date desc
on conflict (media_id) do nothing;
select public.peer_ig_refresh_baseline(null);

-- Same columns in the same order, so create or replace keeps the grants.
create or replace view public.peer_ig_latest as
select m.media_id, m.username, a.label, a.country, a.topic,
       m.media_type, m.media_product_type, m.caption, m.permalink, m.timestamp,
       l.collected_date, l.like_count, l.comments_count, l.followers_count,
       coalesce(l.like_count, 0) + coalesce(l.comments_count, 0) as engagement,
       (l.collected_date - m.timestamp::date) >= 3 as settled,
       a.stance,
       b.median_engagement, b.baseline_posts,
       case when b.median_engagement > 0
            then round(((coalesce(l.like_count, 0) + coalesce(l.comments_count, 0)) / b.median_engagement)::numeric, 2) end as vs_median
  from public.peer_ig_media m
  join public.peer_ig_media_latest l using (media_id)
  join public.peer_ig_accounts a using (username)
  left join public.peer_ig_baseline b using (username);

alter view public.peer_ig_latest set (security_invoker = true);

alter table public.peer_ig_media_latest enable row level security;
alter table public.peer_ig_baseline     enable row level security;
revoke all on public.peer_ig_media_latest, public.peer_ig_baseline from anon, authenticated;
revoke all on function public.peer_ig_refresh_baseline(text[]) from public, anon, authenticated;
revoke all on function public.peer_ig_metrics_sync() from public, anon, authenticated;
grant select on public.peer_ig_media_latest, public.peer_ig_baseline to meta_readonly;
drop policy if exists meta_readonly_select_peer_ig_media_latest on public.peer_ig_media_latest;
create policy meta_readonly_select_peer_ig_media_latest on public.peer_ig_media_latest for select to meta_readonly using (true);
drop policy if exists meta_readonly_select_peer_ig_baseline on public.peer_ig_baseline;
create policy meta_readonly_select_peer_ig_baseline on public.peer_ig_baseline for select to meta_readonly using (true);
