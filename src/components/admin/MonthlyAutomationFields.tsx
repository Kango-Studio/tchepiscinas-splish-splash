import type { UseFormRegisterReturn } from "react-hook-form";

export function MonthlyAutomationFields({
  generation,
  cardDebit,
  price,
  month,
  priceError,
  monthError,
}: {
  generation: UseFormRegisterReturn;
  cardDebit?: UseFormRegisterReturn;
  price: UseFormRegisterReturn;
  month: UseFormRegisterReturn;
  priceError?: string;
  monthError?: string;
}) {
  const inputClass = "w-full rounded-lg border border-separator bg-surface px-3 py-2";
  return (
    <div className="flex flex-col gap-3 sm:col-span-2">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...generation} />
        Gerar mensalidades automaticamente
      </label>
      {cardDebit && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" {...cardDebit} />
          Débito automático no cartão
        </label>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Valor reajustado (R$)
          <input className={inputClass} type="number" step="0.01" min="0.01" {...price} />
          {priceError && <span className="text-danger">{priceError}</span>}
        </label>
        <label className="grid gap-1 text-sm">
          Competência de início do reajuste
          <input className={inputClass} type="month" {...month} />
          {monthError && <span className="text-danger">{monthError}</span>}
        </label>
      </div>
    </div>
  );
}
