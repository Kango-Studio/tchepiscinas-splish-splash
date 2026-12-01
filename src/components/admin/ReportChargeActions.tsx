import { useRef, useState } from "react";
import { Button, Modal } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getSupabase } from "@/lib/supabase/client";
import { formatMonth, isOpenCharge } from "@/lib/finance/schema";
import { formatMoney, type ReportSend } from "@/lib/visits/schema";
import { describeFinanceError, FINANCE_KEYS, useClientCharges } from "./finance-api";
import { VISITS_KEYS } from "./visits-api";
import { formatDate, formatDateTime } from "./ui";

type ReportChargeSend = {
  id: string;
  report_send_id: string;
  cobranca_id: string;
  client_id: string;
  vencimento: string;
  valor: number;
  registrado_em: string;
  corrigido_em: string | null;
};

type Dialog =
  { kind: "send" } | { kind: "correct"; report?: ReportSend; charge?: ReportChargeSend };

export function ReportChargeActions({
  clientId,
  clientName,
  month,
  sent,
  disabled,
}: {
  clientId: string;
  clientName: string;
  month: string;
  sent?: ReportSend;
  disabled: boolean;
}) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>();
  const [chargeId, setChargeId] = useState("");
  const operation = useRef<string | null>(null);
  const running = useRef(false);
  const linkedKey = ["admin", "report-charge-sends", month] as const;
  const linked = useQuery({
    queryKey: linkedKey,
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const rows: ReportChargeSend[] = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await getSupabase()
          .from("relatorio_cobrancas_enviadas")
          .select("*")
          .eq("period_start", month)
          .order("registrado_em", { ascending: false })
          .order("id")
          .range(offset, offset + pageSize - 1)
          .abortSignal(signal);
        if (error) throw error;
        rows.push(...(data as ReportChargeSend[]));
        if (data.length < pageSize) return rows;
      }
    },
  });
  const linkedForClient = linked.data?.filter((item) => item.client_id === clientId) ?? [];
  const charges = useClientCharges(clientId, dialog?.kind === "send");
  const options =
    charges.data?.filter(
      (charge) =>
        charge.tipo === "mensalidade" &&
        isOpenCharge(charge) &&
        !linkedForClient.some((item) => !item.corrigido_em && item.cobranca_id === charge.id),
    ) ?? [];
  const selected = options.find((charge) => charge.id === chargeId);
  const mutation = useMutation({
    mutationFn: async (target: Dialog) => {
      const supabase = getSupabase();
      const result =
        target.kind === "send"
          ? await supabase.rpc("registrar_relatorio_e_cobranca", {
              p_cliente_id: clientId,
              p_mes_relatorio: month,
              p_cobranca_id: chargeId,
              p_operacao_id: (operation.current ??= crypto.randomUUID()),
            })
          : await supabase.rpc("corrigir_envio_relatorio", {
              p_relatorio_id: target.report?.id ?? null,
              p_envio_cobranca_id: target.charge?.id ?? null,
            });
      if (result.error) throw result.error;
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: VISITS_KEYS.reportSends("atendimentos", month) }),
        qc.invalidateQueries({ queryKey: linkedKey }),
        qc.invalidateQueries({ queryKey: FINANCE_KEYS.all }),
      ]);
      setDialog(undefined);
    },
  });
  const open = (target: Dialog) => {
    mutation.reset();
    setChargeId("");
    operation.current = null;
    setDialog(target);
  };
  const confirm = async () => {
    if (!dialog || running.current) return;
    running.current = true;
    try {
      await mutation.mutateAsync(dialog);
    } catch {
      // O formulário exibe o erro e mantém a mesma operação para tentar novamente.
    } finally {
      running.current = false;
    }
  };
  const activeSends = linkedForClient.filter((item) => !item.corrigido_em);

  return (
    <div className="col-span-2 flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="tertiary"
          isDisabled={disabled}
          onPress={() => open({ kind: "send" })}
        >
          {sent ? "Registrar cobrança enviada" : "Marcar relatório e cobrança enviados"}
        </Button>
        {sent && (
          <Button size="sm" variant="ghost" onPress={() => open({ kind: "correct", report: sent })}>
            Corrigir envio do relatório
          </Button>
        )}
      </div>
      {linked.error && (
        <p role="alert" className="text-xs text-danger">
          {describeFinanceError(linked.error)}
        </p>
      )}
      {activeSends.map((item) => (
        <div key={item.id} className="flex flex-wrap items-center gap-2 text-xs">
          <span>
            Cobrança de {formatMonth(item.vencimento)} enviada em{" "}
            {formatDateTime(item.registrado_em)}
          </span>
          <Button size="sm" variant="ghost" onPress={() => open({ kind: "correct", charge: item })}>
            Corrigir cobrança enviada
          </Button>
          {sent?.id === item.report_send_id && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => open({ kind: "correct", report: sent, charge: item })}
            >
              Corrigir ambos os envios
            </Button>
          )}
        </div>
      ))}
      {dialog && (
        <Modal.Backdrop
          isOpen
          onOpenChange={(isOpen) => {
            if (!isOpen && !running.current) setDialog(undefined);
          }}
        >
          <Modal.Container>
            <Modal.Dialog>
              <Modal.Header>
                <Modal.Heading>
                  {dialog.kind === "correct"
                    ? "Corrigir registro de envio"
                    : sent
                      ? "Confirmar envio da cobrança"
                      : "Confirmar envio do relatório e da cobrança"}
                </Modal.Heading>
              </Modal.Header>
              <Modal.Body className="flex flex-col gap-3">
                <p>{clientName}</p>
                {dialog.kind === "send" ? (
                  <>
                    <p>
                      Relatório de {formatMonth(month)}
                      {sent && ` enviado em ${formatDateTime(sent.sent_at)}`}
                    </p>
                    <label className="grid gap-1">
                      Mensalidade enviada junto
                      <select
                        className="rounded-lg border border-separator bg-surface p-2"
                        disabled={charges.isPending || linked.isPending || mutation.isPending}
                        value={chargeId}
                        onChange={(event) => {
                          operation.current = null;
                          setChargeId(event.target.value);
                        }}
                      >
                        <option value="">Escolha a mensalidade</option>
                        {options.map((charge) => (
                          <option key={charge.id} value={charge.id}>
                            {formatMonth(charge.vencimento)} · {formatMoney(charge.valor)} · vence
                            em {formatDate(charge.vencimento)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {charges.error && <p role="alert">{describeFinanceError(charges.error)}</p>}
                    {charges.isSuccess && options.length === 0 && (
                      <p>Nenhuma mensalidade em aberto disponível para registrar.</p>
                    )}
                  </>
                ) : (
                  <>
                    {dialog.report && (
                      <p>
                        Relatório de {formatMonth(month)} enviado em{" "}
                        {formatDateTime(dialog.report.sent_at)}.
                      </p>
                    )}
                    {dialog.charge && (
                      <p>
                        Cobrança de {formatMonth(dialog.charge.vencimento)} de{" "}
                        {formatMoney(dialog.charge.valor)}, com vencimento em{" "}
                        {formatDate(dialog.charge.vencimento)}, enviada em{" "}
                        {formatDateTime(dialog.charge.registrado_em)}.
                      </p>
                    )}
                  </>
                )}
                {mutation.error && (
                  <p role="alert" className="text-danger">
                    {describeFinanceError(mutation.error)}
                  </p>
                )}
              </Modal.Body>
              <Modal.Footer>
                <Button
                  variant="secondary"
                  isDisabled={mutation.isPending}
                  onPress={() => setDialog(undefined)}
                >
                  Cancelar
                </Button>
                <Button
                  isPending={mutation.isPending}
                  isDisabled={dialog.kind === "send" && !selected}
                  onPress={() => void confirm()}
                >
                  {dialog.kind === "correct" ? "Confirmar correção" : "Confirmar envio"}
                </Button>
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      )}
    </div>
  );
}
