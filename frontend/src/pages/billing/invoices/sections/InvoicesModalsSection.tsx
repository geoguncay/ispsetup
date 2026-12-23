/**
 * Diálogos y notificaciones de la página de facturas.
 */
import { Dispatch, SetStateAction } from 'react'
import api from '@/services/api'
import { useToast } from '@/hooks/useToast'
import { ToastContainer } from '@/components/Toast'
import { PaymentRegisterDialog } from '@/pages/billing/payments/PaymentRegisterDialog'
import { InvoiceCreateDialog } from '@/pages/billing/invoices/InvoiceCreateDialog'
import { InvoiceEditDialog } from '@/pages/billing/invoices/InvoiceEditDialog'
import { BillingConfirmDialog, type BillingConfirmRequest } from '@/pages/clients/profile/billing/BillingConfirmDialog'
import { CreditDialog } from '@/pages/clients/profile/billing/CollectionDialogs'
import { type InvoiceRow } from '../types'
interface InvoicesModalsSectionProps {
  money: (value: number) => string
  setSelectedInvoice: Dispatch<SetStateAction<InvoiceRow | null>>
  selectedInvoice: InvoiceRow | null
  setEditingInvoice: Dispatch<SetStateAction<InvoiceRow | null>>
  editingInvoice: InvoiceRow | null
  setCreditNoteInvoice: Dispatch<SetStateAction<InvoiceRow | null>>
  creditNoteInvoice: InvoiceRow | null
  invoiceCreateOpen: boolean
  setInvoiceCreateOpen: Dispatch<SetStateAction<boolean>>
  confirmRequest: BillingConfirmRequest | null
  setConfirmRequest: Dispatch<SetStateAction<BillingConfirmRequest | null>>
  refreshInvoices: () => void
  addToast: ReturnType<typeof useToast>['addToast']
  removeToast: ReturnType<typeof useToast>['removeToast']
  toasts: ReturnType<typeof useToast>['toasts']
}

export function InvoicesModalsSection({ money, setSelectedInvoice, selectedInvoice, setEditingInvoice, editingInvoice, setCreditNoteInvoice, creditNoteInvoice, invoiceCreateOpen, setInvoiceCreateOpen, confirmRequest, setConfirmRequest, refreshInvoices, addToast, removeToast, toasts }: InvoicesModalsSectionProps) {
  return (
    <>
    {/* Modales */}
    <PaymentRegisterDialog
      isOpen={selectedInvoice !== null}
      onClose={() => setSelectedInvoice(null)}
      invoice={
        selectedInvoice
          ? {
              id: selectedInvoice.id,
              client_name: selectedInvoice.client_name ?? 'Cliente',
              client_cedula: selectedInvoice.client_cedula ?? '',
              period: selectedInvoice.period,
              amount: selectedInvoice.amount,
              status: selectedInvoice.status,
              amount_paid: selectedInvoice.amount_paid,
              balance_due: selectedInvoice.balance_due,
            }
          : null
      }
      onSuccess={(payment) => {
        refreshInvoices()
        const extra = payment?.credit_amount > 0
          ? ` · ${money(payment.credit_amount)} acreditados como saldo a favor.`
          : ''
        addToast(`Cobro registrado correctamente${extra}`, 'success')
      }}
    />

    <InvoiceCreateDialog
      isOpen={invoiceCreateOpen}
      onClose={() => setInvoiceCreateOpen(false)}
      onSuccess={() => {
        refreshInvoices()
        addToast('Facturación actualizada correctamente.', 'success')
      }}
    />

    <InvoiceEditDialog
      isOpen={editingInvoice !== null}
      onClose={() => setEditingInvoice(null)}
      invoice={editingInvoice}
      onSuccess={() => {
        refreshInvoices()
        addToast('Factura actualizada correctamente.', 'success')
      }}
    />

    {creditNoteInvoice && (
      <CreditDialog
        target={{
          mode: 'credit_note',
          invoiceId: creditNoteInvoice.id,
          period: creditNoteInvoice.period,
          balanceDue: creditNoteInvoice.balance_due,
        }}
        onClose={() => setCreditNoteInvoice(null)}
        onSubmit={async (amount, reason) => {
          await api.post(
            `/clients/${creditNoteInvoice.client_id}/billing/invoices/${creditNoteInvoice.id}/credit-note`,
            { amount, reason },
          )
          refreshInvoices()
          addToast(`Nota de crédito por ${money(amount)} aplicada a la factura ${creditNoteInvoice.period}.`, 'success')
        }}
      />
    )}

    <BillingConfirmDialog
      request={confirmRequest}
      onClose={() => setConfirmRequest(null)}
      onDone={(msg) => addToast(msg, 'success')}
    />

    <ToastContainer toasts={toasts} onClose={removeToast} />
    </>
  )
}
