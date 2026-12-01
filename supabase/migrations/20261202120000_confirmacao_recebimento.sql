begin;

create table public.mensalidade_baixas (
  id uuid primary key,
  cobranca_id uuid not null references public.cobrancas(id) on delete restrict,
  acao text not null check (acao in ('confirmar', 'corrigir')),
  registrado_em timestamptz not null default clock_timestamp(),
  registrado_por uuid not null,
  valor numeric(10, 2) not null,
  vencimento date not null,
  data_pagamento date not null,
  forma_pagamento text,
  observacao text check (char_length(observacao) <= 2000),
  status_anterior text not null
);
create index mensalidade_baixas_cobranca_idx
  on public.mensalidade_baixas (cobranca_id, registrado_em desc, id);
alter table public.mensalidade_baixas enable row level security;
revoke all on public.mensalidade_baixas from public, anon, authenticated;
grant select on public.mensalidade_baixas to authenticated;
create policy mensalidade_baixas_admin_select on public.mensalidade_baixas
  for select to authenticated using ((select public.is_admin()));

-- Mantém as baixas legadas e impede que uma edição comum altere o recebido.
create function public.proteger_baixa_mensalidade()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then
      if old.tipo = 'mensalidade' and old.status = 'pago' then
        raise exception 'Corrija a baixa no Controle de pagamentos antes de excluir a mensalidade.';
      end if;
    elsif tg_op = 'UPDATE' then
      if old.tipo = 'mensalidade' and old.status = 'pago'
        and (new.tipo, new.status, new.cliente_id, new.valor, new.vencimento,
             new.data_pagamento, new.forma_pagamento_baixa)
          is distinct from
            (old.tipo, old.status, old.cliente_id, old.valor, old.vencimento,
             old.data_pagamento, old.forma_pagamento_baixa) then
        raise exception 'Corrija a baixa no Controle de pagamentos antes de alterar este recebimento.';
      end if;
      if new.tipo = 'mensalidade' and new.status = 'pago'
        and (old.tipo <> 'mensalidade' or old.status <> 'pago') then
        raise exception 'Use Confirmar recebimento para baixar a mensalidade.';
      end if;
    elsif new.tipo = 'mensalidade' and new.status = 'pago' then
      raise exception 'Lance a mensalidade e use Confirmar recebimento para dar baixa.';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger cobrancas_proteger_baixa_mensalidade
  before insert or update or delete on public.cobrancas
  for each row execute function public.proteger_baixa_mensalidade();

create function public.registrar_baixa_mensalidade(
  p_cobranca_id uuid, p_operacao_id uuid, p_acao text, p_versao timestamptz,
  p_data_pagamento date default null, p_forma_pagamento text default null,
  p_observacao text default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  alvo public.cobrancas;
  anterior public.mensalidade_baixas;
  nota text := nullif(btrim(p_observacao), '');
  status_reaberto text;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Sem permissão.' using errcode = '42501';
  end if;
  if p_operacao_id is null or p_acao is null or p_acao not in ('confirmar', 'corrigir')
    or length(nota) > 2000 then
    raise exception 'Revise os dados do recebimento.';
  end if;

  select * into alvo from public.cobrancas where id = p_cobranca_id for update;
  select * into anterior from public.mensalidade_baixas where id = p_operacao_id;
  if found then
    if anterior.cobranca_id = p_cobranca_id and anterior.acao = p_acao
      and anterior.registrado_por = auth.uid() and anterior.observacao is not distinct from nota
      and (p_acao = 'corrigir' or (anterior.data_pagamento = p_data_pagamento
        and anterior.forma_pagamento = p_forma_pagamento)) then
      return;
    end if;
    raise exception 'Esta operação já foi registrada. Consulte o histórico antes de tentar novamente.';
  end if;
  if alvo.id is null or alvo.tipo <> 'mensalidade' or alvo.updated_at is distinct from p_versao then
    raise exception 'A mensalidade foi alterada. Feche o formulário e confira os dados atualizados.';
  end if;

  if p_acao = 'confirmar' then
    if alvo.status not in ('pendente', 'link_enviado', 'atrasado') then
      raise exception 'A mensalidade não está em aberto.';
    end if;
    if p_data_pagamento is null or p_data_pagamento > (now() at time zone 'America/Sao_Paulo')::date
      or p_forma_pagamento is null or p_forma_pagamento not in ('pix', 'pix_automatico', 'cartao', 'boleto') then
      raise exception 'Informe a data efetiva até hoje e a forma de pagamento.';
    end if;
    update public.cobrancas set status = 'pago', data_pagamento = p_data_pagamento,
      forma_pagamento_baixa = p_forma_pagamento where id = alvo.id;
  else
    if alvo.status <> 'pago' or nota is null then
      raise exception 'Selecione uma mensalidade paga e informe o motivo da correção.';
    end if;
    select status_anterior into status_reaberto from public.mensalidade_baixas
      where cobranca_id = alvo.id and acao = 'confirmar' order by registrado_em desc, id desc limit 1;
    status_reaberto := coalesce(status_reaberto,
      case when alvo.data_envio_link is null then 'pendente' else 'link_enviado' end);
    if status_reaberto = 'link_enviado' and alvo.data_envio_link is null then
      status_reaberto := 'pendente';
    end if;
    update public.cobrancas set status = status_reaberto, data_pagamento = null,
      forma_pagamento_baixa = null where id = alvo.id;
  end if;

  insert into public.mensalidade_baixas
    (id, cobranca_id, acao, registrado_por, valor, vencimento, data_pagamento,
     forma_pagamento, observacao, status_anterior)
  values (p_operacao_id, alvo.id, p_acao, auth.uid(), alvo.valor, alvo.vencimento,
    case when p_acao = 'confirmar' then p_data_pagamento else alvo.data_pagamento end,
    case when p_acao = 'confirmar' then p_forma_pagamento else alvo.forma_pagamento_baixa end,
    nota, alvo.status);
end;
$$;
revoke all on function public.registrar_baixa_mensalidade(uuid, uuid, text, timestamptz, date, text, text)
  from public, anon;
grant execute on function public.registrar_baixa_mensalidade(uuid, uuid, text, timestamptz, date, text, text)
  to authenticated;

commit;
