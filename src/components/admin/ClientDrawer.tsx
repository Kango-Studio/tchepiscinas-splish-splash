import { useState } from "react";
import { Controller, useForm, useWatch, type Control } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  AlertDialog,
  Button,
  Drawer,
  FieldError,
  Input,
  Label,
  TextArea,
  TextField,
} from "@heroui/react";
import { TrashBin } from "@gravity-ui/icons";
import { useIsMobile } from "@/hooks/use-mobile";
import { formatBrazilPhone, maskBrazilPhoneInput } from "@/lib/leads/phone";
import {
  BILLING_LABELS,
  BILLING_TYPES,
  clientFormSchema,
  formatMoney,
  monthlyAutomationDefaults,
  PAYMENT_METHODS,
  type Client,
  type ClientFormInput,
  type ClientFormValues,
  type Plan,
  type PoolTech,
} from "@/lib/visits/schema";
import { PAYMENT_METHOD_LABELS, formatMonth } from "@/lib/finance/schema";
import { todayISO } from "./filters";
import { describeDbError } from "./leads-api";
import { describeFinanceError } from "./finance-api";
import { MonthlyAutomationFields } from "./MonthlyAutomationFields";
import { useDeleteClient, useSaveClient } from "./visits-api";
import { ActiveSwitch, NumberInput, OptionSelect } from "./visits-ui";
import { PendingLabel, StatusAlert } from "./ui";

const NO_TECH = "__none";

function toFormInput(client?: Client): ClientFormInput {
  return {
    ...monthlyAutomationDefaults(client),
    name: client?.name ?? "",
    whatsapp: client?.whatsapp ? formatBrazilPhone(client.whatsapp) : "",
    active: client?.active ?? true,
    neighborhood: client?.neighborhood ?? "",
    pool_tech_id: client?.pool_tech_id ?? "",
    plan_id: client?.plan_id ?? "",
    custom_price: client?.custom_price ?? undefined,
    billing_type: client?.billing_type ?? "pago",
    partnership_terms: client?.partnership_terms ?? "",
    notes: client?.notes ?? "",
    forma_pagamento: client?.forma_pagamento ?? "",
    dia_vencimento: client?.dia_vencimento ?? undefined,
    mensalidade_desde: client?.mensalidade_desde?.slice(0, 7) ?? "",
    primeira_mensalidade_em: client?.primeira_mensalidade_em ?? "",
  };
}

export function ClientDrawer({
  isOpen,
  client,
  plans,
  techs,
  hasVisits,
  onClose,
  onSaved,
  onDeleted,
}: {
  isOpen: boolean;
  client?: Client;
  plans: Plan[];
  techs: PoolTech[];
  // Cliente com visitas só pode ser inativado, não excluído.
  hasVisits?: boolean;
  onClose: () => void;
  onSaved?: (client: Client) => void;
  onDeleted?: () => void;
}) {
  const isMobile = useIsMobile();
  return (
    <Drawer.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} variant="blur">
      <Drawer.Content placement={isMobile ? "bottom" : "right"}>
        <Drawer.Dialog
          aria-label={client ? `Editar ${client.name}` : "Novo cliente"}
          className={isMobile ? "max-h-[92dvh]" : "sm:w-xl"}
        >
          {isMobile && <Drawer.Handle />}
          <Drawer.CloseTrigger aria-label="Fechar" />
          {isOpen && (
            <ClientForm
              key={client?.id ?? "new"}
              client={client}
              plans={plans}
              techs={techs}
              hasVisits={hasVisits ?? false}
              onClose={onClose}
              onSaved={onSaved}
              onDeleted={onDeleted}
            />
          )}
        </Drawer.Dialog>
      </Drawer.Content>
    </Drawer.Backdrop>
  );
}

type TextName = "name" | "neighborhood";

function FormText({
  control,
  name,
  label,
  isRequired,
}: {
  control: Control<ClientFormInput, unknown, ClientFormValues>;
  name: TextName;
  label: string;
  isRequired?: boolean;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          fullWidth
          isRequired={isRequired}
          autoComplete="off"
          name={field.name}
          value={field.value ?? ""}
          onChange={field.onChange}
          onBlur={field.onBlur}
          isInvalid={!!fieldState.error}
        >
          <Label>{label}</Label>
          <Input variant="secondary" />
          <FieldError>{fieldState.error?.message}</FieldError>
        </TextField>
      )}
    />
  );
}

function ClientForm({
  client,
  plans,
  techs,
  hasVisits,
  onClose,
  onSaved,
  onDeleted,
}: {
  client?: Client;
  plans: Plan[];
  techs: PoolTech[];
  hasVisits: boolean;
  onClose: () => void;
  onSaved?: (client: Client) => void;
  onDeleted?: () => void;
}) {
  const saveClient = useSaveClient();
  const deleteClient = useDeleteClient();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const {
    control,
    handleSubmit,
    register,
    formState: { dirtyFields, errors, isDirty, isSubmitting },
  } = useForm<ClientFormInput, unknown, ClientFormValues>({
    resolver: zodResolver(clientFormSchema),
    defaultValues: toFormInput(client),
  });

  const billingType = useWatch({ control, name: "billing_type" });
  const paymentMethod = useWatch({ control, name: "forma_pagamento" });
  const planId = useWatch({ control, name: "plan_id" });
  const plan = plans.find((p) => p.id === planId);
  const monthlyPrice = (
    <Controller
      control={control}
      name="custom_price"
      render={({ field, fieldState }) => (
        <NumberInput
          label="Valor da mensalidade"
          currency
          value={field.value}
          onChange={field.onChange}
          onBlur={field.onBlur}
          error={fieldState.error?.message}
          placeholder={plan ? formatMoney(plan.default_price) : undefined}
          description={
            plan
              ? `Vazio = valor do plano (${formatMoney(plan.default_price)})`
              : "Vazio = valor do plano"
          }
        />
      )}
    />
  );

  // Piscineiros inativos só aparecem se já forem o responsável deste cliente.
  const techOptions = [
    { id: NO_TECH, label: "Sem piscineiro" },
    ...techs
      .filter((t) => t.active || t.id === client?.pool_tech_id)
      .map((t) => ({ id: t.id, label: t.active ? t.name : `${t.name} (inativo)` })),
  ];

  const onSubmit = async (values: ClientFormValues) => {
    setSubmitError(null);
    try {
      // Cliente novo entra na esteira em "venda fechada" (dá para mudar na aba Financeiro).
      const { primeira_mensalidade_em, ...registration } = values;
      const historicalDate = dirtyFields.primeira_mensalidade_em ? { primeira_mensalidade_em } : {};
      const onlyHistoricalDate =
        client &&
        isDirty &&
        Object.keys(dirtyFields).every((field) => field === "primeira_mensalidade_em");
      const saved = await saveClient.mutateAsync({
        id: client?.id,
        values: onlyHistoricalDate
          ? historicalDate
          : {
              ...registration,
              ...historicalDate,
              ...(!client && { etapa_onboarding: "venda_fechada", venda_fechada_em: todayISO() }),
            },
      });
      onSaved?.(saved);
      onClose();
    } catch (error) {
      setSubmitError(describeFinanceError(error));
    }
  };

  const onDelete = async () => {
    if (!client) return;
    try {
      await deleteClient.mutateAsync(client);
      setConfirmDelete(false);
      onClose();
      onDeleted?.();
    } catch (error) {
      setConfirmDelete(false);
      setSubmitError(describeDbError(error));
    }
  };

  return (
    <>
      <Drawer.Header className="border-b border-separator pb-4">
        <Drawer.Heading className="pr-8 text-xl font-semibold text-pool-deep">
          {client ? `Editar ${client.name}` : "Novo cliente"}
        </Drawer.Heading>
      </Drawer.Header>

      <Drawer.Body className="flex flex-col gap-5 py-5 text-foreground">
        <form
          id="client-form"
          onSubmit={handleSubmit(onSubmit)}
          noValidate
          className="flex flex-col gap-5"
        >
          <section className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <FormText control={control} name="name" label="Nome" isRequired />
            </div>
            <Controller
              control={control}
              name="whatsapp"
              render={({ field, fieldState }) => (
                <TextField
                  fullWidth
                  type="tel"
                  inputMode="tel"
                  name={field.name}
                  value={field.value ?? ""}
                  onChange={(v) => field.onChange(maskBrazilPhoneInput(v))}
                  onBlur={field.onBlur}
                  isInvalid={!!fieldState.error}
                >
                  <Label>WhatsApp</Label>
                  <Input variant="secondary" placeholder="(51) 99999-9999" />
                  <FieldError>{fieldState.error?.message}</FieldError>
                </TextField>
              )}
            />
            <FormText control={control} name="neighborhood" label="Bairro" />
          </section>

          <section className="grid gap-4 sm:grid-cols-2">
            <Controller
              control={control}
              name="plan_id"
              render={({ field, fieldState }) => (
                <OptionSelect
                  label="Plano"
                  isRequired
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  error={fieldState.error?.message}
                  options={plans.map((p) => ({ id: p.id, label: p.name }))}
                />
              )}
            />
            <Controller
              control={control}
              name="pool_tech_id"
              render={({ field }) => (
                <OptionSelect
                  label="Piscineiro responsável"
                  value={field.value || NO_TECH}
                  onChange={(v) => field.onChange(v === NO_TECH ? "" : v)}
                  onBlur={field.onBlur}
                  options={techOptions}
                />
              )}
            />
            {billingType !== "pago" && monthlyPrice}
            <Controller
              control={control}
              name="billing_type"
              render={({ field }) => (
                <OptionSelect
                  label="Tipo de cobrança"
                  value={field.value}
                  onChange={(v) => v && field.onChange(v)}
                  onBlur={field.onBlur}
                  options={BILLING_TYPES.map((b) => ({ id: b, label: BILLING_LABELS[b] }))}
                />
              )}
            />
          </section>

          {billingType === "pago" && (
            <section className="animate-admin-rise flex flex-col gap-4 rounded-2xl bg-surface-secondary/60 p-4">
              <div>
                <h3 className="text-sm font-semibold">Pagamento</h3>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {monthlyPrice}
                <Controller
                  control={control}
                  name="forma_pagamento"
                  render={({ field, fieldState }) => (
                    <OptionSelect
                      label="Forma de pagamento"
                      value={field.value ?? ""}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      error={fieldState.error?.message}
                      options={PAYMENT_METHODS.map((m) => ({
                        id: m,
                        label: PAYMENT_METHOD_LABELS[m],
                      }))}
                    />
                  )}
                />
                <Controller
                  control={control}
                  name="dia_vencimento"
                  render={({ field, fieldState }) => (
                    <NumberInput
                      label="Dia de vencimento"
                      minValue={1}
                      maxValue={31}
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      error={fieldState.error?.message}
                      description="Dia 29 a 31 vira o último dia em meses curtos"
                    />
                  )}
                />
                <Controller
                  control={control}
                  name="mensalidade_desde"
                  render={({ field, fieldState }) => (
                    <TextField
                      fullWidth
                      type="month"
                      className="sm:col-span-2"
                      value={field.value ?? ""}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      isInvalid={!!fieldState.error}
                    >
                      <Label>Mês e ano de início das mensalidades</Label>
                      <Input variant="secondary" />
                      <FieldError>{fieldState.error?.message}</FieldError>
                    </TextField>
                  )}
                />
                <MonthlyAutomationFields
                  generation={register("gerar_mensalidades_auto")}
                  cardDebit={
                    paymentMethod === "cartao" ? register("debito_automatico_cartao") : undefined
                  }
                  price={register("mensalidade_reajuste_valor", {
                    setValueAs: (value) => (value === "" ? "" : Number(value)),
                  })}
                  month={register("mensalidade_reajuste_desde")}
                  priceError={errors.mensalidade_reajuste_valor?.message}
                  monthError={errors.mensalidade_reajuste_desde?.message}
                />
              </div>
            </section>
          )}

          <Controller
            control={control}
            name="primeira_mensalidade_em"
            render={({ field, fieldState }) => (
              <TextField
                fullWidth
                type="date"
                name={field.name}
                value={field.value ?? ""}
                onChange={field.onChange}
                onBlur={field.onBlur}
                isInvalid={!!fieldState.error}
              >
                <Label>Data da primeira mensalidade</Label>
                <Input variant="secondary" />
                {!field.value && (
                  <p className="text-xs text-muted">
                    {client?.primeira_mensalidade_referencia
                      ? `Mês de referência no histórico: ${formatMonth(client.primeira_mensalidade_referencia)}`
                      : "Data da primeira mensalidade pendente"}
                  </p>
                )}
                <p className="text-xs text-muted">
                  Informe o início da primeira mensalidade do histórico do cliente. Este campo
                  atualiza o indicador de novos clientes.
                </p>
                <FieldError>{fieldState.error?.message}</FieldError>
              </TextField>
            )}
          />

          {billingType === "parceria" && (
            <Controller
              control={control}
              name="partnership_terms"
              render={({ field, fieldState }) => (
                <TextField
                  fullWidth
                  className="animate-admin-rise"
                  name={field.name}
                  value={field.value ?? ""}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  isInvalid={!!fieldState.error}
                >
                  <Label>Contrapartida combinada</Label>
                  <Input variant="secondary" placeholder='Ex.: "2 posts/mês"' />
                  <FieldError>{fieldState.error?.message}</FieldError>
                </TextField>
              )}
            />
          )}

          <Controller
            control={control}
            name="notes"
            render={({ field, fieldState }) => (
              <TextField
                fullWidth
                name={field.name}
                value={field.value ?? ""}
                onChange={field.onChange}
                onBlur={field.onBlur}
                isInvalid={!!fieldState.error}
              >
                <Label>Observações</Label>
                <TextArea variant="secondary" rows={3} />
                <FieldError>{fieldState.error?.message}</FieldError>
              </TextField>
            )}
          />

          <Controller
            control={control}
            name="active"
            render={({ field }) => (
              <div className="flex flex-col gap-1">
                <ActiveSwitch
                  label="Cliente ativo"
                  isSelected={field.value}
                  onChange={field.onChange}
                />
                <p className="text-xs text-muted">
                  Clientes inativos ficam fora dos alertas de frequência, mas o histórico continua
                  guardado.
                </p>
              </div>
            )}
          />

          {submitError && (
            <StatusAlert
              status="danger"
              title="Não foi possível salvar"
              description={submitError}
            />
          )}
        </form>
      </Drawer.Body>

      <Drawer.Footer className="flex-wrap border-t border-separator pt-4">
        {client && !hasVisits && (
          <Button variant="danger-soft" onPress={() => setConfirmDelete(true)} className="mr-auto">
            <TrashBin className="size-4" />
            Excluir
          </Button>
        )}
        <Button variant="tertiary" onPress={onClose}>
          Cancelar
        </Button>
        <Button
          type="submit"
          form="client-form"
          isPending={isSubmitting || saveClient.isPending}
          isDisabled={!!client && !isDirty && !client.gerar_mensalidades_auto}
        >
          {({ isPending }) => (
            <PendingLabel isPending={isPending}>
              {client ? "Salvar alterações" : "Cadastrar cliente"}
            </PendingLabel>
          )}
        </Button>
      </Drawer.Footer>

      <AlertDialog.Backdrop isOpen={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-100">
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger" />
              <AlertDialog.Heading>Excluir cliente?</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>
                O cliente <strong>{client?.name}</strong> não tem visitas e será removido
                permanentemente.
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button slot="close" variant="tertiary">
                Cancelar
              </Button>
              <Button variant="danger" onPress={onDelete} isPending={deleteClient.isPending}>
                {({ isPending }) => <PendingLabel isPending={isPending}>Excluir</PendingLabel>}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  );
}
