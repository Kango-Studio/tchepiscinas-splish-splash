-- Execute após as migrações em um banco de teste.
begin;
insert into auth.users(id) values ('11111111-1111-4111-8111-111111111113');
insert into public.admin_users(user_id) values ('11111111-1111-4111-8111-111111111113');
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111113', true);
set local role authenticated;

do $$
declare
  cliente uuid;
  plano uuid;
  mensalidade uuid;
  outra uuid;
  cancelada uuid;
  operacao uuid := gen_random_uuid();
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  mes_atual date := date_trunc('month', hoje::timestamp)::date;
  mes_anterior date := (mes_atual - interval '1 month')::date;
  inicio date := (mes_atual - interval '2 months')::date;
  versao timestamptz;
  baixa uuid := gen_random_uuid();
  correcao uuid := gen_random_uuid();
  bloqueou boolean := false;
  rejeitou boolean := false;
begin
  select id into strict plano from public.plans where name = 'Recorrente';
  insert into public.clients(name, plan_id, custom_price, dia_vencimento, mensalidade_desde)
    values ('Teste controle de pagamentos', plano, 150, 10, inicio) returning id into cliente;

  insert into public.cobrancas(cliente_id, tipo, valor, vencimento)
    values (cliente, 'mensalidade', 110, mes_anterior + 9) returning id into mensalidade;
  insert into public.cobrancas(cliente_id, tipo, valor, vencimento)
    values (cliente, 'mensalidade', 50, mes_anterior + 14) returning id into outra;
  insert into public.cobrancas(cliente_id, tipo, valor, vencimento, status)
    values (cliente, 'mensalidade', 75, mes_anterior + 9, 'cancelado') returning id into cancelada;

  perform public.registrar_envio_mensalidade(mensalidade, operacao);
  perform public.registrar_envio_mensalidade(mensalidade, operacao);
  perform public.registrar_envio_mensalidade(mensalidade, gen_random_uuid());
  assert (select count(*) = 2 from public.mensalidade_historico_envios where cobranca_id = mensalidade
    and registrado_em is not null and registrado_por = auth.uid());
  assert (select situacao = 'atrasado' from public.cobrancas_situacao where id = mensalidade);

  update public.clients set custom_price = 180, forma_pagamento = 'pix',
    gerar_mensalidades_auto = true where id = cliente;
  assert (select count(*) = 3 from public.cobrancas where cliente_id = cliente
    and vencimento >= mes_atual and vencimento < mes_atual + interval '3 months');
  assert public.gerar_mensalidades(cliente) = 0;
  assert not exists (select 1 from public.cobrancas where cliente_id = cliente
    and vencimento >= inicio and vencimento < mes_anterior);
  assert (select valor = 180 from public.cobrancas where cliente_id = cliente and vencimento = mes_atual + 9);

  select updated_at into versao from public.cobrancas where id = mensalidade;
  begin
    update public.cobrancas set status = 'pago', data_pagamento = hoje where id = mensalidade;
  exception when raise_exception then bloqueou := true;
  end;
  assert bloqueou;
  bloqueou := false;
  begin
    perform public.registrar_baixa_mensalidade(mensalidade, baixa, 'confirmar', versao,
      hoje + 1, 'pix', 'Extrato conferido');
  exception when raise_exception then bloqueou := true;
  end;
  assert bloqueou;
  assert not exists (select 1 from public.mensalidade_baixas where cobranca_id = mensalidade);
  assert (select status = 'pendente' and data_pagamento is null from public.cobrancas where id = mensalidade);
  perform public.registrar_baixa_mensalidade(mensalidade, baixa, 'confirmar', versao,
    hoje, 'pix', 'Extrato conferido');
  perform public.registrar_baixa_mensalidade(mensalidade, baixa, 'confirmar', versao,
    hoje, 'pix', 'Extrato conferido');
  assert (select count(*) = 1 from public.mensalidade_baixas where cobranca_id = mensalidade
    and registrado_por = auth.uid() and registrado_em is not null and observacao = 'Extrato conferido');
  assert (select status = 'pago' and data_pagamento = hoje and forma_pagamento_baixa = 'pix'
    and vencimento = mes_anterior + 9 and valor = 110 from public.cobrancas_situacao
    where id = mensalidade);
  assert (select sum(valor) = 50 from public.cobrancas_situacao
    where cliente_id = cliente and vencimento >= mes_anterior and vencimento < mes_atual
    and status not in ('pago', 'cancelado'));
  assert (select status = 'cancelado' from public.cobrancas_situacao where id = cancelada);

  perform public.registrar_envio_mensalidade(mensalidade, operacao);
  begin
    perform public.registrar_envio_mensalidade(mensalidade, gen_random_uuid());
  exception when raise_exception then rejeitou := true;
  end;
  assert rejeitou;
  assert (select count(*) = 2 from public.mensalidade_historico_envios where cobranca_id = mensalidade);
  assert not exists (select 1 from public.mensalidade_historico_envios where cobranca_id = outra);

  select updated_at into versao from public.cobrancas where id = mensalidade;
  perform public.registrar_baixa_mensalidade(mensalidade, correcao, 'corrigir', versao,
    p_observacao => 'Transferência de outro cliente');
  perform public.registrar_baixa_mensalidade(mensalidade, correcao, 'corrigir', versao,
    p_observacao => 'Transferência de outro cliente');
  assert (select status = 'pendente' and situacao = 'atrasado' and data_pagamento is null
    and forma_pagamento_baixa is null from public.cobrancas_situacao where id = mensalidade);
  assert (select count(*) = 2 from public.mensalidade_baixas where cobranca_id = mensalidade);
  assert (select acao = 'corrigir' and data_pagamento = hoje and forma_pagamento = 'pix'
    and valor = 110 from public.mensalidade_baixas where id = correcao);
  assert (select count(*) = 2 from public.mensalidade_historico_envios where cobranca_id = mensalidade);
end;
$$;
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
do $$
declare
  bloqueou boolean := false;
begin
  assert not exists (select 1 from public.mensalidade_baixas);
  begin
    perform public.registrar_baixa_mensalidade(gen_random_uuid(), gen_random_uuid(),
      'corrigir', now(), p_observacao => 'Correção sem autorização');
  exception when insufficient_privilege then bloqueou := true;
  end;
  assert bloqueou;
end;
$$;
rollback;
