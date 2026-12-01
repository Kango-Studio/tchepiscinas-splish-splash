import type { Charge } from "./schema";
import type { PaymentMethod } from "@/lib/visits/schema";

export type MonthlyClient = {
  active: boolean;
  billing_type: string;
  mensalidade_desde: string | null;
  primeira_mensalidade_em: string | null;
  dia_vencimento: number | null;
};

export type SendRecord = {
  id: string;
  cobranca_id: string;
  registrado_em: string;
  registrado_por: string;
  origem: string;
  corrigido_em?: string | null;
  corrigido_por?: string | null;
};

const saoPauloDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" });
export const financeDate = (date: Date) => saoPauloDate.format(date);
export const paymentMethod = (method: PaymentMethod | null) =>
  method === "pix_automatico" ? "pix" : method;

export function getChargeHistory(charge: Charge, sends: SendRecord[]) {
  const history = sends.map((send) => ({
    ...send,
    day: financeDate(new Date(send.registrado_em)),
    legacy: false,
  }));
  // O registro antigo guarda somente a última data de envio de link.
  if (
    charge.data_envio_link &&
    !history.some((event) => event.id.startsWith("link:") && event.day === charge.data_envio_link)
  ) {
    history.push({
      id: `legacy:${charge.id}`,
      cobranca_id: charge.id,
      day: charge.data_envio_link,
      registrado_em: charge.data_envio_link,
      registrado_por: "",
      origem: "Link de pagamento enviado",
      legacy: true,
    });
  }
  return history.sort((a, b) => b.registrado_em.localeCompare(a.registrado_em));
}

export function summarizeMonthlyClient(
  client: MonthlyClient,
  charges: Charge[],
  month: string,
  today: string,
  sendsByCharge: ReadonlyMap<string, SendRecord[]>,
) {
  const fees = charges
    .filter((charge) => charge.status !== "cancelado")
    .sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  const allHistory = charges
    .flatMap((charge) => getChargeHistory(charge, sendsByCharge.get(charge.id) ?? []))
    .sort((a, b) => b.registrado_em.localeCompare(a.registrado_em));
  const history = allHistory.filter((event) => !event.corrigido_em);
  let total = 0;
  let received = 0;
  let late = 0;
  for (const fee of fees) {
    const cents = Math.round(fee.valor * 100);
    total += cents;
    if (fee.status === "pago") received += cents;
    else if (fee.vencimento < today) late += cents;
  }
  const balance = total - received;
  const start = client.mensalidade_desde ?? client.primeira_mensalidade_em;
  const eligible =
    client.active &&
    client.billing_type === "pago" &&
    !!start &&
    start.slice(0, 7) <= month &&
    charges.length === 0;
  const wasCharged = fees.some(
    (fee) =>
      fee.status !== "pago" &&
      (fee.status === "link_enviado" || history.some((event) => event.cobranca_id === fee.id)),
  );
  const status =
    fees.length === 0
      ? eligible
        ? "missing"
        : "na"
      : balance === 0
        ? "paid"
        : late > 0
          ? "overdue"
          : wasCharged
            ? "charged"
            : "open";
  // Com várias mensalidades, o vencimento exibido é o primeiro ainda em aberto.
  const due = (fees.find((fee) => fee.status !== "pago") ?? fees[0])?.vencimento ?? null;
  return { status, fees, history, allHistory, total, received, balance, late, due } as const;
}
