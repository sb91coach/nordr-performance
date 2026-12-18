-- 006 Publications: catalogue mirror, anonymous page events, confirmed sales.
-- Prepares the website for NORDR NEXUS (Book & Product Sales agent) reporting.
-- Not required for the publication pages to work. Run in the Supabase SQL Editor
-- after 005, then set PUBLICATION_EVENTS_ENABLED=true in Vercel to start storing events.

-- Catalogue mirror. The website's source of truth is data/publications.json;
-- this table lets NEXUS read the same product records.
create table if not exists public.publications (
  id text primary key,                         -- e.g. NP-001
  slug text not null unique,
  title text not null,
  author text not null,
  type text not null default 'Book',
  format text,
  price numeric(10,2),
  currency text not null default 'GBP',
  purchase_platform text,
  purchase_url text,
  payhip_product_key text,
  cover_url text,
  subtitle text,
  status text not null default 'draft' check (status in ('draft','published','archived')),
  featured boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Anonymous interaction events from the website. No IP, user agent or visitor id.
-- purchase_click / outbound_payhip are purchase INTENT, not sales.
create table if not exists public.publication_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event_name text not null,
  publication_id text,
  publication_slug text,
  path text,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  ref text,
  label text,
  placement text,
  outbound_host text,
  embedded_checkout boolean not null default false
);
create index if not exists publication_events_pub_time on public.publication_events (publication_id, created_at desc);
create index if not exists publication_events_name_time on public.publication_events (event_name, created_at desc);

-- Confirmed sales. Only insert rows backed by verified Payhip transaction data
-- (Payhip webhook or export). Never derive rows from website clicks.
create table if not exists public.publication_sales (
  id bigint generated always as identity primary key,
  publication_id text references public.publications(id),
  source text not null default 'payhip',
  source_transaction_id text not null,
  sold_at timestamptz not null,
  amount numeric(10,2) not null,
  currency text not null,
  coupon_code text,
  verified_at timestamptz not null default now(),
  unique (source, source_transaction_id)
);

alter table public.publications enable row level security;
alter table public.publication_events enable row level security;
alter table public.publication_sales enable row level security;

-- The service role (website API, NEXUS server) bypasses RLS. Admins can read,
-- once the admin workbench (004) has created public.is_nordr_admin().
do $$
begin
  if to_regprocedure('public.is_nordr_admin()') is not null then
    execute 'drop policy if exists publications_admin_select on public.publications';
    execute 'create policy publications_admin_select on public.publications for select to authenticated using (public.is_nordr_admin())';
    execute 'drop policy if exists publication_events_admin_select on public.publication_events';
    execute 'create policy publication_events_admin_select on public.publication_events for select to authenticated using (public.is_nordr_admin())';
    execute 'drop policy if exists publication_sales_admin_select on public.publication_sales';
    execute 'create policy publication_sales_admin_select on public.publication_sales for select to authenticated using (public.is_nordr_admin())';
    execute 'grant select on table public.publications, public.publication_events, public.publication_sales to authenticated';
  end if;
end;
$$;

grant select, insert, update, delete on table public.publications, public.publication_events, public.publication_sales to service_role;
grant usage on all sequences in schema public to service_role;

insert into public.publications (id, slug, title, subtitle, author, type, format, price, currency, purchase_platform, purchase_url, payhip_product_key, cover_url, status, featured)
values ('NP-001', 'understand-the-human', 'Understand the Human. Improve the System.', 'A Practical Philosophy for Human Performance', 'Sam Brindle', 'Book', 'Digital edition (PDF)', 11.99, 'GBP', 'Payhip', 'https://payhip.com/b/aw0sn', 'aw0sn', 'https://nordrperformance.com/assets/publications/understand-the-human/cover.webp', 'published', true)
on conflict (id) do nothing;

notify pgrst, 'reload schema';
