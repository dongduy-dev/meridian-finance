import { CheckCircle2, Landmark, ShieldCheck } from 'lucide-react'
import { useRef, useState } from 'react'
import { useForm, type FieldErrors } from 'react-hook-form'

import { EmptyState } from '@/components/common/EmptyState'
import { PageHeader } from '@/components/common/PageHeader'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import type { CustomerBankAccount } from '@/features/account/account-api'
import { useAddBankAccountMutation, useDeactivateBankAccountMutation, useMakePrimaryMutation, useOwnBankAccountsQuery, useOwnCustomerQuery } from '@/features/account/account-queries'
import { fieldDescriptionIds, focusAccountError } from '@/features/account/account-ui'
import { bankAccountFieldSchemas, validateWith } from '@/features/account/account-validation'
import { AccountErrorFeedback, AccountSuccessFeedback } from '@/features/account/components/AccountFeedback'
import { AccountFormField } from '@/features/account/components/AccountFormField'
import { AccountNavigation } from '@/features/account/components/AccountNavigation'
import { AccountReadinessCard } from '@/features/account/components/AccountReadinessCard'

interface AddBankAccountFormValues {
  bankCode: string
  bankNameSnapshot: string
  accountHolderName: string
  accountNumber: string
}

type Confirmation = { type: 'primary' | 'deactivate'; account: CustomerBankAccount }

const bankAccountStatusLabels: Record<string, string> = {
  ACTIVE: 'Active',
  DEACTIVATED: 'Inactive',
}

function accountStatusLabel(status: string) {
  return bankAccountStatusLabels[status] ?? 'Status unavailable'
}

function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)
}

function BankAccountRecord({
  account,
  activeAccountCount,
  onConfirm,
}: {
  account: CustomerBankAccount
  activeAccountCount: number
  onConfirm: (confirmation: Confirmation, trigger: HTMLButtonElement) => void
}) {
  const active = account.status === 'ACTIVE'
  const primaryDeactivationBlocked = active && account.primaryAccount && activeAccountCount > 1
  return (
    <article className="min-w-0 space-y-6 py-6 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <h3 className="type-section">{account.bankNameSnapshot}</h3>
            <p className="text-sm leading-5 text-muted-foreground">{account.bankCode}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="inline-flex items-center rounded-sm bg-muted px-3 py-1 text-sm leading-5 font-medium text-foreground">
              {accountStatusLabel(account.status)}
            </span>
            {account.primaryAccount ? (
              <span className="inline-flex items-center gap-2 rounded-sm bg-success-subtle px-3 py-1 text-sm leading-5 font-medium text-success">
                <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" /> Primary
              </span>
            ) : null}
          </div>
        </div>
      <div className="space-y-6">
        <p className="text-xl leading-7 font-semibold tabular-nums">{account.maskedAccountNumber}</p>
        <dl className="grid gap-6 sm:grid-cols-2">
          <div className="min-w-0"><dt className="text-sm leading-5 text-muted-foreground">Account holder</dt><dd className="mt-2 text-base leading-6">{account.accountHolderName}</dd></div>
          <div className="min-w-0"><dt className="text-sm leading-5 text-muted-foreground">Added</dt><dd className="mt-2 text-base leading-6">{formatDate(account.createdAt)}</dd></div>
        </dl>
        {primaryDeactivationBlocked ? (
          <p className="text-sm leading-5 text-muted-foreground">Make another active account primary before deactivating this account.</p>
        ) : null}
      </div>
      {active ? (
        <div className="flex flex-wrap gap-3">
          {!account.primaryAccount ? (
            <Button variant="secondary" size="sm" onClick={(event) => onConfirm({ type: 'primary', account }, event.currentTarget)}>Make primary</Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            disabled={primaryDeactivationBlocked}
            onClick={(event) => onConfirm({ type: 'deactivate', account }, event.currentTarget)}
          >
            Deactivate
          </Button>
        </div>
      ) : null}
    </article>
  )
}

export function BankAccountsPage() {
  const customerQuery = useOwnCustomerQuery()
  const accountsQuery = useOwnBankAccountsQuery()
  const addAccount = useAddBankAccountMutation()
  const makePrimary = useMakePrimaryMutation()
  const deactivate = useDeactivateBankAccountMutation()
  const [serverError, setServerError] = useState<unknown>()
  const [successMessage, setSuccessMessage] = useState<string>()
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const confirmationTrigger = useRef<HTMLButtonElement | null>(null)
  const {
    register,
    handleSubmit,
    reset,
    resetField,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<AddBankAccountFormValues>({
    defaultValues: { bankCode: '', bankNameSnapshot: '', accountHolderName: '', accountNumber: '' },
  })

  const onInvalid = (fieldErrors: FieldErrors<AddBankAccountFormValues>) => {
    const first = (['bankCode', 'bankNameSnapshot', 'accountHolderName', 'accountNumber'] as const)
      .find((field) => fieldErrors[field])
    if (first) setFocus(first)
  }

  const onAdd = handleSubmit(async (values) => {
    setServerError(undefined)
    setSuccessMessage(undefined)
    try {
      await addAccount.submit({
        bankCode: values.bankCode.trim(),
        bankNameSnapshot: values.bankNameSnapshot.trim(),
        accountHolderName: values.accountHolderName.trim(),
        accountNumber: values.accountNumber,
      })
      reset()
      setSuccessMessage('Bank account added. Only a masked account number will be shown from now on.')
    } catch (error) {
      setServerError(error)
      focusAccountError()
    } finally {
      resetField('accountNumber', { defaultValue: '' })
    }
  }, onInvalid)

  const runConfirmation = async () => {
    if (!confirmation) return
    setServerError(undefined)
    setSuccessMessage(undefined)
    try {
      if (confirmation.type === 'primary') {
        await makePrimary.mutateAsync(confirmation.account.customerBankAccountId)
        setSuccessMessage('Primary bank account updated.')
      } else {
        await deactivate.mutateAsync(confirmation.account.customerBankAccountId)
        setSuccessMessage('Bank account deactivated. It remains visible in your saved accounts as inactive.')
      }
    } catch (error) {
      setServerError(error)
      focusAccountError()
    } finally {
      setConfirmation(undefined)
    }
  }

  const accounts = accountsQuery.data ?? []
  const activeAccountCount = accounts.filter((account) => account.status === 'ACTIVE').length
  const confirmationPending = makePrimary.isPending || deactivate.isPending
  const openConfirmation = (nextConfirmation: Confirmation, trigger: HTMLButtonElement) => {
    confirmationTrigger.current = trigger
    setConfirmation(nextConfirmation)
  }
  const restoreConfirmationFocus = (event: Event) => {
    event.preventDefault()
    if (confirmationTrigger.current?.isConnected) {
      confirmationTrigger.current.focus({ preventScroll: true })
    } else {
      document.querySelector<HTMLElement>('#saved-accounts-heading')?.focus()
    }
    confirmationTrigger.current = null
  }

  return (
    <div className="min-w-0 space-y-[var(--section-transactional)]">
      <PageHeader
        eyebrow="Your account"
        title="Bank accounts"
        description="Manage your saved bank accounts and choose a primary account. Changes here do not change the account recorded on an existing contract."
      />
      <AccountNavigation />

      {customerQuery.isPending ? <Skeleton className="h-40 w-full" /> : null}
      {customerQuery.isError ? <AccountErrorFeedback error={customerQuery.error} title="Account status could not be loaded" /> : null}
      {customerQuery.data ? <AccountReadinessCard customer={customerQuery.data} presentation="workspace" /> : null}

      {serverError ? <AccountErrorFeedback error={serverError} title="Bank account update was not confirmed" /> : null}
      {successMessage ? <AccountSuccessFeedback title="Bank accounts updated" description={successMessage} /> : null}

      <div className="grid items-start gap-[var(--section-transactional)] xl:grid-cols-[minmax(0,1.2fr)_minmax(20rem,0.8fr)] xl:gap-[var(--grid-gap)]">
        <section aria-labelledby="saved-accounts-heading" className="min-w-0 space-y-6 [overflow-wrap:anywhere]">
          <div className="space-y-2">
            <h2 id="saved-accounts-heading" tabIndex={-1} className="type-section">Saved bank accounts</h2>
            <p className="text-sm leading-5 text-muted-foreground">For your security, only masked account numbers are shown.</p>
          </div>
          {accountsQuery.isPending ? (
            <div className="space-y-4" role="status" aria-label="Loading bank accounts">
              <Skeleton className="h-56 w-full" />
              <Skeleton className="h-56 w-full" />
            </div>
          ) : null}
          {accountsQuery.isError ? (
            <div className="space-y-4">
              <AccountErrorFeedback error={accountsQuery.error} title="Bank accounts could not be loaded" />
              <Button variant="secondary" onClick={() => void accountsQuery.refetch()}>Try again</Button>
            </div>
          ) : null}
          {accountsQuery.isSuccess && accounts.length === 0 ? (
            <EmptyState
              icon={Landmark}
              title="No bank accounts yet"
              description="Add a bank account and choose a primary account. This does not determine loan eligibility."
              action={<Button variant="secondary" asChild><a href="#add-bank-account">Add bank account</a></Button>}
            />
          ) : null}
          {accounts.length > 0 ? (
            <div className="divide-y divide-border border-y border-border">
              {accounts.map((account) => (
                <BankAccountRecord
                  key={account.customerBankAccountId}
                  account={account}
                  activeAccountCount={activeAccountCount}
                  onConfirm={openConfirmation}
                />
              ))}
            </div>
          ) : null}
        </section>

        <Card id="add-bank-account" className="max-w-[var(--width-flow)] border-0">
          <CardHeader>
            <CardTitle>Add bank account</CardTitle>
            <CardDescription>Enter the bank details exactly as they appear on your account.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-6" noValidate onSubmit={onAdd}>
              <AccountFormField htmlFor="bankCode" label="Bank code" required error={errors.bankCode?.message}>
                <Input id="bankCode" autoCapitalize="characters" aria-invalid={Boolean(errors.bankCode)} aria-describedby={fieldDescriptionIds('bankCode', false, Boolean(errors.bankCode))} {...register('bankCode', { validate: validateWith(bankAccountFieldSchemas.bankCode) })} />
              </AccountFormField>
              <AccountFormField htmlFor="bankNameSnapshot" label="Bank name" required error={errors.bankNameSnapshot?.message}>
                <Input id="bankNameSnapshot" aria-invalid={Boolean(errors.bankNameSnapshot)} aria-describedby={fieldDescriptionIds('bankNameSnapshot', false, Boolean(errors.bankNameSnapshot))} {...register('bankNameSnapshot', { validate: validateWith(bankAccountFieldSchemas.bankNameSnapshot) })} />
              </AccountFormField>
              <AccountFormField htmlFor="accountHolderName" label="Account holder name" required error={errors.accountHolderName?.message}>
                <Input id="accountHolderName" autoComplete="name" aria-invalid={Boolean(errors.accountHolderName)} aria-describedby={fieldDescriptionIds('accountHolderName', false, Boolean(errors.accountHolderName))} {...register('accountHolderName', { validate: validateWith(bankAccountFieldSchemas.accountHolderName) })} />
              </AccountFormField>
              <AccountFormField
                htmlFor="accountNumber"
                label="Account number"
                required
                description="Your full account number is used only to save the account. Afterward, Meridian shows only a masked number."
                error={errors.accountNumber?.message}
              >
                <Input id="accountNumber" autoComplete="off" spellCheck={false} aria-invalid={Boolean(errors.accountNumber)} aria-describedby={fieldDescriptionIds('accountNumber', true, Boolean(errors.accountNumber))} {...register('accountNumber', { validate: validateWith(bankAccountFieldSchemas.accountNumber) })} />
              </AccountFormField>
              <Button className="w-full" size="lg" type="submit" disabled={isSubmitting}>
                {isSubmitting ? <Spinner /> : <ShieldCheck aria-hidden="true" />}
                {isSubmitting ? 'Adding account…' : 'Add bank account'}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Dialog open={Boolean(confirmation)} onOpenChange={(open) => { if (!open && !confirmationPending) setConfirmation(undefined) }}>
        <DialogContent onCloseAutoFocus={restoreConfirmationFocus}>
          <DialogHeader>
            <DialogTitle>{confirmation?.type === 'primary' ? 'Make this the primary account?' : 'Deactivate this bank account?'}</DialogTitle>
            <DialogDescription>
              {confirmation?.type === 'primary'
                ? `Meridian will use ${confirmation.account.bankNameSnapshot} ${confirmation.account.maskedAccountNumber} as your primary account. Your other saved accounts will stay in the list.`
                : `Meridian will deactivate ${confirmation?.account.bankNameSnapshot ?? ''} ${confirmation?.account.maskedAccountNumber ?? ''}. It will remain visible as inactive.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="secondary" disabled={confirmationPending}>Cancel</Button></DialogClose>
            <Button
              variant={confirmation?.type === 'deactivate' ? 'destructive' : 'default'}
              disabled={confirmationPending}
              onClick={() => void runConfirmation()}
            >
              {confirmationPending ? <Spinner /> : null}
              {confirmationPending ? 'Updating…' : confirmation?.type === 'primary' ? 'Make primary' : 'Deactivate account'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
