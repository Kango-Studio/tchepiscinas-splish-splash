alter table public.clients
  add column if not exists primeira_mensalidade_em date,
  add column if not exists mensalidade_inicio_original date;

comment on column public.clients.primeira_mensalidade_em is
  'Data histórica confirmada da primeira mensalidade, usada pelo indicador.';
comment on column public.clients.mensalidade_inicio_original is
  'Primeiro mês configurado para a recorrência, preservado nas reativações.';

update public.clients
set mensalidade_inicio_original = mensalidade_desde
where mensalidade_inicio_original is null and mensalidade_desde is not null;

create or replace function public.clients_guardar_inicio_mensalidade()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.mensalidade_inicio_original :=
      coalesce(old.mensalidade_inicio_original, old.mensalidade_desde, new.mensalidade_desde);
  else
    new.mensalidade_inicio_original := new.mensalidade_desde;
  end if;
  return new;
end;
$$;

-- A ordem dos nomes faz este gatilho rodar antes do ajuste de reativação.
drop trigger if exists clients_guardar_inicio_mensalidade on public.clients;
create trigger clients_guardar_inicio_mensalidade
  before insert or update of mensalidade_desde, active on public.clients
  for each row execute function public.clients_guardar_inicio_mensalidade();

create or replace view public.clients_primeira_mensalidade
with (security_invoker = true)
as
select c.*,
       coalesce(c.primeira_mensalidade_em,
                least(c.mensalidade_inicio_original, historico.primeiro_mes))
         as primeira_mensalidade_referencia
from public.clients c
left join (
  select cliente_id, date_trunc('month', min(vencimento)::timestamp)::date as primeiro_mes
  from public.cobrancas
  where tipo = 'mensalidade' and status <> 'cancelado'
  group by cliente_id
) historico on historico.cliente_id = c.id;

revoke all on public.clients_primeira_mensalidade from public, anon;
grant select on public.clients_primeira_mensalidade to authenticated, service_role;
