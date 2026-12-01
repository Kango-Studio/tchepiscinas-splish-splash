begin;

alter table public.cobrancas add column forma_pagamento_baixa text
  check (forma_pagamento_baixa in ('pix', 'pix_automatico', 'cartao', 'boleto'));
create index cobrancas_mensalidades_competencia_idx on public.cobrancas (vencimento, id)
  where tipo = 'mensalidade';

create or replace function public.limpar_forma_pagamento_baixa()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status <> 'pago' then
    new.forma_pagamento_baixa := null;
  end if;
  return new;
end;
$$;

create trigger cobrancas_limpar_forma_pagamento_baixa
  before update on public.cobrancas
  for each row execute function public.limpar_forma_pagamento_baixa();

-- Mantém a ordem das colunas da view consumida pela ficha e pelas pendências.
create or replace view public.cobrancas_situacao with (security_invoker = true) as
select c.id, c.cliente_id, c.tipo, c.kit_compra_id, c.valor, c.vencimento,
       c.parcela_atual, c.total_parcelas, c.link_pagamento, c.data_envio_link,
       c.data_pagamento, c.status, c.observacao, c.created_at, c.updated_at,
       case
         when c.status in ('pendente', 'link_enviado', 'atrasado')
           and c.vencimento < (now() at time zone 'America/Sao_Paulo')::date then 'atrasado'
         when c.status = 'atrasado' then 'pendente'
         else c.status
       end as situacao,
       case when c.status in ('pendente', 'link_enviado', 'atrasado')
              and c.vencimento < (now() at time zone 'America/Sao_Paulo')::date
         then (now() at time zone 'America/Sao_Paulo')::date - c.vencimento
         else 0
       end as dias_atraso,
       c.forma_pagamento_baixa
from public.cobrancas c;

create table public.mensalidade_envios (
  id uuid primary key,
  cobranca_id uuid not null references public.cobrancas(id) on delete restrict,
  registrado_em timestamptz not null default now(),
  registrado_por uuid not null
);
create index mensalidade_envios_cobranca_idx on public.mensalidade_envios (cobranca_id);
alter table public.mensalidade_envios enable row level security;
revoke all on public.mensalidade_envios from public, anon, authenticated;
grant select on public.mensalidade_envios to authenticated;
create policy mensalidade_envios_admin_select on public.mensalidade_envios
  for select to authenticated using ((select public.is_admin()));

create function public.registrar_envio_mensalidade(p_cobranca_id uuid, p_operacao_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  alvo public.cobrancas;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Sem permissão.' using errcode = '42501';
  end if;

  select * into alvo from public.cobrancas where id = p_cobranca_id for update;
  if exists (select 1 from public.mensalidade_envios where id = p_operacao_id
      and cobranca_id = p_cobranca_id and registrado_por = auth.uid()) then
    return;
  end if;
  if alvo.id is null or alvo.tipo <> 'mensalidade' or alvo.status in ('pago', 'cancelado') then
    raise exception 'A mensalidade não está em aberto. Atualize a página.';
  end if;
  insert into public.mensalidade_envios (id, cobranca_id, registrado_por)
    values (p_operacao_id, alvo.id, auth.uid());
end;
$$;
revoke all on function public.registrar_envio_mensalidade(uuid, uuid) from public, anon;
grant execute on function public.registrar_envio_mensalidade(uuid, uuid) to authenticated;

create view public.mensalidade_historico_envios with (security_invoker = true) as
select 'mensalidade:' || e.id as id, e.cobranca_id, c.vencimento,
       e.registrado_em, e.registrado_por, 'Cobrança enviada'::text as origem
from public.mensalidade_envios e join public.cobrancas c on c.id = e.cobranca_id
where c.tipo = 'mensalidade'
union all
select 'link:' || e.id, e.cobranca_id, c.vencimento,
       e.registrado_em, e.registrado_por, 'Link de pagamento enviado'
from public.cobranca_link_eventos e join public.cobrancas c on c.id = e.cobranca_id
where c.tipo = 'mensalidade' and e.acao = 'confirmou_envio';

revoke all on public.mensalidade_historico_envios from public, anon;
grant select on public.mensalidade_historico_envios to authenticated;

-- Lacunas históricas são regularizadas com o valor da época informado no
-- lançamento manual. O cadastro só contém o preço atual do plano.
create or replace function public.gerar_mensalidades(p_cliente_id uuid default null)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  current_month date := date_trunc('month', (now() at time zone 'America/Sao_Paulo'))::date;
  created integer;
begin
  if not (select public.is_admin()) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  insert into public.cobrancas (cliente_id, tipo, valor, vencimento)
  select c.id, 'mensalidade', coalesce(c.custom_price, p.default_price),
         (m.mes + (least(c.dia_vencimento,
                    extract(day from (m.mes + interval '1 month - 1 day'))::int) - 1))::date
  from public.clients c
  join public.plans p on p.id = c.plan_id
  cross join lateral (
    select g::date as mes
    from generate_series(greatest(c.mensalidade_desde, current_month),
                         (current_month + interval '1 month')::date, interval '1 month') g
  ) m
  where c.active and c.billing_type = 'pago'
    and c.dia_vencimento is not null and c.mensalidade_desde is not null
    and coalesce(c.custom_price, p.default_price) > 0
    and (p_cliente_id is null or c.id = p_cliente_id)
    and not exists (
      select 1 from public.cobrancas x
      where x.cliente_id = c.id and x.tipo = 'mensalidade'
        and x.vencimento >= m.mes and x.vencimento < (m.mes + interval '1 month')::date
    )
  on conflict do nothing;
  get diagnostics created = row_count;
  return created;
end;
$$;

commit;
