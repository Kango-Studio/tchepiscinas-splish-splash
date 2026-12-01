import { useRef, useState, type ReactNode } from "react";
import { Button, Card, Modal } from "@heroui/react";
import { getDaysInMonth } from "date-fns";
import { PAYMENT_METHODS, formatMoney } from "@/lib/visits/schema";
import { PAYMENT_METHOD_LABELS, isOpenCharge, type Charge } from "@/lib/finance/schema";
import {
  financeDate,
  paymentMethod,
  summarizeMonthlyClient,
  type SendRecord,
} from "@/lib/finance/monthly-payments";
import { whatsappChatLink } from "@/lib/leads/phone";
import { ClientDetailModal } from "./ClientDetailModal";
import { FinanceDialogs, PayForm } from "./ClientFinanceTab";
import {
  describeFinanceError,
  useMonthlyPayments,
  useReceiptHistory,
  useRegisterMonthlySend,
} from "./finance-api";
import { formatDate } from "./ui";
import { useClientRows } from "./visits-ui";

const STATUS = {
  open: ["A cobrar", "bg-amber-100 text-amber-900"],
  charged: ["Cobrado", "bg-yellow-100 text-yellow-900"],
  paid: ["Pago", "bg-emerald-100 text-emerald-800"],
  overdue: ["Vencido", "bg-red-100 text-red-800"],
  missing: ["Sem mensalidade lançada", "bg-orange-100 text-orange-900"],
  na: ["Não se aplica", "bg-slate-100 text-slate-700"],
} as const;

const HEADINGS = [
  "Cliente",
  "Piscineiro",
  "Forma de pagamento",
  "Recorrência automática",
  "Mensalidade",
  "Vencimento",
  "Situação",
  "Última cobrança",
  "Envios",
  "Ações",
];
const FIELD = "min-w-0 w-full rounded-lg border border-separator bg-surface px-3 py-2 text-sm";
const LINK = "cursor-pointer text-left font-medium text-accent underline";
const amount = (cents: number) => formatMoney(cents / 100);
const stamp = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});
const months = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, i, 1)),
  ),
);
const searchKey = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR");
const rowMethods = (row: DetailRow) => {
  const configured = paymentMethod(row.client.forma_pagamento);
  return [
    ...new Set(
      row.fees
        .flatMap((fee) =>
          fee.forma_pagamento_baixa ? [paymentMethod(fee.forma_pagamento_baixa)] : [configured],
        )
        .concat(row.fees.length === 0 ? [configured] : []),
    ),
  ];
};

export function MonthlyPayments() {
  const today = financeDate(new Date());
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [search, setSearch] = useState("");
  const [tech, setTech] = useState("");
  const [status, setStatus] = useState("");
  const [method, setMethod] = useState("");
  const [sort, setSort] = useState("name");
  const [profile, setProfile] = useState<{ id: string; tab: "geral" | "financeiro" }>();
  const [detail, setDetail] = useState<string>();
  const [regularize, setRegularize] = useState<string>();
  const [receipt, setReceipt] = useState<{
    charges: [Charge, ...Charge[]];
    name: string;
    method: DetailRow["client"]["forma_pagamento"];
    correction: boolean;
  }>();
  const data = useClientRows();
  const query = useMonthlyPayments(month);
  const error = data.error ?? query.error;
  const loading = data.isPending || query.isPending;
  const chargesByClient = new Map<string, Charge[]>();
  const sendsByCharge = new Map<string, SendRecord[]>();
  for (const charge of query.data?.charges ?? []) {
    const charges = chargesByClient.get(charge.cliente_id) ?? [];
    charges.push(charge);
    chargesByClient.set(charge.cliente_id, charges);
  }
  for (const send of query.data?.sends ?? []) {
    const sends = sendsByCharge.get(send.cobranca_id) ?? [];
    sends.push(send);
    sendsByCharge.set(send.cobranca_id, sends);
  }
  const rows = data.rows.map((client) => ({
    client,
    charges: chargesByClient.get(client.id) ?? [],
    ...summarizeMonthlyClient(
      client,
      chargesByClient.get(client.id) ?? [],
      month,
      today,
      sendsByCharge,
    ),
  }));
  const visible = rows
    .filter(
      (row) =>
        row.client.active &&
        searchKey(row.client.name).includes(searchKey(search.trim())) &&
        (!tech || (row.client.pool_tech_id ?? "none") === tech) &&
        (!status || row.status === status) &&
        (!method || rowMethods(row).some((value) => (value ?? "none") === method)),
    )
    .sort(
      (a, b) =>
        (sort === "due"
          ? (a.due ?? "9999").localeCompare(b.due ?? "9999")
          : sort === "balance"
            ? b.balance - a.balance
            : 0) || a.client.name.localeCompare(b.client.name, "pt-BR"),
    );
  const totals = visible.reduce(
    (result, row) => ({
      total: result.total + row.total,
      received: result.received + row.received,
      balance: result.balance + row.balance,
      late: result.late + row.late,
      paid: result.paid + Number(row.status === "paid"),
      pending: result.pending + Number(row.balance > 0),
    }),
    { total: 0, received: 0, balance: 0, late: 0, paid: 0, pending: 0 },
  );
  const selected = rows.find((row) => row.client.id === detail);
  const toRegularize = rows.find((row) => row.client.id === regularize);
  const dueDay = Math.min(
    toRegularize?.client.dia_vencimento ?? 1,
    getDaysInMonth(new Date(`${month}-01T12:00:00`)),
  );
  const openClient = (id: string, tab: "geral" | "financeiro") => setProfile({ id, tab });
  const openReceipt = (row: DetailRow, correction: boolean, chargeId?: string) => {
    const [first, ...rest] = row.fees.filter(
      (charge) =>
        (!chargeId || charge.id === chargeId) &&
        (correction ? charge.status === "pago" : isOpenCharge(charge)),
    );
    if (first)
      setReceipt({
        charges: [first, ...rest],
        name: row.client.name,
        method: row.client.forma_pagamento,
        correction,
      });
  };
  const [year, monthNumber] = month.split("-");
  const selectOptions = (options: { value: string; label: string }[]) =>
    options.map(({ value, label }) => (
      <option key={value} value={value}>
        {label}
      </option>
    ));
  const receiptDialog = receipt && (
    <PayForm
      charges={receipt.charges}
      clientName={receipt.name}
      method={receipt.method}
      correction={receipt.correction}
      onClose={() => setReceipt(undefined)}
    />
  );

  return (
    <section className="flex min-w-0 flex-col gap-4 pt-3" aria-label="Controle de pagamentos">
      <Card className="grid grid-cols-2 gap-3 border border-separator p-4 md:grid-cols-4 xl:grid-cols-7">
        <label className="grid gap-1 text-sm">
          Mês
          <select
            className={FIELD}
            value={monthNumber}
            onChange={(event) => setMonth(`${year}-${event.target.value}`)}
          >
            {selectOptions(
              months.map((label, i) => ({ label, value: String(i + 1).padStart(2, "0") })),
            )}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Ano
          <select
            className={FIELD}
            value={year}
            onChange={(event) => setMonth(`${event.target.value}-${monthNumber}`)}
          >
            {selectOptions(
              Array.from({ length: Number(today.slice(0, 4)) - 1899 }, (_, i) => {
                const value = String(Number(today.slice(0, 4)) - i);
                return { value, label: value };
              }),
            )}
          </select>
        </label>
        <label className="col-span-2 grid gap-1 text-sm xl:col-span-1">
          Cliente
          <input
            className={FIELD}
            type="search"
            placeholder="Buscar por nome"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Piscineiro
          <select className={FIELD} value={tech} onChange={(event) => setTech(event.target.value)}>
            <option value="">Todos</option>
            <option value="none">Sem piscineiro</option>
            {selectOptions(data.techs.map((item) => ({ value: item.id, label: item.name })))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Situação
          <select
            className={FIELD}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">Todas</option>
            {selectOptions(Object.entries(STATUS).map(([value, [label]]) => ({ value, label })))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Forma de pagamento
          <select
            className={FIELD}
            value={method}
            onChange={(event) => setMethod(event.target.value)}
          >
            <option value="">Todas</option>
            <option value="none">Sem forma definida</option>
            {selectOptions(
              PAYMENT_METHODS.filter((value) => value !== "pix_automatico").map((value) => ({
                value,
                label: PAYMENT_METHOD_LABELS[value],
              })),
            )}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Ordenar por
          <select className={FIELD} value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="name">Nome</option>
            <option value="due">Vencimento</option>
            <option value="balance">Maior saldo em aberto</option>
          </select>
        </label>
      </Card>

      {error ? (
        <Card className="flex flex-wrap items-start gap-2 border border-danger/30 p-4">
          <p role="alert">Não foi possível carregar os pagamentos. {describeFinanceError(error)}</p>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              data.refetch();
              void query.refetch();
            }}
          >
            Tentar novamente
          </Button>
        </Card>
      ) : loading ? (
        <p role="status" className="p-4 text-sm text-muted">
          Carregando pagamentos…
        </p>
      ) : (
        <>
          <div>
            <p className="mb-2 text-sm text-muted">
              Totais dos {visible.length} clientes exibidos, conforme os filtros.
            </p>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-6">
              {[
                ["Total das mensalidades", amount(totals.total)],
                ["Recebido", amount(totals.received)],
                ["Saldo em aberto", amount(totals.balance)],
                ["Valor vencido", amount(totals.late)],
                ["Clientes quitados", totals.paid],
                ["Clientes com saldo pendente", totals.pending],
              ].map(([label, value]) => (
                <Card key={label} className="border border-separator p-3">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className="font-semibold tabular-nums text-pool-deep">{value}</dd>
                </Card>
              ))}
            </dl>
          </div>

          {visible.length === 0 ? (
            <p className="p-4 text-sm text-muted">Nenhum cliente para os filtros selecionados.</p>
          ) : (
            <div
              className="min-w-0 overflow-x-auto rounded-xl border border-separator bg-surface"
              tabIndex={0}
              role="region"
              aria-label="Tabela de pagamentos por cliente"
            >
              <table className="w-full min-w-[70rem] text-left text-sm">
                <thead className="bg-surface-secondary">
                  <tr>
                    {HEADINGS.map((label) => (
                      <th key={label} scope="col" className="px-3 py-2 font-semibold">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-separator">
                  {visible.map((row) => {
                    const { client } = row;
                    const forms = rowMethods(row);
                    const recurring =
                      client.active &&
                      client.billing_type === "pago" &&
                      client.gerar_mensalidades_auto &&
                      client.dia_vencimento &&
                      client.mensalidade_desde &&
                      client.mensalidade_desde.slice(0, 7) <= month;
                    const lastSend = row.history[0];
                    const lastPayment = row.fees
                      .map((fee) => fee.data_pagamento ?? "")
                      .sort()
                      .at(-1);
                    return (
                      <tr
                        key={client.id}
                        className="bg-white align-top transition-colors even:bg-pool-mist/30 hover:bg-pool-mist/55 [&>td]:px-3 [&>td]:py-3"
                      >
                        <td>
                          <button
                            type="button"
                            className={LINK}
                            onClick={() => openClient(client.id, "geral")}
                          >
                            {client.name}
                          </button>
                        </td>
                        <td>{client.tech?.name ?? "—"}</td>
                        <td>
                          {forms
                            .map((form) => (form ? PAYMENT_METHOD_LABELS[form] : "—"))
                            .join(" / ")}
                        </td>
                        <td>
                          {recurring ? "Lançamento mensal" : "—"}
                          {client.forma_pagamento === "pix_automatico" && (
                            <span className="block text-xs text-muted">
                              Pix automático configurado
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap tabular-nums">
                          {row.fees.length ? amount(row.total) : "—"}
                          {row.balance > 0 && (
                            <span className="block text-xs text-muted">
                              Saldo {amount(row.balance)}
                            </span>
                          )}
                          {row.fees.length > 1 && (
                            <span className="block text-xs text-muted">
                              {row.fees.length} lançamentos
                            </span>
                          )}
                        </td>
                        <td>{formatDate(row.due)}</td>
                        <td>
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[row.status][1]}`}
                          >
                            {STATUS[row.status][0]}
                          </span>
                          {lastPayment && (
                            <span className="block whitespace-nowrap text-xs text-muted">
                              {row.balance > 0 ? "Última baixa em" : "Pago em"}{" "}
                              {formatDate(lastPayment)}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap">
                          {lastSend
                            ? lastSend.legacy
                              ? formatDate(lastSend.day)
                              : stamp.format(new Date(lastSend.registrado_em))
                            : "—"}
                        </td>
                        <td className="tabular-nums">{row.history.length}</td>
                        <td>
                          <div className="flex min-w-32 flex-col items-start gap-2">
                            {row.balance > 0 && (
                              <Button size="sm" onPress={() => openReceipt(row, false)}>
                                Confirmar recebimento
                              </Button>
                            )}
                            {row.received > 0 && (
                              <button
                                type="button"
                                className={LINK}
                                onClick={() => openReceipt(row, true)}
                              >
                                Corrigir baixa
                              </button>
                            )}
                            <button
                              type="button"
                              className={LINK}
                              onClick={() => openClient(client.id, "financeiro")}
                            >
                              Abrir Financeiro
                            </button>
                            {row.charges.length > 0 && (
                              <button
                                type="button"
                                className={LINK}
                                onClick={() => setDetail(client.id)}
                              >
                                Lançamentos e cobranças
                              </button>
                            )}
                            {row.status === "missing" && (
                              <button
                                type="button"
                                className={LINK}
                                onClick={() => setRegularize(client.id)}
                              >
                                Lançar mensalidade
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {profile && (
        <ClientDetailModal
          key={profile.id}
          clientId={profile.id}
          initialTab={profile.tab}
          onClose={() => setProfile(undefined)}
        />
      )}
      {selected && (
        <MonthlyDetails
          key={selected.client.id}
          row={selected}
          onClose={() => setDetail(undefined)}
          onReceipt={(chargeId, correction) => openReceipt(selected, correction, chargeId)}
          receiptDialog={receiptDialog}
        />
      )}
      {!selected && receiptDialog}
      {toRegularize && (
        <FinanceDialogs
          client={toRegularize.client}
          dialog={{
            kind: "charge",
            initialType: "mensalidade",
            periodDue: `${month}-${String(dueDay).padStart(2, "0")}`,
          }}
          onClose={() => setRegularize(undefined)}
        />
      )}
    </section>
  );
}

type DetailRow = ReturnType<typeof summarizeMonthlyClient> & {
  client: ReturnType<typeof useClientRows>["rows"][number];
  charges: Charge[];
};

function MonthlyDetails({
  row,
  onClose,
  onReceipt,
  receiptDialog,
}: {
  row: DetailRow;
  onClose: () => void;
  onReceipt: (chargeId: string, correction: boolean) => void;
  receiptDialog: ReactNode;
}) {
  const [confirmation, setConfirmation] = useState<{
    chargeId: string;
    operationId: string;
    whatsapp: boolean;
  }>();
  const [error, setError] = useState<string>();
  const saving = useRef(false);
  const register = useRegisterMonthlySend();
  const confirm = async () => {
    if (!confirmation || saving.current) return;
    saving.current = true;
    setError(undefined);
    try {
      await register.mutateAsync(confirmation);
      setConfirmation(undefined);
    } catch (failure) {
      setError(describeFinanceError(failure));
    } finally {
      saving.current = false;
    }
  };
  const prepare = (charge: Charge, whatsapp: boolean) => {
    setError(undefined);
    setConfirmation({ chargeId: charge.id, operationId: crypto.randomUUID(), whatsapp });
  };
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open && !saving.current) onClose();
      }}
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="sm:max-w-3xl">
          <Modal.CloseTrigger aria-label="Fechar detalhamento" />
          <Modal.Header>
            <Modal.Heading>{row.client.name} · lançamentos e cobranças</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="space-y-4 pb-5">
            <p className="text-sm">
              Mensalidades {amount(row.total)} · Recebido {amount(row.received)} · Saldo{" "}
              {amount(row.balance)}
            </p>
            <ul className="space-y-3">
              {row.charges.map((charge) => {
                const history = row.allHistory.filter((send) => send.cobranca_id === charge.id);
                const message = [
                  `Oi, ${row.client.name.split(" ")[0]}! Aqui é da Tchê Piscinas.`,
                  `A mensalidade de ${formatMoney(charge.valor)}, com vencimento em ${formatDate(charge.vencimento)}, está em aberto.`,
                  charge.link_pagamento ??
                    "Se tu já pagou, me manda o comprovante para eu dar baixa. Valeu!",
                ].join("\n\n");
                return (
                  <li
                    key={charge.id}
                    className="flex flex-col gap-2 rounded-xl border border-separator p-3"
                  >
                    <h3 className="font-semibold">
                      {formatMoney(charge.valor)} · Vencimento {formatDate(charge.vencimento)}
                    </h3>
                    {charge.status === "cancelado" && (
                      <p className="text-sm text-muted">Cancelada</p>
                    )}
                    {charge.data_pagamento && (
                      <p className="text-sm text-emerald-800">
                        Pago em {formatDate(charge.data_pagamento)}
                        {charge.forma_pagamento_baixa &&
                          ` · ${PAYMENT_METHOD_LABELS[charge.forma_pagamento_baixa]}`}
                      </p>
                    )}
                    {isOpenCharge(charge) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {row.client.whatsapp && (
                          <a
                            className={LINK}
                            href={whatsappChatLink(row.client.whatsapp, message)}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => prepare(charge, true)}
                          >
                            Cobrar pelo WhatsApp
                          </a>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          onPress={() => prepare(charge, false)}
                        >
                          Registrar cobrança enviada
                        </Button>
                        <Button size="sm" onPress={() => onReceipt(charge.id, false)}>
                          Confirmar recebimento
                        </Button>
                      </div>
                    )}
                    {charge.status === "pago" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => onReceipt(charge.id, true)}
                      >
                        Corrigir baixa
                      </Button>
                    )}
                    <ReceiptHistory chargeId={charge.id} />
                    <details className="text-sm">
                      <summary className="cursor-pointer">
                        Histórico de cobranças ({history.length})
                      </summary>
                      {history.length ? (
                        <ul className="mt-2 space-y-2">
                          {history.map((send) => (
                            <li key={send.id} className="break-all">
                              {send.origem} ·{" "}
                              {send.legacy
                                ? formatDate(send.day)
                                : stamp.format(new Date(send.registrado_em))}
                              {send.corrigido_em &&
                                ` · Corrigido em ${stamp.format(new Date(send.corrigido_em))}`}
                              <span className="block text-xs text-muted">
                                {send.legacy
                                  ? "Horário e usuário indisponíveis no registro antigo"
                                  : `Usuário ${send.registrado_por}`}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-2 text-muted">Nenhum envio registrado.</p>
                      )}
                    </details>
                  </li>
                );
              })}
            </ul>
          </Modal.Body>
          {receiptDialog}
          {confirmation && (
            <Modal.Backdrop
              isOpen
              onOpenChange={(open) => {
                if (!open && !saving.current) setConfirmation(undefined);
              }}
            >
              <Modal.Container>
                <Modal.Dialog>
                  <Modal.Header>
                    <Modal.Heading>Confirmar envio da cobrança</Modal.Heading>
                  </Modal.Header>
                  <Modal.Body>
                    <p>
                      {confirmation.whatsapp
                        ? "Depois de enviar a mensagem pelo WhatsApp, confirme o envio aqui."
                        : "Confirme que a cobrança foi enviada ao cliente."}
                    </p>
                    {error && (
                      <p role="alert" className="mt-2 text-sm text-danger">
                        {error}
                      </p>
                    )}
                  </Modal.Body>
                  <Modal.Footer>
                    <Button
                      variant="secondary"
                      isDisabled={register.isPending}
                      onPress={() => setConfirmation(undefined)}
                    >
                      Voltar
                    </Button>
                    <Button isPending={register.isPending} onPress={() => void confirm()}>
                      Confirmar envio
                    </Button>
                  </Modal.Footer>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function ReceiptHistory({ chargeId }: { chargeId: string }) {
  const [opened, setOpened] = useState(false);
  const history = useReceiptHistory(chargeId, opened);
  return (
    <details className="text-sm" onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary className="cursor-pointer">Histórico de recebimentos</summary>
      {history.isError ? (
        <p className="mt-2 text-danger">
          {describeFinanceError(history.error)}{" "}
          <button type="button" className={LINK} onClick={() => void history.refetch()}>
            Tentar novamente
          </button>
        </p>
      ) : history.isPending ? (
        <p className="mt-2 text-muted">Carregando histórico…</p>
      ) : history.data.length === 0 ? (
        <p className="mt-2 text-muted">Nenhuma confirmação ou correção registrada no histórico.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {history.data.map((event) => (
            <li key={event.id} className="break-words">
              {event.acao === "confirmar" ? "Recebimento confirmado" : "Baixa corrigida"} ·{" "}
              {stamp.format(new Date(event.registrado_em))}
              <span className="block">
                Pagamento de {formatMoney(Number(event.valor))} em{" "}
                {formatDate(event.data_pagamento)}
                {event.forma_pagamento && ` · ${PAYMENT_METHOD_LABELS[event.forma_pagamento]}`}
              </span>
              <span className="block break-all text-xs text-muted">
                Usuário {event.registrado_por}
              </span>
              {event.observacao && <p className="whitespace-pre-wrap">{event.observacao}</p>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
