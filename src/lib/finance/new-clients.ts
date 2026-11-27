import type { Sale } from "@/components/admin/first-visit-api";
import type { NewClientCharge } from "@/components/admin/finance-api";

export function clientsStartingInMonth<
  T extends { active: boolean; primeira_mensalidade_referencia?: string | null },
>(clients: T[], month: string) {
  return clients.filter(
    (client) => client.active && client.primeira_mensalidade_referencia?.slice(0, 7) === month,
  );
}

export function contractPurchases(charges: NewClientCharge[], sale: Sale | undefined) {
  const purchases = new Map<string, { id: string; name: string; value: number }>();
  if (!sale) return [];

  for (const charge of charges) {
    if (charge.tipo !== "kit" && charge.tipo !== "produtos") continue;
    // Lançamentos anteriores ao vínculo explícito eram criados na transação da confirmação.
    const belongsToSale = charge.lead_sale_id
      ? charge.lead_sale_id === sale.lead_id
      : sale.items.includes(charge.tipo) &&
        Date.parse(charge.created_at) === Date.parse(sale.confirmed_at ?? "");
    if (!belongsToSale) continue;

    if (charge.tipo === "kit" && charge.kit_compras) {
      const kit = charge.kit_compras;
      purchases.set(kit.id, {
        id: kit.id,
        name: kit.observacao || "Kit de produtos",
        value: Number(kit.valor_total),
      });
    } else if (charge.tipo === "produtos") {
      purchases.set(charge.id, {
        id: charge.id,
        name: charge.observacao || "Produtos",
        value: Number(charge.valor),
      });
    }
  }
  return [...purchases.values()];
}
