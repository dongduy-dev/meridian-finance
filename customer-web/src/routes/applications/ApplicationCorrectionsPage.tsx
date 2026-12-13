import { AlertCircle, ArrowLeft, Ban, CheckCircle2, FileCheck2, Info } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'

import { EmptyState } from '@/components/common/EmptyState'
import { QueryErrorFeedback } from '@/components/common/QueryErrorFeedback'
import { FocusedFlowLayout } from '@/components/layout/FocusedFlowLayout'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { StaffAssistedApplicationNotice } from '@/features/applications/components/StaffAssistedApplicationNotice'
import {
  useCancelOwnApplicationMutation,
  useOwnApplicationQuery,
  useOwnApplicationsQuery,
  applicationKeys,
} from '@/features/applications/application-queries'
import { CorrectionTaskCard } from '@/features/corrections/components/CorrectionTaskCard'
import { correctionErrorMessage } from '@/features/corrections/correction-presentation'
import {
  correctionKeys,
  useCorrectionTasksQuery,
  useResubmitCorrectionMutation,
} from '@/features/corrections/correction-queries'
import { documentKeys, useDocumentChecklistQuery } from '@/features/documents/document-queries'
import { ApiError } from '@/lib/api'
import { useOperationIdentity } from '@/lib/ids/use-operation-identity'

export function ApplicationCorrectionsPage() {
  const { loanApplicationId } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const detailQuery = useOwnApplicationQuery(loanApplicationId)
  const indexQuery = useOwnApplicationsQuery()
  const isDigital = detailQuery.data?.originationChannel === 'CUSTOMER_DIGITAL'
  const isStaffAssisted = detailQuery.data?.originationChannel === 'STAFF_ASSISTED'
  const validatedDigitalContext = Boolean(loanApplicationId) && isDigital
    && detailQuery.isSuccess && detailQuery.fetchStatus === 'idle'
  const tasksQuery = useCorrectionTasksQuery(loanApplicationId, validatedDigitalContext)
  const checklistQuery = useDocumentChecklistQuery(loanApplicationId, validatedDigitalContext)
  const resubmission = useResubmitCorrectionMutation()
  const cancellation = useCancelOwnApplicationMutation()
  const resubmissionOperation = useOperationIdentity()
  const cancellationOperation = useOperationIdentity()
  const [resubmissionError, setResubmissionError] = useState<unknown>()
  const [cancellationError, setCancellationError] = useState<unknown>()
  const cancellationTrigger = useRef<HTMLButtonElement>(null)

  const indexedApplication = indexQuery.data?.find(
    (application) => application.loanApplicationId === loanApplicationId,
  )
  const allTasksCompleted = Boolean(
    tasksQuery.data?.length && tasksQuery.data.every((task) => task.status === 'COMPLETED'),
  )
  const taskActionsAllowed = validatedDigitalContext
    && tasksQuery.isSuccess && tasksQuery.fetchStatus === 'idle'
    && checklistQuery.isSuccess && checklistQuery.fetchStatus === 'idle'
  const canTaskAct = () => taskActionsAllowed && [
    { key: applicationKeys.detail(loanApplicationId!), data: detailQuery.data },
    { key: correctionKeys.tasks(loanApplicationId!), data: tasksQuery.data },
    { key: documentKeys.checklist(loanApplicationId!), data: checklistQuery.data },
  ].every(({ key, data }) => {
    const current = queryClient.getQueryState(key)
    return current?.status === 'success' && current.fetchStatus === 'idle' && current.data === data
  })
  const resubmissionAllowed = validatedDigitalContext
    && indexQuery.isSuccess && indexQuery.fetchStatus === 'idle'
    && tasksQuery.isSuccess && tasksQuery.fetchStatus === 'idle'
  const canResubmit = resubmissionAllowed && allTasksCompleted
    && indexedApplication?.requiredAction === 'COMPLETE_CORRECTIONS'
  const canResubmitNow = () => canResubmit && [
    { key: applicationKeys.detail(loanApplicationId!), data: detailQuery.data },
    { key: applicationKeys.index(), data: indexQuery.data },
    { key: correctionKeys.tasks(loanApplicationId!), data: tasksQuery.data },
  ].every(({ key, data }) => {
    const current = queryClient.getQueryState(key)
    return current?.status === 'success' && current.fetchStatus === 'idle' && current.data === data
  })
  const canCancel = validatedDigitalContext && detailQuery.data?.status === 'RETURNED_FOR_REVISION'
    && ['SALARY_ADVANCE', 'UNSECURED_CONSUMER_LOAN'].includes(detailQuery.data.productCode)
  const canCancelNow = () => {
    const current = queryClient.getQueryState(applicationKeys.detail(loanApplicationId ?? ''))
    return canCancel && current?.status === 'success' && current.fetchStatus === 'idle'
      && current.data === detailQuery.data
  }

  const refreshAuthoritative = async () => {
    const detail = await detailQuery.refetch()
    if (!detail.isSuccess || detail.fetchStatus !== 'idle' || detail.data.originationChannel !== 'CUSTOMER_DIGITAL') return
    await Promise.all([
      indexQuery.refetch(),
      tasksQuery.refetch(),
      checklistQuery.refetch(),
    ])
  }

  const resubmit = async () => {
    if (!loanApplicationId || resubmission.isPending || !canResubmitNow()) return
    setResubmissionError(undefined)
    try {
      const result = await resubmission.resubmit({
        loanApplicationId,
        resubmissionRequestId: resubmissionOperation.begin(),
      })
      resubmissionOperation.reset()
      navigate(`/applications/${loanApplicationId}`, {
        state: { workflowResult: { kind: 'resubmitted', status: result.loanApplicationStatus } },
      })
    } catch (error) {
      setResubmissionError(error)
      if (error instanceof ApiError) {
        resubmissionOperation.reset()
        await refreshAuthoritative()
      }
    }
  }

  const cancel = async () => {
    if (!loanApplicationId || cancellation.isPending || !canCancelNow()) return
    setCancellationError(undefined)
    try {
      const result = await cancellation.cancel({
        loanApplicationId,
        requestId: cancellationOperation.begin(),
      })
      cancellationOperation.reset()
      await queryClient.invalidateQueries({ queryKey: correctionKeys.tasks(loanApplicationId) })
      navigate(`/applications/${loanApplicationId}`, {
        state: { workflowResult: { kind: 'cancelled', status: result.resultingStatus } },
      })
    } catch (error) {
      setCancellationError(error)
      if (error instanceof ApiError) {
        cancellationOperation.reset()
        await refreshAuthoritative()
      }
    }
  }

  const notFound = detailQuery.error instanceof ApiError && detailQuery.error.status === 404

  if (!isDigital && !notFound) {
    return (
      <FocusedFlowLayout eyebrow="Requested changes" title="Requested changes" description={detailQuery.data ? `Application ${detailQuery.data.applicationNumber}` : 'Review your application status.'} backAction={<Button variant="secondary" asChild><Link to={loanApplicationId ? `/applications/${loanApplicationId}` : '/applications'}><ArrowLeft aria-hidden="true" />Back to application</Link></Button>}>
        {detailQuery.isPending ? <Skeleton className="h-32" role="status" aria-label="Loading application details" /> : null}
        {detailQuery.isError ? <QueryErrorFeedback error={detailQuery.error} title="Application details could not be loaded" onRetry={() => void detailQuery.refetch()} /> : null}
        {isStaffAssisted ? <StaffAssistedApplicationNotice>Requested updates for this application are coordinated through Meridian staff. Contact your Loan Officer if you need help with the next step.</StaffAssistedApplicationNotice> : null}
      </FocusedFlowLayout>
    )
  }

  return (
    <FocusedFlowLayout
      eyebrow="Requested changes"
      title={notFound ? 'Requested changes unavailable' : 'Update your application'}
      description={notFound
        ? 'These requested changes could not be found or are not available to you.'
        : `Review and complete the requested changes${detailQuery.data ? ` for application ${detailQuery.data.applicationNumber}` : ''}.`}
      backAction={<Button variant="secondary" asChild><Link to={loanApplicationId ? `/applications/${loanApplicationId}` : '/applications'}><ArrowLeft aria-hidden="true" />Back to application</Link></Button>}
      continueAction={canResubmit ? (
        <Button disabled={resubmission.isPending} onClick={() => void resubmit()}>
          {resubmission.isPending ? 'Submitting…' : 'Submit updates'}
        </Button>
      ) : undefined}
    >
      <div className="min-w-0 space-y-[var(--section-transactional)] [overflow-wrap:anywhere]">
        {notFound ? (
          <EmptyState icon={Info} title="Requested changes unavailable" description="Return to your application list and choose an available application." action={<Button asChild><Link to="/applications">Applications</Link></Button>} />
        ) : null}
        {!notFound && (detailQuery.isPending || indexQuery.isPending || tasksQuery.isPending || checklistQuery.isPending) ? (
          <div className="space-y-4" role="status" aria-label="Loading requested changes"><Skeleton className="h-32" /><Skeleton className="h-80" /></div>
        ) : null}
        {!notFound && detailQuery.isError ? <QueryErrorFeedback error={detailQuery.error} title="Application details could not be loaded" onRetry={() => void detailQuery.refetch()} /> : null}
        {!notFound && indexQuery.isError ? <QueryErrorFeedback error={indexQuery.error} title="Next step could not be loaded" onRetry={() => void indexQuery.refetch()} /> : null}
        {!notFound && tasksQuery.isError ? <QueryErrorFeedback error={tasksQuery.error} title="Requested changes could not be loaded" onRetry={() => void refreshAuthoritative()} /> : null}
        {!notFound && checklistQuery.isError ? <QueryErrorFeedback error={checklistQuery.error} title="Required documents could not be loaded" onRetry={() => void refreshAuthoritative()} /> : null}

        {resubmissionError ? (
          <MutationFailure title="Updates submission was not confirmed" error={resubmissionError} fallback="We could not confirm the result. Check your application status before submitting your updates again." />
        ) : null}

        {tasksQuery.data?.length ? (
          <section aria-labelledby="customer-correction-tasks" className="space-y-8">
            <div className="space-y-2"><h2 id="customer-correction-tasks" className="type-section">What you need to update</h2><p className="text-sm leading-5 text-muted-foreground">Review each requested change. Upload any required documents and mark each change as complete before submitting your updates.</p></div>
            {tasksQuery.data.map((task) => (
              <CorrectionTaskCard
                key={task.correctionTaskId}
                loanApplicationId={loanApplicationId!}
                task={task}
                checklistItem={checklistQuery.data?.items.find((item) => item.checklistItemId === task.checklistItemId)}
                actionsAllowed={taskActionsAllowed}
                canAct={canTaskAct}
                checklistReady={checklistQuery.isSuccess && checklistQuery.fetchStatus === 'idle'}
                onRefreshAuthoritative={refreshAuthoritative}
              />
            ))}
          </section>
        ) : null}

        {tasksQuery.isSuccess && tasksQuery.data?.length === 0 ? (
          <EmptyState icon={FileCheck2} title="No requested changes" description="There are no changes for you to complete right now." />
        ) : null}

        {resubmissionAllowed && allTasksCompleted && indexedApplication?.requiredAction !== 'COMPLETE_CORRECTIONS' ? (
          <Alert variant="success"><CheckCircle2 aria-hidden="true" /><AlertTitle>All requested changes are complete</AlertTitle><AlertDescription>There is nothing else you need to do right now.</AlertDescription></Alert>
        ) : null}

        {canResubmit ? (
          <Alert><Info aria-hidden="true" /><AlertTitle>Ready to submit updates</AlertTitle><AlertDescription>All requested changes are complete. Submit your updates to continue the application.</AlertDescription></Alert>
        ) : null}

        {canCancel ? (
          <section aria-labelledby="cancel-application-heading" className="space-y-6 border-t border-border pt-6">
            <div className="space-y-2"><h2 id="cancel-application-heading" className="type-section">Cancel this application</h2><p className="text-sm leading-5 text-muted-foreground">You can cancel this application while it is waiting for your updates.</p></div>
            <Dialog>
              <DialogTrigger asChild ref={cancellationTrigger}><Button variant="destructive"><Ban aria-hidden="true" />Cancel application</Button></DialogTrigger>
              <DialogContent onCloseAutoFocus={(event) => {
                if (!cancellationTrigger.current?.isConnected) return
                event.preventDefault()
                cancellationTrigger.current.focus({ preventScroll: true })
              }}>
                <DialogHeader><DialogTitle>Cancel this application?</DialogTitle><DialogDescription>This application will be cancelled and you will not be able to submit these updates.</DialogDescription></DialogHeader>
                {cancellationError ? <MutationFailure title="Cancellation was not confirmed" error={cancellationError} fallback="We could not confirm the result. Check your application status before trying to cancel again." /> : null}
                <DialogFooter>
                  <DialogClose asChild><Button variant="secondary" disabled={cancellation.isPending}>Keep application</Button></DialogClose>
                  <Button variant="destructive" disabled={cancellation.isPending} onClick={() => void cancel()}>{cancellation.isPending ? 'Cancelling…' : 'Cancel application'}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </section>
        ) : null}
      </div>
    </FocusedFlowLayout>
  )
}

function MutationFailure({ title, error, fallback }: { title: string; error: unknown; fallback: string }) {
  return (
    <Alert variant="destructive" aria-live="polite">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>{correctionErrorMessage(error, fallback)}</p>
        {error instanceof ApiError && error.requestId ? <p className="break-all text-xs">Support reference: {error.requestId}</p> : null}
      </AlertDescription>
    </Alert>
  )
}
