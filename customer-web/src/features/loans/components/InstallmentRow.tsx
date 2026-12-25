import { useId } from 'react'

import { MoneyDisplay } from '@/components/common/MoneyDisplay'
import { StatusBadge } from '@/components/common/StatusBadge'
import type { FinalRepaymentScheduleItem } from '@/features/loans/loan-api'
import { installmentStatusPresentation } from '@/features/loans/loan-presentation'
import { formatDateOnly, formatTimestamp } from '@/lib/format/presentation'

function Amount({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 sm:block">
      <dt className="text-sm leading-5 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-base leading-6 sm:mt-1"><MoneyDisplay value={value} /></dd>
    </div>
  )
}

export function InstallmentRow({ item }: { item: FinalRepaymentScheduleItem }) {
  const headingId = useId()
  const { servicing } = item
  return (
    <article aria-labelledby={headingId} className="min-w-0 space-y-3 py-4 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={headingId} className="text-base font-semibold leading-6">Installment {item.installmentNumber}</h3>
          <p className="mt-1 text-sm leading-5 text-muted-foreground">Due {formatDateOnly(item.dueDate)}</p>
        </div>
        <StatusBadge presentation={installmentStatusPresentation(servicing.status)} />
      </header>
      <dl className="grid min-w-0 gap-x-6 gap-y-2 sm:grid-cols-3">
        <Amount label="Total due" value={item.totalDue} />
        <Amount label="Total paid" value={servicing.totalPaid} />
        <Amount label="Total outstanding" value={servicing.totalOutstanding} />
      </dl>
      <details>
        <summary className="min-h-11 w-fit max-w-full cursor-pointer py-3 text-sm font-semibold leading-5 text-primary">
          Breakdown<span className="sr-only"> for installment {item.installmentNumber}</span>
        </summary>
        <div className="space-y-5 border-t border-border pt-4 pb-2">
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-3">
            <section className="min-w-0 space-y-2">
              <h4 className="text-base font-semibold leading-6">Scheduled terms</h4>
              <dl className="space-y-2">
                <Amount label="Principal due" value={item.principalDue} />
                <Amount label="Interest due" value={item.interestDue} />
                <Amount label="Fee due" value={item.feeDue} />
                <Amount label="Total due" value={item.totalDue} />
              </dl>
            </section>
            <section className="min-w-0 space-y-2">
              <h4 className="text-base font-semibold leading-6">Amounts paid</h4>
              <dl className="space-y-2">
                <Amount label="Principal paid" value={servicing.principalPaid} />
                <Amount label="Interest paid" value={servicing.interestPaid} />
                <Amount label="Fee paid" value={servicing.feePaid} />
                <Amount label="Total paid" value={servicing.totalPaid} />
              </dl>
            </section>
            <section className="min-w-0 space-y-2">
              <h4 className="text-base font-semibold leading-6">Outstanding amounts</h4>
              <dl className="space-y-2">
                <Amount label="Principal outstanding" value={servicing.principalOutstanding} />
                <Amount label="Interest outstanding" value={servicing.interestOutstanding} />
                <Amount label="Fee outstanding" value={servicing.feeOutstanding} />
                <Amount label="Total outstanding" value={servicing.totalOutstanding} />
              </dl>
            </section>
          </div>
          <dl className="grid min-w-0 gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-sm leading-5 text-muted-foreground">Status updated</dt>
              <dd className="mt-1 text-base font-medium leading-6">{formatDateOnly(servicing.statusEvaluationDate)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-sm leading-5 text-muted-foreground">Last effective payment date</dt>
              <dd className="mt-1 text-base font-medium leading-6">{servicing.lastPaymentValueDate ? formatDateOnly(servicing.lastPaymentValueDate) : 'No payment recorded'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-sm leading-5 text-muted-foreground">Last payment recorded</dt>
              <dd className="mt-1 text-base font-medium leading-6">{servicing.lastPaymentRecordedAt ? formatTimestamp(servicing.lastPaymentRecordedAt) : 'No payment recorded'}</dd>
            </div>
          </dl>
        </div>
      </details>
    </article>
  )
}
