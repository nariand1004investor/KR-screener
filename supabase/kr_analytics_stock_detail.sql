-- 기간별/종목별 조회 성능을 위한 복합 인덱스
create index if not exists idx_kr_download_events_stat_date_ticker
  on public.kr_download_events (stat_date desc, ticker);

-- 기간 내 종목별 다운로드 집계 + 직전 동일 기간 건수 비교 RPC
create or replace function public.kr_get_stock_download_stats(
  p_start_date date default null,
  p_end_date date default null,
  p_prev_start_date date default null,
  p_prev_end_date date default null
)
returns table (
  ticker text,
  company_name text,
  corp_code text,
  downloads bigint,
  daily_unique_downloaders bigint,
  active_days bigint,
  desktop_count bigint,
  mobile_count bigint,
  inapp_count bigint,
  first_downloaded_at timestamptz,
  last_downloaded_at timestamptz,
  prev_downloads bigint
)
language sql
security definer
set search_path = public
as $$
  with cur as (
    select
      e.ticker,
      (array_agg(e.company_name order by e.created_at desc))[1] as company_name,
      (array_agg(e.corp_code order by e.created_at desc) filter (where e.corp_code is not null))[1] as corp_code,
      count(*)::bigint as downloads,
      count(distinct (e.stat_date::text || ':' || coalesce(e.visitor_hash, 'anon-' || e.id::text)))::bigint as daily_unique_downloaders,
      count(distinct e.stat_date)::bigint as active_days,
      count(*) filter (where e.device_type = 'desktop')::bigint as desktop_count,
      count(*) filter (where e.device_type = 'mobile')::bigint as mobile_count,
      count(*) filter (where e.device_type = 'inapp')::bigint as inapp_count,
      min(e.created_at) as first_downloaded_at,
      max(e.created_at) as last_downloaded_at
    from public.kr_download_events e
    where (p_start_date is null or e.stat_date >= p_start_date)
      and (p_end_date is null or e.stat_date <= p_end_date)
    group by e.ticker
  ),
  prev as (
    select
      e.ticker,
      count(*)::bigint as prev_downloads
    from public.kr_download_events e
    where p_prev_start_date is not null
      and p_prev_end_date is not null
      and e.stat_date >= p_prev_start_date
      and e.stat_date <= p_prev_end_date
    group by e.ticker
  )
  select
    c.ticker,
    c.company_name,
    c.corp_code,
    c.downloads,
    c.daily_unique_downloaders,
    c.active_days,
    c.desktop_count,
    c.mobile_count,
    c.inapp_count,
    c.first_downloaded_at,
    c.last_downloaded_at,
    coalesce(p.prev_downloads, 0)::bigint as prev_downloads
  from cur c
  left join prev p on p.ticker = c.ticker
  order by c.downloads desc, c.last_downloaded_at desc;
$$;

revoke all on function public.kr_get_stock_download_stats(date, date, date, date) from public, anon, authenticated;
grant execute on function public.kr_get_stock_download_stats(date, date, date, date) to service_role;

notify pgrst, 'reload schema';
