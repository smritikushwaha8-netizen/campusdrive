-- Run once in the Supabase SQL editor.
create table tenants(id uuid primary key default gen_random_uuid(), name text unique not null, invite_code text unique not null);
create table users(id uuid primary key default gen_random_uuid(), email text unique not null, password_hash text not null,
  tenant_id uuid not null references tenants, role text not null check (role in ('owner','member')));
create table files(id uuid primary key default gen_random_uuid(), tenant_id uuid not null references tenants, name text not null, unique(tenant_id,name));
create table versions(id uuid primary key default gen_random_uuid(), file_id uuid not null references files on delete cascade,
  tenant_id uuid not null, number int not null, size bigint not null, hash text not null, path text not null, mime text not null,
  created_at timestamptz default now());
create table shares(token text primary key, version_id uuid not null references versions on delete cascade,
  tenant_id uuid not null, created_by text not null, expires_at timestamptz not null);
create table logs(id bigserial primary key, tenant_id uuid not null, user_email text not null, action text not null,
  file_name text not null, at timestamptz default now());

-- RLS with no policies: only the backend's service key can read or write.
alter table tenants enable row level security; alter table users enable row level security;
alter table files enable row level security; alter table versions enable row level security;
alter table shares enable row level security; alter table logs enable row level security;
insert into storage.buckets(id,name,public) values ('vault','vault',false);

-- Identical content counts once (deduplication).
create function used_bytes(p_tenant uuid) returns bigint language sql as $$
  select coalesce(sum(size),0)::bigint from (select distinct hash,size from versions where tenant_id=p_tenant) s $$;

-- Atomic: lock the tenant, add a version, prune old ones, then check the quota.
create function add_version(p_tenant uuid,p_name text,p_size bigint,p_hash text,p_path text,p_mime text,p_quota bigint,p_keep int)
returns json language plpgsql as $$
declare f uuid; before bigint; after bigint; n int; removed json;
begin
  perform 1 from tenants where id=p_tenant for update;
  before := used_bytes(p_tenant);
  insert into files(tenant_id,name) values(p_tenant,p_name) on conflict(tenant_id,name) do update set name=excluded.name returning id into f;
  select coalesce(max(number),0)+1 into n from versions where file_id=f;
  insert into versions(file_id,tenant_id,number,size,hash,path,mime) values(f,p_tenant,n,p_size,p_hash,p_path,p_mime);
  with d as (delete from versions where file_id=f and number not in
    (select number from versions where file_id=f order by number desc limit p_keep) returning path)
  select coalesce(json_agg(path),'[]') into removed from d;
  after := used_bytes(p_tenant);
  if after > p_quota and after > before then raise exception 'QUOTA:%', before; end if;
  return json_build_object('file_id',f,'version',n,'removed',removed);
end $$;
