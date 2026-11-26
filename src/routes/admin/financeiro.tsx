import { useEffect } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AdminShell } from "@/components/admin/AdminShell";
import { AdminStatusScreen } from "@/components/admin/AdminStatusScreen";
import { FinancePage } from "@/components/admin/FinancePage";
import { useAdminAuth } from "@/components/admin/auth";
import { parseReportMonth } from "@/components/admin/filters";

type FinanceSearch = { mes?: string; relatorio?: "novos-clientes" };

// Primeira tela do painel: pendências financeiras.
export const Route = createFileRoute("/admin/financeiro")({
  validateSearch: (search: Record<string, unknown>): FinanceSearch => ({
    mes: parseReportMonth(search.mes),
    relatorio: search.relatorio === "novos-clientes" ? "novos-clientes" : undefined,
  }),
  component: AdminFinanceRoute,
});

function AdminFinanceRoute() {
  const { state } = useAdminAuth();
  const navigate = Route.useNavigate();
  const { mes, relatorio } = Route.useSearch();

  useEffect(() => {
    if (state.status === "signed_out") navigate({ to: "/admin/login", replace: true });
  }, [state.status, navigate]);

  if (state.status !== "admin") return <AdminStatusScreen state={state} />;

  return (
    <AdminShell>
      <FinancePage
        selectedMonth={mes}
        reportOpen={relatorio === "novos-clientes"}
        onMonthChange={(month) =>
          void navigate({ search: { mes: parseReportMonth(month) }, replace: true })
        }
        onReportChange={(open, month) =>
          void navigate({
            search: { mes: month, relatorio: open ? "novos-clientes" : undefined },
            replace: !open,
          })
        }
      />
    </AdminShell>
  );
}
