/**
 * Diálogos de cobro rápido y confirmación de anulación.
 */
import { Dispatch, SetStateAction } from 'react'
import { useToast } from '@/hooks/useToast'
import { ToastContainer } from '@/components/Toast'
import { BillingConfirmDialog, type BillingConfirmRequest } from '@/pages/clients/profile/billing/BillingConfirmDialog'
import { QuickPaymentDialog } from '../QuickPaymentDialog'
interface PaymentsModalsSectionProps {
  addToast: ReturnType<typeof useToast>['addToast']
  confirmRequest: BillingConfirmRequest | null
  money: (value: number) => string
  quickPayOpen: boolean
  refreshPayments: () => void
  removeToast: ReturnType<typeof useToast>['removeToast']
  setConfirmRequest: Dispatch<SetStateAction<BillingConfirmRequest | null>>
  setQuickPayOpen: Dispatch<SetStateAction<boolean>>
  toasts: ReturnType<typeof useToast>['toasts']
}

export function PaymentsModalsSection({ addToast, confirmRequest, money, quickPayOpen, refreshPayments, removeToast, setConfirmRequest, setQuickPayOpen, toasts }: PaymentsModalsSectionProps) {
  return (
    <>
      {/* Modales */}
      <QuickPaymentDialog
        isOpen={quickPayOpen}
        onClose={() => setQuickPayOpen(false)}
        onSuccess={(payment) => {
          refreshPayments()
          const creditPart = payment.credit_amount && payment.credit_amount > 0
            ? ` · ${money(payment.credit_amount)} a favor`
            : ''
          addToast(
            `Cobro de ${money(payment.amount)} registrado${payment.client_name ? ` para ${payment.client_name}` : ''}${creditPart}.`,
            'success',
          )
        }}
      />

      <BillingConfirmDialog
        request={confirmRequest}
        onClose={() => setConfirmRequest(null)}
        onDone={(msg) => addToast(msg, 'success')}
      />

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </>
  )
}
