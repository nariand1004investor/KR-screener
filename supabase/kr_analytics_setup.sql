-- 1. 일별 집계 테이블 (KST 기준 날짜)
create table if not exists public.kr_daily_stats (
  stat_date date primary key,
  unique_visitors integer not null default 0,
  page_views integer not null default 0,
  downloads integer not null default 0,
  updated_at timestamptz not null default now()
);

-- 2. 일별 순방문자(UV) 중복 방지 해시 테이블 (원본 IP 미저장)
create table if not exists public.kr_visitor_daily_uniques (
  stat_date date not null,
  visitor_hash text not null,
  first_seen_at timestamptz not null default now(),
  primary key (stat_date, visitor_hash)
);

-- 3. 엑셀 다운로드 이벤트 로그 테이블
create table if not exists public.kr_download_events (
  id bigint generated always as identity primary key,
  stat_date date not null,
  ticker text not null,
  corp_code text,
  company_name text not null,
  visitor_hash text,
  device_type text not null default 'desktop',
  created_at timestamptz not null default now()
);

create index if not exists idx_kr_download_events_stat_date
  on public.kr_download_events (stat_date desc);
create index if not exists idx_kr_download_events_created_at
  on public.kr_download_events (created_at desc);
create index if not exists idx_kr_download_events_ticker
  on public.kr_download_events (ticker);

-- 4. RLS 활성화 (anon/authenticated 외부 접근 원천 차단, 서버 service_role만 허용)
alter table public.kr_daily_stats enable row level security;
alter table public.kr_visitor_daily_uniques enable row level security;
alter table public.kr_download_events enable row level security;

-- 5. 원자적 방문자 집계 함수
create or replace function public.kr_record_visit(
  p_stat_date date,
  p_visitor_hash text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count integer := 0;
begin
  insert into public.kr_visitor_daily_uniques (stat_date, visitor_hash)
  values (p_stat_date, p_visitor_hash)
  on conflict (stat_date, visitor_hash) do nothing;

  get diagnostics v_row_count = row_count;

  insert into public.kr_daily_stats (stat_date, unique_visitors, page_views, downloads, updated_at)
  values (p_stat_date, case when v_row_count > 0 then 1 else 0 end, 1, 0, now())
  on conflict (stat_date) do update
  set
    unique_visitors = public.kr_daily_stats.unique_visitors + (case when v_row_count > 0 then 1 else 0 end),
    page_views = public.kr_daily_stats.page_views + 1,
    updated_at = now();
end;
$$;

-- 6. 원자적 다운로드 집계 함수
create or replace function public.kr_record_download(
  p_stat_date date,
  p_ticker text,
  p_corp_code text,
  p_company_name text,
  p_visitor_hash text,
  p_device_type text default 'desktop'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.kr_download_events (
    stat_date, ticker, corp_code, company_name, visitor_hash, device_type
  )
  values (
    p_stat_date, p_ticker, p_corp_code, p_company_name, p_visitor_hash, coalesce(p_device_type, 'desktop')
  );

  insert into public.kr_daily_stats (stat_date, unique_visitors, page_views, downloads, updated_at)
  values (p_stat_date, 0, 0, 1, now())
  on conflict (stat_date) do update
  set
    downloads = public.kr_daily_stats.downloads + 1,
    updated_at = now();
end;
$$;

-- 7. RPC 실행 권한을 service_role로 제한
revoke all on function public.kr_record_visit(date, text) from public, anon, authenticated;
grant execute on function public.kr_record_visit(date, text) to service_role;

revoke all on function public.kr_record_download(date, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.kr_record_download(date, text, text, text, text, text) to service_role;

-- 8. 종목별 다운로드 상세 집계 인덱스 및 RPC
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
