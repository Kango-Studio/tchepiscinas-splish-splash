import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { PostgrestError } from "@supabase/supabase-js";
import { toast } from "@heroui/react";
import { addMonths, format, parseISO } from "date-fns";
import { getSupabase } from "@/lib/supabase/client";
import type { Client, OnboardingStage, PaymentMethod } from "@/lib/visits/schema";
import type {
  Charge,
  ChargeFormValues,
  KitFormValues,
  KitPurchase,
  PaymentFormValues,
} from "@/lib/finance/schema";
import type { StageDateField } from "@/lib/finance/onboarding";
import type { SendRecord } from "@/lib/finance/monthly-payments";
import { describeDbError } from "./leads-api";
import { VISITS_KEYS } from "./visits-api";

export const FINANCE_KEYS = {
  all: ["admin", "finance"] as const,
  monthly: ["admin", "finance", "monthly-payments"] as const,
  clientCharges: (clientId: string) => ["admin", "finance", "charges", clientId] as const,
  clientKits: (clientId: string) => ["admin", "finance", "kits", clientId] as const,
  pending: ["admin", "finance", "pending"] as const,
  newClientCharges: (month: string, clientIds: string[]) =>
    ["admin", "finance", "new-client-charges", month, clientIds] as const,
};

const STALE = 30_000;

// Com RLS, um update sem permissão não gera erro: apenas não afeta nada.
function assertAffected<T>(data: T[] | null): T[] {
  if (!data || data.length === 0) throw { code: "42501" } satisfies Partial<PostgrestError>;
  return data;
}

// Gatilhos do banco mudam a etapa da esteira ao gravar cobranças: depois de
// qualquer gravação, recarrega o financeiro e os clientes.
function refresh(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: FINANCE_KEYS.all });
  void qc.invalidateQueries({ queryKey: VISITS_KEYS.clients });
}

// Mensagens específicas das travas do financeiro; o resto usa a padrão.
export function describeFinanceError(error: unknown): string {
  const e = error as Partial<PostgrestError> | undefined;
  if (error instanceof Error || e?.code === "P0001")
    return e?.message ?? "Não foi possível salvar.";
  if (e?.code === "23505") {
    if (e.message?.includes("mensalidade"))
      return "Já existe uma mensalidade deste cliente com esse vencimento.";
    if (e.message?.includes("parcela")) return "Essa parcela do kit já existe.";
  }
  return describeDbError(error);
}

const toCharge = (c: Charge): Charge => ({
  ...c,
  valor: Number(c.valor),
  dias_atraso: Number(c.dias_atraso),
});
const toKit = (k: KitPurchase): KitPurchase => ({ ...k, valor_total: Number(k.valor_total) });

export function useMonthlyPayments(month: string) {
  return useQuery({
    queryKey: [...FINANCE_KEYS.monthly, month],
    staleTime: STALE,
    queryFn: async ({ signal }) => {
      const supabase = getSupabase();
      const first = `${month}-01`;
      const end = format(addMonths(parseISO(first), 1), "yyyy-MM-dd");
      const pageSize = 500;
      const read = async <T>(table: "cobrancas_situacao" | "mensalidade_historico_envios") => {
        const rows: T[] = [];
        for (let offset = 0; ; offset += pageSize) {
          let query = supabase
            .from(table)
            .select("*")
            .gte("vencimento", first)
            .lt("vencimento", end);
          if (table === "cobrancas_situacao") query = query.eq("tipo", "mensalidade");
          const { data, error } = await query
            .order("id")
            .range(offset, offset + pageSize - 1)
            .abortSignal(signal);
          if (error) throw error;
          rows.push(...(data as T[]));
          if (data.length < pageSize) return rows;
        }
      };
      const [charges, sends] = await Promise.all([
        read<Charge>("cobrancas_situacao"),
        read<SendRecord>("mensalidade_historico_envios"),
      ]);
      return { charges: charges.map(toCharge), sends };
    },
  });
}

export function useRegisterMonthlySend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ chargeId, operationId }: { chargeId: string; operationId: string }) => {
      const { error } = await getSupabase().rpc("registrar_envio_mensalidade", {
        p_cobranca_id: chargeId,
        p_operacao_id: operationId,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      refresh(qc);
      toast.success("Cobrança enviada registrada");
    },
  });
}

export function useMonthlySendHistory(chargeId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...FINANCE_KEYS.all, "monthly-send-history", chargeId],
    enabled,
    staleTime: STALE,
    queryFn: async ({ signal }) => {
      const { data, error } = await getSupabase()
        .from("mensalidade_historico_envios")
        .select("*")
        .eq("cobranca_id", chargeId)
        .abortSignal(signal);
      if (error) throw error;
      return data as SendRecord[];
    },
  });
}

type ReceiptInput = {
  charge: Charge;
  operationId: string;
  note: string;
} & ({ action: "confirmar"; date: string; method: PaymentMethod } | { action: "corrigir" });

export function useMonthlyReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: ReceiptInput) => {
      const { error } = await getSupabase().rpc("registrar_baixa_mensalidade", {
        p_cobranca_id: input.charge.id,
        p_versao: input.charge.updated_at,
        p_operacao_id: input.operationId,
        p_acao: input.action,
        p_data_pagamento: input.action === "confirmar" ? input.date : null,
        p_forma_pagamento: input.action === "confirmar" ? input.method : null,
        p_observacao: input.note,
      });
      if (error) throw error;
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey: FINANCE_KEYS.all });
    },
    onSuccess: async (_, { action }) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: FINANCE_KEYS.all }),
        qc.invalidateQueries({ queryKey: VISITS_KEYS.clients }),
      ]);
      toast.success(action === "confirmar" ? "Recebimento confirmado" : "Baixa corrigida");
    },
  });
}

type ReceiptEvent = {
  id: string;
  acao: "confirmar" | "corrigir";
  registrado_em: string;
  registrado_por: string;
  data_pagamento: string;
  valor: number;
  forma_pagamento: PaymentMethod | null;
  observacao: string | null;
};

export function useReceiptHistory(chargeId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...FINANCE_KEYS.all, "receipt-history", chargeId],
    enabled,
    staleTime: STALE,
    queryFn: async ({ signal }) => {
      const { data, error } = await getSupabase()
        .from("mensalidade_baixas")
        .select(
          "id,acao,registrado_em,registrado_por,data_pagamento,valor,forma_pagamento,observacao",
        )
        .eq("cobranca_id", chargeId)
        .order("registrado_em", { ascending: false })
        .order("id")
        .abortSignal(signal);
      if (error) throw error;
      return data as ReceiptEvent[];
    },
  });
}

export type NewClientCharge = Pick<
  Charge,
  "id" | "cliente_id" | "tipo" | "valor" | "vencimento" | "observacao" | "created_at"
> & {
  lead_sale_id: string | null;
  kit_compras: Pick<KitPurchase, "id" | "valor_total" | "observacao"> | null;
};

export function useNewClientCharges(month: string, clientIds: string[]) {
  return useQuery({
    queryKey: FINANCE_KEYS.newClientCharges(month, clientIds),
    staleTime: STALE,
    queryFn: async ({ signal }) => {
      const charges: NewClientCharge[] = [];
      const supabase = getSupabase();
      const pageSize = 500;
      const firstDay = `${month}-01`;
      const nextMonth = format(addMonths(parseISO(firstDay), 1), "yyyy-MM-dd");
      for (let start = 0; start < clientIds.length; start += 50) {
        const ids = clientIds.slice(start, start + 50);
        const query = () =>
          supabase
            .from("cobrancas")
            .select(
              "id,cliente_id,tipo,valor,vencimento,observacao,created_at,lead_sale_id,kit_compras(id,valor_total,observacao)",
            )
            .in("cliente_id", ids)
            .neq("status", "cancelado")
            .or(
              `tipo.in.(kit,produtos),and(tipo.eq.mensalidade,vencimento.gte.${firstDay},vencimento.lt.${nextMonth})`,
            )
            .order("id");
        for (let offset = 0; ; offset += pageSize) {
          const { data, error } = await query()
            .range(offset, offset + pageSize - 1)
            .abortSignal(signal);
          if (error) throw error;
          charges.push(...(data as unknown as NewClientCharge[]));
          if (data.length < pageSize) break;
        }
      }
      return charges;
    },
  });
}

// Lança as mensalidades recorrentes que faltam (de um cliente ou de todos).
async function generateFees(qc: QueryClient, clientId?: string) {
  const gen = await getSupabase().rpc(
    "gerar_mensalidades",
    clientId ? { p_cliente_id: clientId } : {},
  );
  // PGRST202 = função ainda não criada (migration não aplicada): só lista.
  if (gen.error && gen.error.code !== "PGRST202") throw gen.error;
  if (Number(gen.data) > 0) void qc.invalidateQueries({ queryKey: FINANCE_KEYS.monthly });
}

export function useClientCharges(clientId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: FINANCE_KEYS.clientCharges(clientId),
    enabled,
    staleTime: STALE,
    queryFn: async () => {
      await generateFees(qc, clientId);
      const { data, error } = await getSupabase()
        .from("cobrancas_situacao")
        .select("*")
        .eq("cliente_id", clientId)
        .order("vencimento", { ascending: false })
        .order("parcela_atual", { ascending: false });
      if (error) throw error;
      return (data as Charge[]).map(toCharge);
    },
  });
}

export function useClientKits(clientId: string) {
  return useQuery({
    queryKey: FINANCE_KEYS.clientKits(clientId),
    staleTime: STALE,
    queryFn: async () => {
      const { data, error } = await getSupabase()
        .from("kit_compras")
        .select("*")
        .eq("cliente_id", clientId)
        .order("data_compra", { ascending: false });
      if (error) throw error;
      return (data as KitPurchase[]).map(toKit);
    },
  });
}

// Tela Financeiro: lança as mensalidades de todos e traz o que está em aberto
// e as compras de kit (volume pequeno).
export function usePendingFinance() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: FINANCE_KEYS.pending,
    staleTime: STALE,
    queryFn: async () => {
      await generateFees(qc);
      const supabase = getSupabase();
      const [charges, kits] = await Promise.all([
        supabase
          .from("cobrancas_situacao")
          .select("*")
          .in("status", ["pendente", "link_enviado", "atrasado"])
          .order("vencimento"),
        supabase.from("kit_compras").select("*").order("data_compra", { ascending: false }),
      ]);
      if (charges.error) throw charges.error;
      if (kits.error) throw kits.error;
      return {
        charges: (charges.data as Charge[]).map(toCharge),
        kits: (kits.data as KitPurchase[]).map(toKit),
      };
    },
  });
}

export function useSavePayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ client, values }: { client: Client; values: PaymentFormValues }) => {
      const { data, error } = await getSupabase()
        .from("clients")
        .update(values)
        .eq("id", client.id)
        .select("*");
      if (error) throw error;
      return assertAffected(data)[0] as Client;
    },
    onSuccess: (client) => {
      refresh(qc);
      toast.success("Pagamento atualizado", { description: client.name });
    },
  });
}

// Esteira: etapa atual e a data de cada etapa (edição manual).
export type OnboardingPatch = { etapa_onboarding?: OnboardingStage } & Partial<
  Record<StageDateField, string | null>
>;

export function useSaveOnboarding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      clientId,
      patch,
    }: {
      clientId: string;
      patch: OnboardingPatch;
      message?: string;
    }) => {
      const { data, error } = await getSupabase()
        .from("clients")
        .update(patch)
        .eq("id", clientId)
        .select("id");
      if (error) throw error;
      return assertAffected(data)[0];
    },
    onSuccess: (_row, { message }) => {
      refresh(qc);
      toast.success(message ?? "Esteira atualizada");
    },
  });
}

export function useRegisterKit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ clientId, values }: { clientId: string; values: KitFormValues }) => {
      const { data, error } = await getSupabase().rpc("registrar_kit", {
        p_cliente_id: clientId,
        p_valor_total: values.valor_total,
        p_parcelas: values.parcelas,
        p_data_compra: values.data_compra,
        p_primeiro_vencimento: values.primeiro_vencimento,
        p_primeira_paga: values.primeira_paga,
        p_observacao: values.observacao,
      });
      if (error) throw error;
      return data as string;
    },
    onSuccess: (_id, { values }) => {
      refresh(qc);
      toast.success("Kit registrado", {
        description:
          values.parcelas === 1 ? "Parcela única gerada" : `${values.parcelas} parcelas geradas`,
      });
    },
  });
}

export function useMarkRefillOffered() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ kit, date }: { kit: KitPurchase; date: string }) => {
      const { data, error } = await getSupabase()
        .from("kit_compras")
        .update({ reposicao_oferecida_em: date })
        .eq("id", kit.id)
        .select("id");
      if (error) throw error;
      return assertAffected(data)[0];
    },
    onSuccess: () => {
      refresh(qc);
      toast.success("Reposição marcada como oferecida");
    },
  });
}

export function useSaveCharge() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      clientId,
      id,
      values,
    }: {
      clientId: string;
      id?: string;
      values: ChargeFormValues;
    }) => {
      const table = getSupabase().from("cobrancas");
      const { data, error } = id
        ? await table.update(values).eq("id", id).select("id")
        : await table.insert({ ...values, cliente_id: clientId }).select("id");
      if (error) throw error;
      return assertAffected(data)[0];
    },
    onSuccess: (_row, { id }) => {
      refresh(qc);
      toast.success(id ? "Cobrança atualizada" : "Cobrança lançada");
    },
  });
}

// Ações rápidas: marcar paga, link enviado, cancelar.
export function useUpdateChargeStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      charge,
      patch,
    }: {
      charge: Charge;
      patch: Partial<
        Pick<
          Charge,
          | "status"
          | "data_pagamento"
          | "data_envio_link"
          | "link_pagamento"
          | "forma_pagamento_baixa"
        >
      >;
      message: string;
    }) => {
      let query = getSupabase().from("cobrancas").update(patch).eq("id", charge.id);
      if (patch.status === "pago") {
        query = query
          .in("status", ["pendente", "link_enviado", "atrasado"])
          .eq("valor", charge.valor)
          .eq("vencimento", charge.vencimento);
      }
      const { data, error } = await query.select("id");
      if (error) throw error;
      if (patch.status === "pago" && !data?.length) {
        refresh(qc);
        throw new Error("A cobrança já foi paga, cancelada ou alterada. Atualize os dados.");
      }
      return assertAffected(data)[0];
    },
    onSuccess: (_row, { message }) => {
      refresh(qc);
      toast.success(message);
    },
  });
}
