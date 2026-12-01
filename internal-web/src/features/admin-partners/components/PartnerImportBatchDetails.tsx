import * as Dialog from '@radix-ui/react-dialog'
import { useQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { hasPermission } from '@/features/auth/model/access-control'
import { useAuth } from '@/features/auth/model/auth-context'
import { ApiError } from '@/lib/api'
import { formatVnd, knownLabel } from '@/lib/format/presentation'
import { partnerImportBatchQuery } from '../api/queries'
import { employeeStatusLabel, importRejectionLabel } from '../model/presentation'
import { CopyImportId } from './CopyImportId'
import { PartnerQueryErrorPanel } from './PartnerQueryErrorPanel'

export function PartnerImportBatchDetails({ companyId, batchId, available, authorityKnown, authoritativeBatchId, onClose, returnFocus }: {
  companyId: string
  batchId: string
  available: boolean
  authorityKnown: boolean
  authoritativeBatchId: string | null | undefined
  onClose: () => void
  returnFocus: () => void
}) {
  const { manager, state } = useAuth()
  const dismissed = useRef(false)
  const authorized = state.status === 'authenticated' && hasPermission(state.actor, 'partner:read')
  const detail = useQuery(partnerImportBatchQuery(manager, companyId, batchId, authorized && available))
  const missing = detail.error instanceof ApiError && detail.error.status === 404
  const data = authorized && available && !detail.isError ? detail.data : undefined
  return <Dialog.Root open modal onOpenChange={(open) => {
    if (!open) {
      dismissed.current = true
      onClose()
    }
  }}>
    <Dialog.Portal>
      {/* As in Internal User management, clip the body without changing the sticky sidebar's scroll ancestor or adding a gutter margin. */}
      <style>{'body[data-scroll-locked]:has([data-partner-import-details]) { overflow: clip !important; margin-right: 0 !important; }'}</style>
      <Dialog.Overlay className="fixed inset-0 z-50 overflow-hidden overscroll-contain bg-black/45" />
      <Dialog.Content
        data-partner-import-details
        className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 space-y-4 overflow-y-auto overscroll-contain break-words rounded-lg bg-card p-6 shadow-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (dismissed.current) returnFocus()
        }}
      >
        <Dialog.Title className="text-xl font-semibold">Employee import details</Dialog.Title>
        <Dialog.Description className="sr-only">Read-only recorded import evidence.</Dialog.Description>
        <Dialog.Close asChild><Button variant="outline">Close details</Button></Dialog.Close>
        {!available ? <p role="status">The selected import is no longer available in this history. Close details and refresh the history.</p>
          : !authorized ? <p role="status">Partner access changed.</p>
            : detail.isPending ? <p role="status" className="flex items-center gap-2"><Spinner /> Loading import details…</p>
              : missing ? <p role="status">The selected import is unavailable for this Partner Company. Close details and refresh the history.</p>
                : detail.isError ? <PartnerQueryErrorPanel error={detail.error} onRetry={() => void detail.refetch()} />
                  : data ? <div className="space-y-4">
                    <dl className="grid gap-4 text-sm sm:grid-cols-3">
                      <div><dt className="text-muted-foreground">Effective month</dt><dd>{data.effectiveMonth}</dd></div>
                      <div><dt className="text-muted-foreground">Status</dt><dd>{knownLabel({ COMPLETED: 'Completed', FAILED: 'Failed', PENDING: 'Pending', PROCESSING: 'Processing' }, data.status, 'Import status unavailable')}</dd></div>
                      <div><dt className="text-muted-foreground">Authority</dt><dd>{authorityKnown ? batchId === authoritativeBatchId ? 'Current' : 'Historical' : 'Current authority unavailable'}</dd></div>
                      <div><dt className="text-muted-foreground">Valid rows</dt><dd>{data.validRowCount}</dd></div>
                      <div><dt className="text-muted-foreground">Invalid rows</dt><dd>{data.invalidRowCount}</dd></div>
                    </dl>
                    <CopyImportId id={batchId} />
                    {data.status === 'COMPLETED' ? data.employees.length === 0 ? <p>This completed import has no employee rows.</p>
                      : <div className="overflow-x-auto"><table className="w-full min-w-[45rem] text-left text-sm">
                        <caption className="sr-only">Selected import employees</caption>
                        <thead><tr className="border-b">{['Employee code', 'Masked identity reference', 'Salary', 'Advance limit', 'Employment', 'Active'].map((label) => <th key={label} className="p-2">{label}</th>)}</tr></thead>
                        <tbody>{data.employees.map((employee) => <tr key={employee.id} className="border-b">
                          <td className="p-2">{employee.employeeCode}</td><td className="p-2">{employee.maskedIdentityReference}</td>
                          <td className="p-2">{formatVnd(employee.salaryAmount)}</td><td className="p-2">{formatVnd(employee.salaryAdvanceLimit)}</td>
                          <td className="p-2">{employeeStatusLabel(employee.employmentStatus)}</td><td className="p-2">{employee.active ? 'Yes' : 'No'}</td>
                        </tr>)}</tbody>
                      </table></div>
                      : <p>{data.status === 'FAILED' ? 'No employee rows were imported. Validation counts do not represent a partial import; the current roster was not replaced.' : 'This import is not completed. No successfully imported roster is available.'}</p>}
                    {data.rejections.length ? <div><h3 className="font-semibold">Recorded row rejections</h3><ul className="list-disc pl-5">
                      {data.rejections.slice(0, 25).map((rejection) => <li key={`${rejection.rowIndex}-${rejection.errorCode}`}>Row {rejection.rowIndex}: {importRejectionLabel(rejection.errorCode)}</li>)}
                    </ul>{data.rejections.length > 25 ? <p>Showing the first 25 of {data.rejections.length} rejected rows.</p> : null}</div>
                      : data.status === 'FAILED' ? <p>No recorded row rejection details are available.</p> : null}
                  </div> : null}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
