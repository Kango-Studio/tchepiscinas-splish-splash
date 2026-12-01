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
  linhas integer;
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

  update public.clients set custom_price = 180 where id = cliente;
  assert public.gerar_mensalidades(cliente) = 2;
  assert public.gerar_mensalidades(cliente) = 0;
  assert not exists (select 1 from public.cobrancas where cliente_id = cliente
    and vencimento >= inicio and vencimento < mes_anterior);
  assert (select valor = 180 from public.cobrancas where cliente_id = cliente and vencimento = mes_atual + 9);

  update public.cobrancas set status = 'pago', data_pagamento = hoje, forma_pagamento_baixa = 'pix'
    where id = mensalidade and status in ('pendente', 'link_enviado', 'atrasado') and valor = 110;
  get diagnostics linhas = row_count;
  assert linhas = 1;
  update public.cobrancas set status = 'pago', data_pagamento = hoje, forma_pagamento_baixa = 'boleto'
    where id = mensalidade and status in ('pendente', 'link_enviado', 'atrasado') and valor = 110;
  get diagnostics linhas = row_count;
  assert linhas = 0;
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
end;
$$;
rollback;
