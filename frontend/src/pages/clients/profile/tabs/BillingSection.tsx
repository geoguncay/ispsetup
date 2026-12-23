import type { ClientResponse } from '@/types/api'
import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { PaymentRegisterDialog } from '@/pages/billing/payments/PaymentRegisterDialog'
import { InvoiceEditDialog } from '@/pages/billing/invoices/InvoiceEditDialog'
import { ClientBillingParamsCard } from '../ClientBillingParamsCard'
import { BillingSummaryCard } from '../billing/BillingSummaryCard'
import { DebtAgingCard } from '../billing/DebtAgingCard'
import { NextInvoiceCard } from '../billing/NextInvoiceCard'
import { DiscountsCard } from '../billing/DiscountsCard'
import { ContractCard } from '../billing/ContractCard'
import { BillingMonthlyChart } from '../billing/BillingMonthlyChart'
import { LedgerTable } from '../billing/LedgerTable'
import type { LedgerActions } from '../billing/LedgerTable'
import { BillingConfirmDialog } from '../billing/BillingConfirmDialog'
import { CreditDialog, PromiseDialog } from '../billing/CollectionDialogs'
import type { CreditTarget } from '../billing/CollectionDialogs'
import { useAuthStore } from '@/stores/authStore'
import type { BillingConfirmRequest } from '../billing/BillingConfirmDialog'
import {
  downloadInvoicePdf, downloadReceipt, downloadStatement, useBillingActions, useBillingMonthly, useBillingSummary,
  useCollectionSettings, useSaveBillingDocument,
} from '../billing/useClientBilling'
import { money } from '../billing/types'
import type { LedgerEntry } from '../billing/types'
import type { AddToast } from '../types'

interface BillingSectionProps {
  clientId: string | undefined
  client: ClientResponse
  addToast: AddToast
  onNewInvoice: () => void
  onClientChanged: () => void
}

/**
 * Pestaña Facturación: resumen de cuenta, antigüedad de la deuda, próxima factura, evolución mensual,
 * estado de cuenta con detalle por movimiento y parámetros de facturación.
 */
export function BillingSection({ clientId, client, addToast, onNewInvoice, onClientChanged }: BillingSectionProps) {
  const summary = useBillingSummary(clientId)
  const monthly = useBillingMonthly(clientId)
  const actions = useBillingActions(clientId, onClientChanged)
  const saveDocument = useSaveBillingDocument(clientId)
  const collection = useCollectionSettings()
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin')
  const [creditTarget, setCreditTarget] = useState<CreditTarget | null>(null)
  const [promiseOpen, setPromiseOpen] = useState(false)

  const [collectInvoice, setCollectInvoice] = useState<any>(null)
  const [accountPayment, setAccountPayment] = useState(false)
  const [editingInvoice, setEditingInvoice] = useState<any>(null)
  const [confirm, setConfirm] = useState<BillingConfirmRequest | null>(null)
  const [receiptLoading, setReceiptLoading] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<Record<string, boolean>>({})

  /** Ejecuta una descarga o guardado marcando `key` como ocupado y avisando el resultado. */
  const track = async (key: string, task: () => Promise<unknown>, success: string | null, failure: string) => {
    setBusy((m) => ({ ...m, [key]: true }))
    try {
      await task()
      if (success) addToast(success, 'success')
    } catch (err) {
      addToast(actions.errorDetail(err, failure), 'error')
    } finally {
      setBusy((m) => ({ ...m, [key]: false }))
    }
  }

  const invoiceFrom = (e: LedgerEntry) => ({
    id: e.invoice_id!,
    period: e.detail.period,
    amount: e.charge,
    amount_paid: e.detail.amount_paid,
    balance_due: e.detail.balance_due,
    status: e.status ?? 'pending',
    due_date: e.detail.due_date,
    issue_date: e.detail.issue_date ?? e.date,
    concept: e.detail.concept ?? null,
    client_name: client?.full_name ?? 'Cliente',
    client_cedula: client?.cedula ?? 'N/A',
  })

  const ledgerActions: LedgerActions = {
    onCollect: (e) => setCollectInvoice(invoiceFrom(e)),
    onEdit: (e) => setEditingInvoice(invoiceFrom(e)),
    onVoidInvoice: (e) => setConfirm({
      title: `¿Anular la factura ${e.detail.period}?`,
      message: 'Queda registrada pero deja de contar. Los pagos aplicados solo a esta factura se anulan; '
        + 'la parte de pagos compartidos y el saldo a favor aplicado vuelven al saldo a favor del cliente.',
      confirmLabel: 'Anular factura',
      withReason: true,
      run: (reason) => actions.voidInvoice.mutateAsync({ invoiceId: e.invoice_id!, reason }),
      successMessage: `Factura ${e.detail.period} anulada`,
    }),
    onDeleteInvoice: (e) => setConfirm({
      title: `¿Eliminar la factura ${e.detail.period}?`,
      message: 'Se borra definitivamente. Solo es posible si no tiene pagos; el saldo a favor que tuviera aplicado vuelve al cliente.',
      confirmLabel: 'Eliminar',
      run: () => actions.deleteInvoice.mutateAsync(e.invoice_id!),
      successMessage: `Factura ${e.detail.period} eliminada`,
    }),
    onVoidPayment: (e) => setConfirm({
      title: `¿Anular el pago de ${money(e.credit)}?`,
      message: 'Deja de contar en caja y sus facturas vuelven a quedar con saldo. Si el saldo a favor que generó ya se usó, no se podrá anular.',
      confirmLabel: 'Anular pago',
      run: () => actions.voidPayment.mutateAsync(e.payment_id!),
      successMessage: 'Pago anulado',
    }),
    onReceipt: async (paymentId) => {
      setReceiptLoading((m) => ({ ...m, [paymentId]: true }))
      try {
        await downloadReceipt(paymentId)
      } catch {
        addToast('Error al descargar el recibo en PDF', 'error')
      } finally {
        setReceiptLoading((m) => ({ ...m, [paymentId]: false }))
      }
    },
    receiptLoading,
    onInvoicePdf: (e) => track(`invoice:${e.invoice_id}`, () => downloadInvoicePdf(e.invoice_id!), null,
      'No se pudo generar la factura en PDF'),
    onSaveInvoice: (e) => track(`save:${e.invoice_id}`,
      () => saveDocument.mutateAsync({ kind: 'invoice', invoiceId: e.invoice_id! }),
      `Factura ${e.detail.period} guardada en Documentos`, 'No se pudo guardar la factura'),
    onStatement: (range, target) => {
      if (!clientId) return
      if (target === 'save') {
        track('statement', () => saveDocument.mutateAsync({ kind: 'statement', range, format: 'pdf' }),
          'Estado de cuenta guardado en Documentos', 'No se pudo guardar el estado de cuenta')
      } else {
        track('statement', () => downloadStatement(clientId, range, target), null,
          'No se pudo generar el estado de cuenta')
      }
    },
    busy,
    isAdmin,
    onCreditNote: (e) => setCreditTarget({
      mode: 'credit_note', invoiceId: e.invoice_id!, period: e.detail.period, balanceDue: e.detail.balance_due,
    }),
    onVoidCredit: (e) => setConfirm({
      title: e.detail.kind === 'credit_note' ? `¿Anular la nota de crédito de ${money(e.credit)}?` : `¿Anular el abono de ${money(e.credit)}?`,
      message: e.detail.kind === 'credit_note'
        ? 'La factura vuelve a quedar con ese saldo. El movimiento queda tachado en el estado de cuenta.'
        : 'Se descuenta del saldo a favor. Si el abono ya se aplicó a facturas no se podrá anular.',
      confirmLabel: 'Anular',
      run: () => actions.voidCredit.mutateAsync(e.detail.movement_id),
      successMessage: e.detail.kind === 'credit_note' ? 'Nota de crédito anulada' : 'Abono anulado',
    }),
  }

  const onPaymentRegistered = (payment: any) => {
    onClientChanged()
    if (!payment) return
    const applied = (payment.allocations ?? []).map((a: any) => `${a.period} ${money(a.amount)}`).join(', ')
    const parts = [applied ? `Aplicado a ${applied}` : null, payment.credit_amount > 0 ? `${money(payment.credit_amount)} a saldo a favor` : null]
    addToast(`Pago de ${money(payment.amount)} registrado. ${parts.filter(Boolean).join(' · ')}`.trim(), 'success')
  }

  const applyCredit = async () => {
    try {
      const result = await actions.applyCredit.mutateAsync()
      addToast(`Se aplicaron ${money(result.applied)} de saldo a favor`, 'success')
    } catch (err) {
      addToast(actions.errorDetail(err, 'No se pudo aplicar el saldo a favor'), 'error')
    }
  }

  return (
    <div className="space-y-6">
      {summary.isLoading ? (
        <div className="glass-card flex items-center justify-center gap-2 p-8 text-xs text-muted-foreground">
          <RefreshCw className="h-4 w-4 animate-spin text-primary" /> Cargando resumen de cuenta…
        </div>
      ) : summary.isError ? (
        <div className="glass-card p-5 text-sm text-rose-400">No se pudo cargar el resumen de facturación.</div>
      ) : summary.data && (
        <>
          <BillingSummaryCard
            summary={summary.data}
            applyingCredit={actions.applyCredit.isPending}
            onRegisterPayment={() => setAccountPayment(true)}
            onNewInvoice={onNewInvoice}
            onApplyCredit={applyCredit}
            isAdmin={isAdmin}
            onAddCredit={() => setCreditTarget({ mode: 'manual', autoApply: !!client?.use_auto_credit })}
            onPromise={() => setPromiseOpen(true)}
            onCancelPromise={(promiseId) => setConfirm({
              title: '¿Cancelar la promesa de pago?',
              message: 'La suspensión automática vuelve a aplicar con las reglas normales desde su próxima ejecución.',
              confirmLabel: 'Cancelar promesa',
              run: () => actions.cancelPromise.mutateAsync(promiseId),
              successMessage: 'Promesa de pago cancelada',
            })}
          />
          <div className="grid gap-6 lg:grid-cols-2">
            <DebtAgingCard aging={summary.data.aging} total={summary.data.open_balance} />
            <NextInvoiceCard next={summary.data.next_invoice} stopped={summary.data.billing_stopped} />
          </div>
        </>
      )}

      <ContractCard clientId={clientId} isAdmin={isAdmin} addToast={addToast} />

      <DiscountsCard clientId={clientId} isAdmin={isAdmin} addToast={addToast} />

      {monthly.data && <BillingMonthlyChart data={monthly.data} />}

      <LedgerTable clientId={clientId} clientName={client?.full_name ?? 'cliente'} actions={ledgerActions} />

      <ClientBillingParamsCard client={client} />

      <PaymentRegisterDialog
        isOpen={collectInvoice !== null || accountPayment}
        onClose={() => { setCollectInvoice(null); setAccountPayment(false) }}
        invoice={collectInvoice}
        account={accountPayment && clientId ? {
          clientId,
          clientName: client?.full_name ?? 'Cliente',
          clientCedula: client?.cedula ?? 'N/A',
          openBalance: summary.data?.open_balance ?? 0,
        } : null}
        onSuccess={onPaymentRegistered}
      />

      <InvoiceEditDialog
        isOpen={editingInvoice !== null}
        onClose={() => setEditingInvoice(null)}
        invoice={editingInvoice}
        onSuccess={() => onClientChanged()}
      />

      {creditTarget && (
        <CreditDialog
          target={creditTarget}
          onClose={() => setCreditTarget(null)}
          onSubmit={async (amount, text) => {
            if (creditTarget.mode === 'credit_note') {
              const r = await actions.creditNote.mutateAsync({ invoiceId: creditTarget.invoiceId, amount, reason: text })
              addToast(`Nota de crédito de ${money(amount)} emitida. Saldo de la factura: ${money(r.invoice_balance_due)}`, 'success')
            } else {
              const r = await actions.addCredit.mutateAsync({ amount, description: text })
              addToast(r.credit_balance > 0
                ? `Abono de ${money(amount)} registrado. Saldo a favor: ${money(r.credit_balance)}`
                : `Abono de ${money(amount)} registrado y aplicado a facturas abiertas`, 'success')
            }
          }}
        />
      )}

      {promiseOpen && summary.data && (
        <PromiseDialog
          maxDays={collection.data?.promise_max_days ?? 7}
          overdue={summary.data.overdue_balance}
          openBalance={summary.data.open_balance}
          onClose={() => setPromiseOpen(false)}
          onSubmit={async (body) => {
            const p = await actions.createPromise.mutateAsync(body)
            addToast(`Promesa de pago registrada hasta el ${p.promised_date.split('-').reverse().join('/')}`, 'success')
          }}
        />
      )}

      <BillingConfirmDialog
        request={confirm}
        onClose={() => setConfirm(null)}
        onDone={(message) => addToast(message, 'success')}
      />
    </div>
  )
}
