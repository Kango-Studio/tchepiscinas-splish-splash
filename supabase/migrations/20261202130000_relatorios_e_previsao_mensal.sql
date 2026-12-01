begin;

alter table public.clients
  add column gerar_mensalidades_auto boolean not null default false,
  add column debito_automatico_cartao boolean not null default false,
  add column mensalidade_reajuste_valor numeric(10,2) check (mensalidade_reajuste_valor > 0),
  add column mensalidade_reajuste_desde date check (extract(day from mensalidade_reajuste_desde) = 1),
  add check ((mensalidade_reajuste_valor is null) = (mensalidade_reajuste_desde is null)),
  add check (not debito_automatico_cartao or forma_pagamento is not distinct from 'cartao');

comment on column public.clients.forma_pagamento is 'cartao | pix | pix_automatico | boleto.';
comment on column public.clients.mensalidade_desde is 'Primeira competência (dia 1) da geração mensal.';

-- Preserve a recorrência implícita dos cadastros existentes.
update public.clients c set gerar_mensalidades_auto = true
from public.plans p
where p.id = c.plan_id and c.billing_type = 'pago'
  and c.forma_pagamento is not null and c.dia_vencimento is not null
  and c.mensalidade_desde is not null and coalesce(c.custom_price, p.default_price) > 0;

do $$
begin
  execute format(
    'create or replace view public.clients_primeira_mensalidade with (security_invoker = true) as
     select v.*, c.gerar_mensalidades_auto, c.debito_automatico_cartao,
            c.mensalidade_reajuste_valor, c.mensalidade_reajuste_desde
     from (%s) v join public.clients c on c.id = v.id',
    rtrim(pg_get_viewdef('public.clients_primeira_mensalidade'::regclass), E';\n ')
  );
end;
$$;

alter table public.cobrancas add column gerada_automaticamente boolean not null default false;

create function public.cobrancas_proteger_previsao()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.tipo = 'mensalidade' and not new.gerada_automaticamente then
    -- A geração e a criação manual serializam pela mesma linha do cliente.
    perform 1 from public.clients where id = new.cliente_id for update;
    if exists (
      select 1 from public.cobrancas x
      where x.cliente_id = new.cliente_id and x.tipo = 'mensalidade' and x.gerada_automaticamente
        and x.vencimento >= date_trunc('month', new.vencimento::timestamp)
        and x.vencimento < date_trunc('month', new.vencimento::timestamp) + interval '1 month'
    ) then
      raise exception 'Já existe uma mensalidade gerada para esta competência. Abra o lançamento existente.';
    end if;
  end if;
  return new;
end;
$$;
create trigger cobrancas_proteger_previsao
before insert on public.cobrancas for each row execute function public.cobrancas_proteger_previsao();

create function public.completar_previsao_mensalidades(p_mes date, p_cliente_id uuid)
returns integer language plpgsql set search_path = '' as $$
declare
  cliente record;
  previsao uuid;
  criadas integer := 0;
  inseridas integer;
begin
  for cliente in
    select c.*, coalesce(c.custom_price, p.default_price) as valor_base
    from public.clients c join public.plans p on p.id = c.plan_id
    where c.active and c.billing_type = 'pago' and c.gerar_mensalidades_auto
      and c.forma_pagamento is not null
      and c.dia_vencimento is not null and c.mensalidade_desde is not null
      and coalesce(c.custom_price, p.default_price) > 0
      and (p_cliente_id is null or c.id = p_cliente_id)
    order by c.id for update of c
  loop
    -- Reajusta previsões geradas aqui, ainda não vencidas nem enviadas.
    for previsao in
      select x.id from public.cobrancas x
      where x.cliente_id = cliente.id and x.tipo = 'mensalidade' and x.gerada_automaticamente
        and x.status = 'pendente' and x.data_envio_link is null
        and x.vencimento >= greatest(cliente.mensalidade_reajuste_desde, p_mes,
          (now() at time zone 'America/Sao_Paulo')::date)
        and cliente.mensalidade_reajuste_desde is not null
        and x.valor <> cliente.mensalidade_reajuste_valor
      for update skip locked
    loop
      update public.cobrancas x set valor = cliente.mensalidade_reajuste_valor
      where x.id = previsao and not exists
        (select 1 from public.mensalidade_historico_envios h where h.cobranca_id = x.id);
    end loop;

    insert into public.cobrancas (cliente_id, tipo, valor, vencimento, gerada_automaticamente)
    select cliente.id, 'mensalidade',
           case when mes >= cliente.mensalidade_reajuste_desde
             then cliente.mensalidade_reajuste_valor else cliente.valor_base end,
           mes + (least(cliente.dia_vencimento,
             extract(day from mes + interval '1 month - 1 day')::int) - 1),
           true
    from (
      select g::date as mes
      from generate_series(greatest(cliente.mensalidade_desde, p_mes)::timestamp,
                           p_mes + interval '2 months', interval '1 month') g
    ) meses
    where not exists (
      select 1 from public.cobrancas x
      where x.cliente_id = cliente.id and x.tipo = 'mensalidade'
        and x.vencimento >= mes and x.vencimento < mes + interval '1 month'
    )
    on conflict do nothing;
    get diagnostics inseridas = row_count;
    criadas := criadas + inseridas;
  end loop;
  return criadas;
end;
$$;
revoke all on function public.completar_previsao_mensalidades(date, uuid) from public, anon, authenticated;

create or replace function public.gerar_mensalidades(p_cliente_id uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Sem permissão.' using errcode = '42501';
  end if;
  return public.completar_previsao_mensalidades(
    date_trunc('month', now() at time zone 'America/Sao_Paulo')::date, p_cliente_id);
end;
$$;

create function public.clients_salvar_previsao_mensalidades()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  faltam text[] := array[]::text[];
  valor numeric;
begin
  if tg_op = 'UPDATE' and old.active and not new.active then
    return null;
  end if;
  if new.gerar_mensalidades_auto and new.billing_type = 'pago' then
    select coalesce(new.custom_price, p.default_price) into valor
    from public.plans p where p.id = new.plan_id;
    if new.forma_pagamento is null then faltam := array_append(faltam, 'forma de pagamento'); end if;
    if coalesce(valor, 0) <= 0 then faltam := array_append(faltam, 'valor da mensalidade maior que zero'); end if;
    if new.dia_vencimento is null then faltam := array_append(faltam, 'dia do vencimento'); end if;
    if new.mensalidade_desde is null then faltam := array_append(faltam, 'mês e ano de início'); end if;
    if cardinality(faltam) > 0 then
      raise exception 'Para gerar mensalidades, preencha: %.', array_to_string(faltam, ', ');
    end if;
    perform public.completar_previsao_mensalidades(
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date, new.id);
  end if;
  return null;
end;
$$;
revoke all on function public.clients_salvar_previsao_mensalidades() from public, anon, authenticated;

create trigger clients_salvar_previsao_mensalidades
after insert or update of gerar_mensalidades_auto, forma_pagamento, custom_price, plan_id,
  dia_vencimento, mensalidade_desde, mensalidade_reajuste_valor, mensalidade_reajuste_desde,
  billing_type, active on public.clients
for each row execute function public.clients_salvar_previsao_mensalidades();

create extension if not exists pg_cron with schema pg_catalog;
-- 04h UTC = 01h em São Paulo. A execução diária recupera lacunas após indisponibilidade.
select cron.schedule('tche-piscinas-previsao-mensalidades', '0 4 * * *',
  $$select public.completar_previsao_mensalidades(
    date_trunc('month', now() at time zone 'America/Sao_Paulo')::date, null)$$);

alter table public.report_sends
  add column sent_by uuid default auth.uid(),
  add column corrected_at timestamptz,
  add column corrected_by uuid;
drop index public.report_sends_unique_idx;
create unique index report_sends_unique_idx
  on public.report_sends (kind, coalesce(pool_tech_id, client_id), period_start)
  where corrected_at is null;

alter table public.mensalidade_envios
  add column report_send_id uuid references public.report_sends(id) on delete restrict,
  add column vencimento_enviado date,
  add column valor_enviado numeric(10,2),
  add column corrigido_em timestamptz,
  add column corrigido_por uuid;
create index mensalidade_envios_report_send_idx on public.mensalidade_envios(report_send_id);

create or replace view public.mensalidade_historico_envios with (security_invoker = true) as
select 'mensalidade:' || e.id as id, e.cobranca_id, c.vencimento,
       e.registrado_em, e.registrado_por, 'Cobrança enviada'::text as origem,
       e.corrigido_em, e.corrigido_por
from public.mensalidade_envios e join public.cobrancas c on c.id = e.cobranca_id
where c.tipo = 'mensalidade'
union all
select 'link:' || e.id, e.cobranca_id, c.vencimento,
       e.registrado_em, e.registrado_por, 'Link de pagamento enviado', null, null
from public.cobranca_link_eventos e join public.cobrancas c on c.id = e.cobranca_id
where c.tipo = 'mensalidade' and e.acao = 'confirmou_envio';

create view public.relatorio_cobrancas_enviadas with (security_invoker = true) as
select e.id, r.id as report_send_id, r.period_start, r.client_id,
       e.cobranca_id, coalesce(e.vencimento_enviado, c.vencimento) as vencimento,
       coalesce(e.valor_enviado, c.valor) as valor, e.registrado_em, e.corrigido_em
from public.report_sends r
join public.mensalidade_envios e on e.report_send_id = r.id
join public.cobrancas c on c.id = e.cobranca_id;
revoke all on public.relatorio_cobrancas_enviadas from public, anon;
grant select on public.relatorio_cobrancas_enviadas to authenticated;

create function public.registrar_relatorio_e_cobranca(
  p_cliente_id uuid, p_mes_relatorio date, p_cobranca_id uuid, p_operacao_id uuid
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  relatorio uuid;
  alvo public.cobrancas;
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Sem permissão.' using errcode = '42501';
  end if;
  if p_cliente_id is null or p_operacao_id is null or p_mes_relatorio is null
    or extract(day from p_mes_relatorio) <> 1 then
    raise exception 'Informe o mês do relatório.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_cliente_id::text || ':' || p_mes_relatorio::text, 0));
  select * into alvo from public.cobrancas where id = p_cobranca_id for update;
  if alvo.id is null or alvo.cliente_id <> p_cliente_id or alvo.tipo <> 'mensalidade' then
    raise exception 'Escolha uma mensalidade deste cliente.';
  end if;
  if exists (select 1 from public.relatorio_cobrancas_enviadas e
      where e.cobranca_id = alvo.id and e.period_start = p_mes_relatorio
        and e.client_id = p_cliente_id and (e.corrigido_em is null or e.id = p_operacao_id)) then
    return;
  end if;
  if exists (select 1 from public.mensalidade_envios where id = p_operacao_id) then
    raise exception 'Esta operação já foi usada em outro envio.';
  end if;
  if alvo.status in ('pago', 'cancelado') then
    raise exception 'A mensalidade selecionada precisa estar em aberto.';
  end if;
  insert into public.report_sends(kind, client_id, period_start, period_end, sent_by)
  values ('atendimentos', p_cliente_id, p_mes_relatorio,
          (p_mes_relatorio + interval '1 month - 1 day')::date, auth.uid())
  on conflict do nothing returning id into relatorio;
  if relatorio is null then
    select id into strict relatorio from public.report_sends
    where kind = 'atendimentos' and client_id = p_cliente_id
      and period_start = p_mes_relatorio and corrected_at is null for update;
  end if;
  perform public.registrar_envio_mensalidade(alvo.id, p_operacao_id);
  update public.mensalidade_envios set report_send_id = relatorio,
    vencimento_enviado = alvo.vencimento, valor_enviado = alvo.valor
  where id = p_operacao_id and report_send_id is null;
end;
$$;

create function public.corrigir_envio_relatorio(p_relatorio_id uuid, p_envio_cobranca_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Sem permissão.' using errcode = '42501';
  end if;
  if p_relatorio_id is not null and p_envio_cobranca_id is not null and not exists (
    select 1 from public.mensalidade_envios
    where id = p_envio_cobranca_id and report_send_id = p_relatorio_id
  ) then
    raise exception 'Os registros selecionados pertencem a envios diferentes.';
  end if;
  update public.report_sends set corrected_at = now(), corrected_by = auth.uid()
  where id = p_relatorio_id and kind = 'atendimentos' and corrected_at is null;
  update public.mensalidade_envios set corrigido_em = now(), corrigido_por = auth.uid()
  where id = p_envio_cobranca_id and report_send_id is not null and corrigido_em is null;
end;
$$;

revoke all on function public.registrar_relatorio_e_cobranca(uuid, date, uuid, uuid) from public, anon;
revoke all on function public.corrigir_envio_relatorio(uuid, uuid) from public, anon;
grant execute on function public.registrar_relatorio_e_cobranca(uuid, date, uuid, uuid) to authenticated;
grant execute on function public.corrigir_envio_relatorio(uuid, uuid) to authenticated;

select public.completar_previsao_mensalidades(
  date_trunc('month', now() at time zone 'America/Sao_Paulo')::date, null);

commit;
