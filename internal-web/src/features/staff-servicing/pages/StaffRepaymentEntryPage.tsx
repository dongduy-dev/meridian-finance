import { ConfirmationDialog, ConfirmationDialogCancel, ConfirmationDialogTitle, ConfirmationDialogDescription, ConfirmationDialogFooter } from '@/components/ui/confirmation-dialog'
import { operatorErrorMessage } from '@/lib/api/operator-error-message'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { RequestCorrelation } from '@/components/common/RequestCorrelation'
import { OperationStatusPanel, type OperationStatus } from '@/components/operations/OperationStatusPanel'
import { useOperationResultFocus } from '@/components/operations/useOperationResultFocus'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { hasPermission } from '@/features/auth/model/access-control'
import { useAuth } from '@/features/auth/model/auth-context'
import { uuidSchema } from '@/features/staff-applications/api/contracts'
import { QueryErrorPanel } from '@/features/staff-applications/components/QueryErrorPanel'
import { ApiError, NetworkError } from '@/lib/api'
import { formatDateOnly, formatVnd } from '@/lib/format/presentation'
import {
  decideOperationIdentity,
  digestOperationPayload,
  findUnresolvedOperation,
  removeUnresolvedOperation,
  saveUnresolvedOperation,
  type UnresolvedOperationType,
} from '@/lib/operation/unresolved-operation'
import type { RecordRepaymentResult, RepaymentSemanticPayload } from '../api/contracts'
import { loanAccountQuery, repaymentHistoryQuery, staffServicingKeys } from '../api/queries'
import { recordRepayment } from '../api/staff-servicing-api'
import { LoanAccountEvidence } from '../components/LoanAccountEvidence'
import { RepaymentHistoryPanel } from '../components/RepaymentHistoryPanel'
import { RepaymentOutcomePanel } from '../components/RepaymentOutcomePanel'
import { hasCoherentLoanAccount, serviceableAccountStatuses } from '../model/presentation'

const operationType: UnresolvedOperationType = 'REPAYMENT_RECORDING'
type OperationState = { status: OperationStatus; detail?: string; error?: Error }
type FormState = { externalPaymentReference: string; amount: string; paymentValueDate: string }
const emptyForm: FormState = { externalPaymentReference: '', amount: '', paymentValueDate: '' }

function canonicalPayload(loanApplicationId: string, form: FormState): RepaymentSemanticPayload | undefined {
  const amount = Number(form.amount)
  if (!form.externalPaymentReference.trim()
    || !/^[1-9]\d*$/.test(form.amount)
    || !Number.isSafeInteger(amount)
    || !form.paymentValueDate) return undefined
  return {
    loanApplicationId,
    externalPaymentReference: form.externalPaymentReference.trim().toUpperCase(),
    amount,
    paymentValueDate: form.paymentValueDate,
  }
}

function isUnknownOutcome(error: Error) {
  return !(error instanceof ApiError) || error.status >= 500
}

export function StaffRepaymentEntryPage() {
  const { manager, state } = useAuth()
  const queryClient = useQueryClient()
  const { loanApplicationId = '' } = useParams()
  const validId = uuidSchema.safeParse(loanApplicationId).success
  const canRead = state.status === 'authenticated' && hasPermission(state.actor, 'loan:read')
  const canRecord = state.status === 'authenticated' && hasPermission(state.actor, 'repayment:update')
  const [historyPage, setHistoryPage] = useState(0)
  const accountQuery = useQuery(loanAccountQuery(manager, loanApplicationId, canRead && validId))
  const historyQuery = useQuery(repaymentHistoryQuery(manager, loanApplicationId, historyPage, 20, canRead && validId))
  const [form, setForm] = useState<FormState>(emptyForm)
  const [formError, setFormError] = useState<string>()
  const [confirmation, setConfirmation] = useState<RepaymentSemanticPayload>()
  const [operation, setOperation] = useState<OperationState>({ status: 'DRAFT' })
  const requestResultFocus = useOperationResultFocus(operation.status, 'repayment-command-result')
  const [inMemoryUnknownPayload, setInMemoryUnknownPayload] = useState<RepaymentSemanticPayload>()
  const [result, setResult] = useState<RecordRepaymentResult>()
  const [confirmedRefreshFailed, setConfirmedRefreshFailed] = useState(false)
  const referenceRef = useRef<HTMLInputElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const dateRef = useRef<HTMLInputElement>(null)
  const account = accountQuery.data
  const unresolved = validId ? findUnresolvedOperation(operationType, loanApplicationId) : undefined
  const safeAccount = Boolean(account && hasCoherentLoanAccount(account))
  const authoritativeEvidenceLocked = !account
    || !safeAccount
    || accountQuery.isFetching
    || accountQuery.isRefetchError
    || operation.status === 'IN_FLIGHT'
    || operation.status === 'RECONCILING'
    || confirmedRefreshFailed
  const newRepaymentLocked = authoritativeEvidenceLocked
    || !account
    || !serviceableAccountStatuses.has(account.status)

  const refetchAuthoritativeReads = async () => {
    const [accountResult, historyResult] = await Promise.all([
      accountQuery.refetch({ throwOnError: true }),
      historyQuery.refetch({ throwOnError: true }),
    ])
    if (accountResult.isError || historyResult.isError) throw new NetworkError()
  }

  const invalidateQueue = async () => {
    await queryClient.invalidateQueries({ queryKey: staffServicingKeys.all, refetchType: 'none' })
  }

  const refreshAfterSuccess = async (confirmed: RecordRepaymentResult) => {
    setResult(confirmed)
    setOperation({ status: 'RECONCILING' })
    await invalidateQueue().catch(() => undefined)
    try {
      await refetchAuthoritativeReads()
      setConfirmedRefreshFailed(false)
      setOperation({
        status: 'RESOLVED',
        detail: confirmed.idempotentReplay
          ? 'The retry confirmed the previously recorded payment. The account details show the latest balance.'
          : 'Repayment was confirmed and the latest account, history, and servicing information is loaded.',
      })
    } catch (error) {
      setConfirmedRefreshFailed(true)
      setOperation({
        status: 'BLOCKED',
        error: error instanceof Error ? error : new NetworkError(),
        detail: 'Repayment confirmed; the latest account information is unavailable. Use Refresh, and do not record the payment again.',
      })
    }
  }

  const reconcileUnknown = async (commandError: Error) => {
    await Promise.allSettled([refetchAuthoritativeReads(), invalidateQueue()])
    setOperation({
      status: 'RESULT_UNKNOWN',
      error: commandError,
      detail: 'The account balance and history cannot confirm this payment. Retry this payment with the same reference, amount, and date. Do not record another payment.',
    })
  }

  const postCommand = async (
    payload: RepaymentSemanticPayload,
    requestId: string,
    payloadDigest: string,
    retrying: boolean,
  ) => {
    setOperation({ status: 'IN_FLIGHT' })
    try {
      const confirmed = await recordRepayment(manager, loanApplicationId, {
        requestId,
        externalPaymentReference: payload.externalPaymentReference,
        amount: payload.amount,
        paymentValueDate: payload.paymentValueDate,
      })
      removeUnresolvedOperation(operationType, loanApplicationId)
      setInMemoryUnknownPayload(undefined)
      setForm(emptyForm)
      await refreshAfterSuccess(confirmed)
    } catch (error) {
      const commandError = error instanceof Error ? error : new NetworkError()
      if (isUnknownOutcome(commandError)) {
        saveUnresolvedOperation({
          type: operationType,
          resource: loanApplicationId,
          operationId: requestId,
          payloadDigest,
          unresolvedAt: new Date().toISOString(),
        })
        setInMemoryUnknownPayload(payload)
        setOperation({
          status: 'RESULT_UNKNOWN',
          error: commandError,
          detail: retrying
            ? 'The payment is still unconfirmed. Retry it with the same reference, amount, and date.'
            : 'The repayment result is not confirmed. Meridian did not submit it again automatically; retry this payment with unchanged details.',
        })
        await reconcileUnknown(commandError)
        return
      }
      if (!(commandError instanceof ApiError)) return

      const idempotencyConflict = commandError.errorCode === 'IDEMPOTENCY_KEY_REUSED'
      if (!idempotencyConflict) {
        removeUnresolvedOperation(operationType, loanApplicationId)
        setInMemoryUnknownPayload(undefined)
      }
      if (commandError.errorCode === 'REPAYMENT_EXCEEDS_OUTSTANDING'
        || commandError.errorCode === 'REPAYMENT_NOT_ALLOWED'
        || commandError.errorCode === 'SYSTEM_STATE_CONFLICT') {
        await accountQuery.refetch().catch(() => undefined)
      }
      setOperation({
        status: 'BLOCKED',
        error: commandError,
        detail: idempotencyConflict
          ? 'The saved recovery action conflicts with recorded repayment evidence. Do not start a replacement action; operator resolution is required.'
          : operatorErrorMessage(commandError, 'The repayment was rejected. Entered financial evidence was not changed; review the reason before trying again.'),
      })
    }
  }

  const submitPayload = async (payload: RepaymentSemanticPayload) => {
    const payloadDigest = await digestOperationPayload(payload)
    const identity = decideOperationIdentity(operationType, loanApplicationId, payloadDigest)
    if (identity.kind === 'CONFLICT_WITH_UNRESOLVED') {
      setOperation({ status: 'BLOCKED', detail: 'The entered evidence does not match the unresolved repayment. Re-enter the same payment evidence; do not start a replacement action.' })
      return
    }
    await postCommand(payload, identity.operationId, payloadDigest, identity.kind === 'REUSE_EXISTING')
  }

  const validateForm = () => {
    if (!form.externalPaymentReference.trim()) {
      setFormError('Enter the external payment reference.')
      referenceRef.current?.focus()
      return undefined
    }
    if (!/^[1-9]\d*$/.test(form.amount) || !Number.isSafeInteger(Number(form.amount))) {
      setFormError('Enter a positive whole-VND amount.')
      amountRef.current?.focus()
      return undefined
    }
    if (!form.paymentValueDate) {
      setFormError('Enter the payment value date.')
      dateRef.current?.focus()
      return undefined
    }
    setFormError(undefined)
    return canonicalPayload(loanApplicationId, form)
  }

  const openConfirmation = () => {
    if (newRepaymentLocked || unresolved || !canRecord) return
    const payload = validateForm()
    if (payload) setConfirmation(payload)
  }

  const retryExactOperation = async () => {
    if (!unresolved || authoritativeEvidenceLocked) return
    const candidate = inMemoryUnknownPayload ?? validateForm()
    if (!candidate) return
    const digest = await digestOperationPayload(candidate)
    if (digest !== unresolved.payloadDigest) {
      setOperation({ status: 'BLOCKED', detail: 'The entered evidence does not match the unresolved repayment. Re-enter the same payment evidence; retry remains blocked until the details match.' })
      return
    }
    await postCommand(candidate, unresolved.operationId, digest, true)
  }

  const refreshOnly = async () => {
    try {
      await refetchAuthoritativeReads()
      if (confirmedRefreshFailed) {
        await invalidateQueue()
        setConfirmedRefreshFailed(false)
        setOperation({ status: 'RESOLVED', detail: 'The repayment remains confirmed and the latest account information is now loaded.' })
      }
    } catch {
      // TanStack Query retains safe cached evidence and exposes the refetch error.
    }
  }

  if (!validId) return <section className="mx-auto max-w-6xl space-y-5"><h1 data-route-heading tabIndex={-1} className="text-2xl font-semibold">Repayment workspace unavailable</h1><Alert variant="warning"><AlertTriangle /><AlertTitle>Invalid application identifier</AlertTitle><AlertDescription>This application link is invalid. Open the loan account from the servicing queue.</AlertDescription></Alert></section>
  if (!canRead) return <section className="mx-auto max-w-6xl space-y-5"><h1 data-route-heading tabIndex={-1} className="text-2xl font-semibold">Repayment workspace unavailable</h1><Alert variant="warning"><ShieldAlert /><AlertTitle>Loan account access required</AlertTitle><AlertDescription>You do not have access to view the loan account information required to record a repayment.</AlertDescription></Alert></section>
  if (accountQuery.isPending) return <section className="mx-auto max-w-6xl space-y-5"><h1 data-route-heading tabIndex={-1} className="text-2xl font-semibold">Loading repayment workspace</h1><div role="status" className="flex min-h-64 items-center justify-center gap-3 rounded-lg border bg-card"><Spinner /> Loading servicing information…</div></section>
  if (accountQuery.isError && !account) return <section className="mx-auto max-w-6xl space-y-5"><h1 data-route-heading tabIndex={-1} className="text-2xl font-semibold">Record repayment</h1><QueryErrorPanel error={accountQuery.error} resource="case" onRetry={() => void accountQuery.refetch()} /></section>
  if (!account) return null

  return <section className="mx-auto max-w-6xl space-y-6">
    <div className="flex flex-wrap gap-4"><Link className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline" to={`/staff/applications/${loanApplicationId}/loan-account`}>← Back to loan account</Link><Link className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline" to="/staff/work/servicing">Servicing queue</Link></div>
    <header className="rounded-lg border bg-card p-5 shadow-soft sm:p-6"><div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between"><div><p className="text-sm font-semibold text-muted-foreground">ORDINARY REPAYMENT</p><h1 data-route-heading tabIndex={-1} className="mt-1 text-2xl font-semibold sm:text-3xl">Record repayment</h1><p className="mt-2 text-muted-foreground">Account {account.accountNumber} · current outstanding {formatVnd(account.servicing.totalOutstanding)}</p></div><Button variant="outline" onClick={() => void refreshOnly()} disabled={accountQuery.isFetching || historyQuery.isFetching}><RefreshCw className={accountQuery.isFetching ? 'animate-spin' : undefined} />Refresh</Button></div></header>
    {accountQuery.isError ? <Alert variant="warning"><AlertTriangle /><AlertTitle>Latest account refresh unavailable</AlertTitle><AlertDescription>Previously loaded details are shown. Refresh successfully before recording or retrying a payment.</AlertDescription></Alert> : null}
    {!safeAccount ? <Alert variant="destructive"><AlertTriangle /><AlertTitle>Servicing evidence unavailable</AlertTitle><AlertDescription>Account details are incomplete or inconsistent. Refresh before recording a payment.</AlertDescription></Alert> : null}
    {!serviceableAccountStatuses.has(account.status) ? <Alert variant="information"><AlertTitle>Ordinary repayment unavailable</AlertTitle><AlertDescription>Ordinary repayment is unavailable for this account status.</AlertDescription></Alert> : null}
    <Card><CardHeader><CardTitle>Payment evidence</CardTitle><p className="text-sm text-muted-foreground">Repayments cover the oldest installment first, in the order of fee, interest, then principal. The allocation is shown after the payment is recorded.</p></CardHeader><CardContent className="space-y-5">{unresolved ? <Alert variant="warning"><AlertTriangle /><AlertTitle>Previous repayment result unknown</AlertTitle><AlertDescription>Meridian could not confirm the previous repayment. Do not record another payment. Re-enter the same payment details, then retry this payment.</AlertDescription></Alert> : null}<div className="grid gap-4 lg:grid-cols-3"><label className="grid gap-2 text-sm font-semibold">External payment reference<input ref={referenceRef} autoComplete="off" maxLength={100} className="h-11 min-w-0 rounded-md border bg-card px-3 font-normal" value={form.externalPaymentReference} onChange={(event) => setForm((value) => ({ ...value, externalPaymentReference: event.target.value }))} /></label><label className="grid gap-2 text-sm font-semibold">Amount (whole VND)<input ref={amountRef} inputMode="numeric" autoComplete="off" className="h-11 min-w-0 rounded-md border bg-card px-3 font-normal" value={form.amount} onChange={(event) => setForm((value) => ({ ...value, amount: event.target.value }))} /></label><label className="grid gap-2 text-sm font-semibold">Payment value date<input ref={dateRef} type="date" className="h-11 min-w-0 rounded-md border bg-card px-3 font-normal" value={form.paymentValueDate} onChange={(event) => setForm((value) => ({ ...value, paymentValueDate: event.target.value }))} /></label></div>{formError ? <p role="alert" className="font-semibold text-danger">{formError}</p> : null}{unresolved ? <Button disabled={authoritativeEvidenceLocked || !canRecord} onClick={() => void retryExactOperation()}>Retry this payment</Button> : <Button id="confirm-repayment-trigger" disabled={newRepaymentLocked || !canRecord} onClick={openConfirmation}>Review repayment</Button>}{operation.status !== 'DRAFT' ? <OperationStatusPanel status={operation.status} headingId="repayment-command-result" headingLabel={`Repayment result for account ${account.accountNumber}`} /> : null}{operation.detail ? <p aria-live="polite" className="text-sm font-medium">{operation.detail}</p> : null}{operation.error instanceof ApiError && operation.error.requestId ? <RequestCorrelation requestId={operation.error.requestId} /> : null}{confirmedRefreshFailed && result ? <Alert variant="success"><CheckCircle2 /><AlertTitle>Payment recorded; refresh needed</AlertTitle><AlertDescription>{formatVnd(result.receivedAmount)} was confirmed for {formatDateOnly(result.paymentValueDate)}. The latest account information is still unavailable; use Refresh and do not record the payment again.</AlertDescription></Alert> : null}</CardContent></Card>
    {result ? <RepaymentOutcomePanel result={result} /> : null}
    <LoanAccountEvidence account={account} />
    <RepaymentHistoryPanel data={historyQuery.data} pending={historyQuery.isPending} error={historyQuery.error} fetching={historyQuery.isFetching} onRetry={() => void historyQuery.refetch()} onPage={setHistoryPage} />
    {confirmation ? <ConfirmationDialog onDismiss={() => { setConfirmation(undefined); setTimeout(() => document.getElementById('confirm-repayment-trigger')?.focus({ preventScroll: true }), 0) }} className="max-w-xl"><ConfirmationDialogTitle className="text-xl font-semibold">Confirm repayment record</ConfirmationDialogTitle><ConfirmationDialogDescription className="text-sm text-muted-foreground">Record the received payment for this loan account. The result shows its allocation and remaining balances.</ConfirmationDialogDescription><dl className="grid gap-3 sm:grid-cols-2"><div><dt className="text-xs font-semibold uppercase text-muted-foreground">Account</dt><dd className="font-semibold">{account.accountNumber}</dd></div><div><dt className="text-xs font-semibold uppercase text-muted-foreground">Amount</dt><dd className="font-semibold">{formatVnd(confirmation.amount)}</dd></div><div><dt className="text-xs font-semibold uppercase text-muted-foreground">Payment value date</dt><dd className="font-semibold">{formatDateOnly(confirmation.paymentValueDate)}</dd></div><div><dt className="text-xs font-semibold uppercase text-muted-foreground">Current outstanding</dt><dd className="font-semibold">{formatVnd(account.servicing.totalOutstanding)}</dd></div></dl><p className="text-sm text-muted-foreground">Keep the payment reference confidential. It is not shown in this confirmation.</p><ConfirmationDialogFooter><ConfirmationDialogCancel asChild><Button variant="outline">Cancel</Button></ConfirmationDialogCancel><Button autoFocus disabled={newRepaymentLocked} onClick={() => { const submitted = confirmation; requestResultFocus(); setConfirmation(undefined); void submitPayload(submitted) }}>Record repayment</Button></ConfirmationDialogFooter></ConfirmationDialog> : null}
  </section>
}
