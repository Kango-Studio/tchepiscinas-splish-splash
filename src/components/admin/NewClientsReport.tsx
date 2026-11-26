import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button, buttonVariants } from "@heroui/react";
import { DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatBrazilPhone } from "@/lib/leads/phone";
import { clientPrice, formatMoney, type Plan } from "@/lib/visits/schema";
import { formatMonth } from "@/lib/finance/schema";
import { contractPurchases } from "@/lib/finance/new-clients";
import type { useSales } from "./first-visit-api";
import { describeFinanceError, useNewClientCharges, type NewClientCharge } from "./finance-api";
import { formatDate } from "./ui";
import type { ClientRow } from "./visits-ui";

const normalizeName = (value: string) =>
  value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");

type Sort = "name-asc" | "name-desc" | "date-asc" | "date-desc";

export function NewClientsReport({
  month,
  monthLabel,
  clients,
  plans,
  sales,
}: {
  month: string;
  monthLabel: string;
  clients: ClientRow[];
  plans: Plan[];
  sales: ReturnType<typeof useSales>;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("name-asc");
  const charges = useNewClientCharges(month, clients.map(({ id }) => id).sort());
  const error = clients.length ? (charges.error ?? sales.error) : null;
  const loading = clients.length > 0 && (charges.isPending || sales.isPending);
  const chargesByClient = new Map<string, NewClientCharge[]>();
  for (const charge of charges.data ?? []) {
    const clientCharges = chargesByClient.get(charge.cliente_id) ?? [];
    clientCharges.push(charge);
    chargesByClient.set(charge.cliente_id, clientCharges);
  }

  const rows = clients.map((client) => {
    const clientCharges = chargesByClient.get(client.id) ?? [];
    const sale = sales.data?.sales
      .filter(
        (sale) => sale.client_id === client.id && sale.confirmed_at && sale.items.includes("plano"),
      )
      .sort((a, b) => a.confirmed_at!.localeCompare(b.confirmed_at!))[0];
    const firstCharge = clientCharges
      .filter(
        (charge) =>
          charge.tipo === "mensalidade" &&
          (!client.primeira_mensalidade_em || charge.vencimento === client.primeira_mensalidade_em),
      )
      .sort((a, b) => a.vencimento.localeCompare(b.vencimento))[0];
    const plan = plans.find(({ id }) => id === sale?.plan_id) ?? client.plan;
    const price = firstCharge
      ? Number(firstCharge.valor)
      : sale?.items.length === 1
        ? Number(sale.agreed_value)
        : clientPrice(client, plan);
    return {
      client,
      plan,
      price,
      date: client.primeira_mensalidade_em ?? firstCharge?.vencimento,
      purchases: contractPurchases(clientCharges, sale),
    };
  });
  const totalFees = rows.reduce((sum, { price }) => sum + (price ?? 0), 0);
  const totalPurchases = rows
    .flatMap(({ purchases }) => purchases)
    .reduce((sum, { value }) => sum + value, 0);
  const nameSearch = normalizeName(search.trim());
  const phoneSearch = /^[\d\s()+.-]+$/.test(search) ? search.replace(/\D/g, "") : "";
  const shown = rows
    .filter(
      ({ client }) =>
        normalizeName(client.name).includes(nameSearch) ||
        (!!phoneSearch && !!client.whatsapp?.replace(/\D/g, "").includes(phoneSearch)),
    )
    .sort((a, b) => {
      const nameOrder = a.client.name.localeCompare(b.client.name, "pt-BR");
      if (sort === "name-asc") return nameOrder;
      if (sort === "name-desc") return -nameOrder;
      if (!a.date || !b.date) return Number(!a.date) - Number(!b.date) || nameOrder;
      const dateOrder = a.date.localeCompare(b.date);
      return (sort === "date-asc" ? dateOrder : -dateOrder) || nameOrder;
    });

  return (
    <DialogContent className="max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-[90rem] min-w-0 gap-3 overflow-y-auto rounded-xl p-4 sm:p-6">
      <div className="pr-8">
        <DialogTitle>Novos clientes do mês</DialogTitle>
        <DialogDescription className="mt-1 capitalize">{monthLabel}</DialogDescription>
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {[
          ["Total de novos clientes", clients.length.toLocaleString("pt-BR")],
          ["Mensalidades contratadas", formatMoney(totalFees)],
          ["Total de kits e produtos", formatMoney(totalPurchases)],
        ].map(([label, value], index) => (
          <div key={label} className="rounded-xl border border-separator p-3">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="font-semibold text-pool-deep tabular-nums">
              {index > 0 && (error || loading) ? "—" : value}
            </dd>
          </div>
        ))}
      </dl>
      {clients.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">Nenhum novo cliente neste mês.</p>
      ) : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <p>Não foi possível carregar o relatório. {describeFinanceError(error)}</p>
          <Button
            variant="tertiary"
            onPress={() => {
              if (charges.isError) void charges.refetch();
              if (sales.isError) void sales.refetch();
            }}
          >
            Tentar novamente
          </Button>
        </div>
      ) : loading ? (
        <p role="status" className="py-4 text-sm text-muted">
          Carregando relatório…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
              Buscar por nome ou WhatsApp
              <input
                type="search"
                className="min-h-10 rounded-lg border border-separator px-3"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              Ordenar por
              <select
                className="min-h-10 rounded-lg border border-separator bg-background px-2"
                value={sort}
                onChange={(event) => setSort(event.target.value as Sort)}
              >
                <option value="name-asc">Nome (A–Z)</option>
                <option value="name-desc">Nome (Z–A)</option>
                <option value="date-asc">Primeira mensalidade (mais antiga)</option>
                <option value="date-desc">Primeira mensalidade (mais recente)</option>
              </select>
            </label>
          </div>
          <p role="status" className="text-sm text-muted">
            {shown.length.toLocaleString("pt-BR")} de {clients.length.toLocaleString("pt-BR")}{" "}
            {clients.length === 1 ? "resultado" : "resultados"}
          </p>
          {shown.length === 0 ? (
            <p className="py-4 text-sm text-muted">Nenhum cliente corresponde à busca.</p>
          ) : (
            <div
              className="max-h-[50dvh] overflow-auto rounded-lg border border-separator [&>div]:overflow-visible"
              role="region"
              aria-label="Resultados do relatório"
              tabIndex={0}
            >
              <Table className="min-w-[64rem]">
                <TableHeader className="sticky top-0 bg-background">
                  <TableRow>
                    <TableHead scope="col">Nome completo do cliente</TableHead>
                    <TableHead scope="col">WhatsApp</TableHead>
                    <TableHead scope="col">Data da primeira mensalidade</TableHead>
                    <TableHead scope="col">Plano contratado</TableHead>
                    <TableHead scope="col">Valor da mensalidade</TableHead>
                    <TableHead scope="col">Piscineiro responsável</TableHead>
                    <TableHead scope="col">Kit ou produtos adquiridos</TableHead>
                    <TableHead scope="col">Ação</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map(({ client, date, plan, price, purchases }) => (
                    <TableRow key={client.id}>
                      <TableCell className="font-medium">{client.name}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {client.whatsapp ? formatBrazilPhone(client.whatsapp) : "—"}
                      </TableCell>
                      <TableCell>{date ? formatDate(date) : formatMonth(`${month}-01`)}</TableCell>
                      <TableCell>{plan?.name ?? "—"}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {price === null ? "—" : formatMoney(price)}
                      </TableCell>
                      <TableCell>{client.tech?.name ?? "—"}</TableCell>
                      <TableCell>
                        {purchases.length ? (
                          <ul className="space-y-1">
                            {purchases.map(({ id, name, value }) => (
                              <li key={id}>
                                {name} · {formatMoney(value)}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell>
                        <Link
                          to="/admin/clientes/$clientId"
                          params={{ clientId: client.id }}
                          search={{ mesRelatorio: month }}
                          className={buttonVariants({
                            variant: "ghost",
                            size: "sm",
                            className: "whitespace-nowrap",
                          })}
                        >
                          Ver cliente
                        </Link>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}
    </DialogContent>
  );
}
