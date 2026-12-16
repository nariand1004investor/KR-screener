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
