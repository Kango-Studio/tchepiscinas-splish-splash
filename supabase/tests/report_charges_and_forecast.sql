begin;
insert into auth.users(id) values ('11111111-1111-4111-8111-111111111114');
insert into public.admin_users(user_id) values ('11111111-1111-4111-8111-111111111114');
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111114', true);

do $$
declare
  plano uuid;
  cliente uuid;
  outro uuid;
  manual uuid;
  janeiro uuid;
  fevereiro uuid;
  relatorio uuid;
  antigo uuid;
  teste_incompleto uuid;
  envio uuid := gen_random_uuid();
  dezembro date := date '2098-12-01';
  hoje_mes date := date_trunc('month', now() at time zone 'America/Sao_Paulo')::date;
  dia integer;
  forma text;
  bloqueou boolean := false;
begin
  select id into strict plano from public.plans where name = 'Recorrente';

  -- Salvar o pagamento completo gera a janela mesmo sem abrir o Financeiro.
  insert into public.clients(name, plan_id) values ('Pix', plano) returning id into cliente;
  insert into public.cobrancas(cliente_id, tipo, valor, vencimento)
    values (cliente, 'mensalidade', 300, hoje_mes + 14) returning id into manual;
  update public.clients set forma_pagamento = 'pix', custom_price = 300,
    dia_vencimento = 10, mensalidade_desde = hoje_mes, gerar_mensalidades_auto = true
    where id = cliente;
  assert (select count(*) = 3 from public.cobrancas where cliente_id = cliente);
  assert (select valor = 300 and vencimento = hoje_mes + 14 and not gerada_automaticamente
    from public.cobrancas where id = manual);

  insert into public.clients(name, plan_id, custom_price)
    values ('Incompleto', plano, 0) returning id into teste_incompleto;
  begin
    update public.clients set gerar_mensalidades_auto = true where id = teste_incompleto;
  exception when raise_exception then
    bloqueou := sqlerrm like '%forma de pagamento%valor da mensalidade%dia do vencimento%mês e ano de início%';
  end;
  assert bloqueou;
  assert not (select gerar_mensalidades_auto from public.clients where id = teste_incompleto);
  bloqueou := false;

  foreach dia in array array[29, 30, 31] loop
    forma := (array['pix', 'boleto', 'cartao'])[dia - 28];
    insert into public.clients(name, plan_id, forma_pagamento, custom_price,
        dia_vencimento, mensalidade_desde, gerar_mensalidades_auto)
      values ('Previsão', plano, forma, 300, dia, dezembro, true) returning id into outro;
    assert public.completar_previsao_mensalidades(dezembro, outro) = 3;
    assert public.completar_previsao_mensalidades(dezembro, outro) = 0;
    assert exists (select 1 from public.cobrancas where cliente_id = outro
      and vencimento = date '2098-12-01' + (dia - 1));
    assert exists (select 1 from public.cobrancas where cliente_id = outro
      and vencimento = date '2099-01-01' + (dia - 1));
    assert exists (select 1 from public.cobrancas where cliente_id = outro
      and vencimento = date '2099-02-28');
  end loop;
  select id into janeiro from public.cobrancas where cliente_id = outro and vencimento = '2099-01-31';
  select id into fevereiro from public.cobrancas where cliente_id = outro and vencimento = '2099-02-28';
  perform public.registrar_envio_mensalidade(janeiro, gen_random_uuid());
  update public.clients set mensalidade_reajuste_valor = 350, mensalidade_reajuste_desde = '2099-01-01'
    where id = outro;
  assert (select valor = 350 from public.cobrancas where id = fevereiro);
  update public.cobrancas set status = 'cancelado' where id = fevereiro;
  assert public.completar_previsao_mensalidades('2099-01-01', outro) = 1;
  assert (select valor = 300 from public.cobrancas where id = janeiro);
  assert (select valor = 350 and status = 'cancelado' from public.cobrancas where id = fevereiro);
  assert exists (select 1 from public.cobrancas where cliente_id = outro
    and vencimento = '2099-03-31' and valor = 350);
  update public.clients set active = false where id = outro;
  assert public.completar_previsao_mensalidades('2099-02-01', outro) = 0;

  perform public.registrar_relatorio_e_cobranca(cliente, '2098-11-01', manual, envio);
  perform public.registrar_relatorio_e_cobranca(cliente, '2098-11-01', manual, envio);
  perform public.registrar_relatorio_e_cobranca(cliente, '2098-11-01', manual, gen_random_uuid());
  select id into strict relatorio from public.report_sends where client_id = cliente and period_start = '2098-11-01';
  assert (select sent_by = auth.uid() and sent_at is not null from public.report_sends where id = relatorio);
  assert (select count(*) = 1 from public.mensalidade_envios where report_send_id = relatorio);
  assert (select status = 'pendente' and data_pagamento is null from public.cobrancas where id = manual);
  assert (select registrado_por = auth.uid() and registrado_em is not null
    from public.mensalidade_historico_envios where cobranca_id = manual);

  -- Um relatório de novembro existente mantém seu registro quando recebe a cobrança de dezembro.
  insert into public.report_sends(kind, client_id, period_start, period_end, sent_at)
    values ('atendimentos', outro, '2098-11-01', '2098-11-30', '2098-12-01 12:00Z')
    returning id into antigo;
  select id into manual from public.cobrancas where cliente_id = outro and vencimento = '2098-12-31';
  perform public.registrar_relatorio_e_cobranca(outro, '2098-11-01', manual, gen_random_uuid());
  assert (select id = antigo and sent_at = '2098-12-01 12:00Z' from public.report_sends
    where client_id = outro and period_start = '2098-11-01');
  assert exists (select 1 from public.relatorio_cobrancas_enviadas
    where report_send_id = antigo and vencimento = '2098-12-31');

  perform public.corrigir_envio_relatorio(relatorio, envio);
  perform public.corrigir_envio_relatorio(relatorio, envio);
  assert (select corrected_at is not null and corrected_by = auth.uid() from public.report_sends where id = relatorio);
  assert (select corrigido_em is not null and corrigido_por = auth.uid()
    from public.mensalidade_historico_envios where id = 'mensalidade:' || envio);
  assert not exists (select 1 from public.report_sends
    where client_id = cliente and period_start = '2098-11-01' and corrected_at is null);

  -- Injeta uma falha na gravação da cobrança, depois do INSERT do relatório.
  execute 'alter table public.mensalidade_envios add constraint teste_falha check (false) not valid';
  begin
    perform public.registrar_relatorio_e_cobranca(outro, '2098-10-01', janeiro, gen_random_uuid());
  exception when check_violation then bloqueou := true;
  end;
  assert bloqueou;
  assert not exists (select 1 from public.report_sends where client_id = outro and period_start = '2098-10-01');
end;
$$;

select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
set local role authenticated;
do $$
begin
  assert not exists (select 1 from public.relatorio_cobrancas_enviadas);
  begin
    perform public.registrar_relatorio_e_cobranca(gen_random_uuid(), '2098-11-01', gen_random_uuid(), gen_random_uuid());
    assert false, 'Um usuário sem permissão não pode registrar envios';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;
rollback;
