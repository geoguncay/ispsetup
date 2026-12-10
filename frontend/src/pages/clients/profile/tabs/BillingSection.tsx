import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { PaymentRegisterDialog } from '@/pages/billing/payments/PaymentRegisterDialog'
import { InvoiceEditDialog } from '@/pages/billing/invoices/InvoiceEditDialog'
import { ClientBillingParamsCard } from '../ClientBillingParamsCard'
import { BillingSummaryCard } from '../billing/BillingSummaryCard'
import { DebtAgingCard } from '../billing/DebtAgingCard'
import { NextInvoiceCard } from '../billing/NextInvoiceCard'
import { BillingMonthlyChart } from '../billing/BillingMonthlyChart'
import { LedgerTable } from '../billing/LedgerTable'
import type { LedgerActions } from '../billing/LedgerTable'
import { BillingConfirmDialog } from '../billing/BillingConfirmDialog'
import type { BillingConfirmRequest } from '../billing/BillingConfirmDialog'
import {
  downloadInvoicePdf, downloadReceipt, downloadStatement, useBillingActions, useBillingMonthly, useBillingSummary,
  useSaveBillingDocument,
} from '../billing/useClientBilling'
import { money } from '../billing/types'
import type { LedgerEntry } from '../billing/types'
import type { AddToast } from '../types'

interface BillingSectionProps {
  clientId: string | undefined
  client: any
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
          />
          <div className="grid gap-6 lg:grid-cols-2">
            <DebtAgingCard aging={summary.data.aging} total={summary.data.open_balance} />
            <NextInvoiceCard next={summary.data.next_invoice} stopped={summary.data.billing_stopped} />
          </div>
        </>
      )}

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

      <BillingConfirmDialog
        request={confirm}
        onClose={() => setConfirm(null)}
        onDone={(message) => addToast(message, 'success')}
      />
    </div>
  )
}
