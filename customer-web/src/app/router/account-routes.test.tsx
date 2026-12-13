import { queryClient } from '@/app/providers/query-client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppProviders } from '@/app/providers/AppProviders'
import { AuthSessionManager } from '@/features/auth/auth-session'
import type { Customer, CustomerBankAccount } from '@/features/account/account-api'
import { accountKeys } from '@/features/account/account-queries'
import { ApiError } from '@/lib/api'
import { createAuthApiMock, createTestAuthManager } from '@/test/auth'

import { createTestRouter } from './router'

const incompleteCustomer = {
  customerId: '22222222-2222-4222-8222-222222222222',
  customerNumber: 'CUS-000000001',
  status: 'ACTIVE',
  verificationStatus: 'UNVERIFIED',
  profileCompletionStatus: 'INCOMPLETE',
  primaryActiveBankAccountPresent: false,
  profile: null,
}

const completeCustomer = {
  ...incompleteCustomer,
  profileCompletionStatus: 'COMPLETE',
  profile: {
    fullName: 'Customer Demo',
    phoneNumber: '0901234567',
    residentialAddress: '1 Meridian Street',
    employmentStatus: 'SALARIED',
    employerName: 'Meridian Partner Co',
    termsConsentAccepted: true,
    dataProcessingConsentAccepted: true,
  },
}

const firstAccount = {
  customerBankAccountId: '33333333-3333-4333-8333-333333333333',
  bankCode: 'ONE',
  bankNameSnapshot: 'Bank One',
  accountHolderName: 'Customer Demo',
  maskedAccountNumber: '****1111',
  accountNumberLastFour: '1111',
  status: 'ACTIVE',
  primaryAccount: true,
  createdAt: '2026-08-30T08:00:00',
  updatedAt: '2026-08-30T08:00:00',
  deactivatedAt: null,
}

const secondAccount = {
  ...firstAccount,
  customerBankAccountId: '44444444-4444-4444-8444-444444444444',
  bankCode: 'TWO',
  bankNameSnapshot: 'Bank Two',
  maskedAccountNumber: '****2222',
  accountNumberLastFour: '2222',
  primaryAccount: false,
}

function response(body: unknown, status = 200, headers?: HeadersInit) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function errorResponse(errorCode: string, message: string, status = 409) {
  return response(
    {
      timestamp: '2026-08-30T08:00:00Z',
      status,
      errorCode,
      message,
      path: '/api/v1/customers/me',
    },
    status,
    { 'X-Request-ID': '55555555-5555-4555-8555-555555555555' },
  )
}

function createAuthApiMockForProfile() {
  const api = createAuthApiMock()
  vi.mocked(api.refresh).mockResolvedValue({
    tokenType: 'Bearer', accessToken: 'customer-access-token', expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    userId: '11111111-1111-4111-8111-111111111111', email: 'customer@example.com', userType: 'CUSTOMER',
    customerId: incompleteCustomer.customerId, roles: ['CUSTOMER'], permissions: ['customer:read:own', 'customer:profile:write:own'],
  })
  return api
}

function renderRoute(path: string, fetchImplementation: typeof fetch) {
  vi.stubGlobal('fetch', fetchImplementation)
  const router = createTestRouter([path])
  render(<AppProviders router={router} authManager={createTestAuthManager(createAuthApiMockForProfile())} />)
  return router
}

function renderUncertainCorrection() {
  const reads: ((result: Response) => void)[] = []
  let commands = 0
  renderRoute('/account/profile', async (input, init) => {
    if (String(input).endsWith('/customers/me/identity-reference') && init?.method === 'PUT') {
      commands++
      return errorResponse('SERVICE_UNAVAILABLE', 'Correction outcome unavailable.', 503)
    }
    if (String(input).endsWith('/customers/me')) {
      return new Promise<Response>(resolve => { reads.push(resolve) })
    }
    throw new Error(`Unexpected request: ${String(input)}`)
  })
  return { reads, commands: () => commands }
}

afterEach(() => {
  cleanup()
  queryClient.clear()
  vi.unstubAllGlobals()
})

describe('Customer account routes and profile', () => {
  it('protects account routes and preserves the intended destination', async () => {
    const api = createAuthApiMock()
    vi.mocked(api.refresh).mockRejectedValue(
      new ApiError({ status: 401, errorCode: 'INVALID_REFRESH_TOKEN', message: 'Invalid refresh token.' }),
    )
    const manager = new AuthSessionManager(api, vi.fn())
    const router = createTestRouter(['/account/bank-accounts'])
    render(<AppProviders router={router} authManager={manager} />)

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.state).toEqual({ from: '/account/bank-accounts' })
  })

  it('redirects /account to Profile and submits identity reference only for initial completion', async () => {
    const user = userEvent.setup()
    let profile: Customer = incompleteCustomer
    let updateBody: Record<string, unknown> | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/customers/me/profile') && init?.method === 'PUT') {
        updateBody = JSON.parse(String(init.body)) as Record<string, unknown>
        profile = { ...completeCustomer }
        return response(profile)
      }
      if (url.endsWith('/customers/me')) return response(profile)
      throw new Error(`Unexpected request: ${url}`)
    })
    const router = renderRoute('/account', fetchMock)

    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeVisible()
    await waitFor(() => expect(router.state.location.pathname).toBe('/account/profile'))
    expect(await screen.findByLabelText(/Identity reference/)).toBeVisible()

    await user.type(screen.getByLabelText(/Full name/), 'Customer Demo')
    await user.type(screen.getByLabelText(/Phone number/), '0901234567')
    await user.type(screen.getByLabelText(/Identity reference/), 'IDREF-SENSITIVE-001')
    await user.type(screen.getByLabelText(/Residential address/), '1 Meridian Street')
    await user.type(screen.getByLabelText(/Employment status/), 'SALARIED')
    await user.click(screen.getByLabelText('I accept the Meridian terms.'))
    await user.click(screen.getByLabelText('I consent to the processing of my data for this account.'))
    await user.click(screen.getByRole('button', { name: 'Save profile' }))

    expect(await screen.findByText('Identity reference: On file')).toBeVisible()
    expect(screen.queryByLabelText(/Identity reference/)).not.toBeInTheDocument()
    expect(screen.queryByText('IDREF-SENSITIVE-001')).not.toBeInTheDocument()
    expect(updateBody).toMatchObject({ identityReference: 'IDREF-SENSITIVE-001' })
    expect(updateBody).not.toHaveProperty('customerId')
    expect(screen.getByText('Your required profile details are on file.')).toBeVisible()
    expect(JSON.stringify(queryClient.getMutationCache().getAll().map((mutation) => mutation.state)))
      .not.toContain('IDREF-SENSITIVE-001')
  })

  it.each(['UNVERIFIED', 'REJECTED'])('deliberately corrects a %s profile without caching the reference', async (verificationStatus) => {
    const user = userEvent.setup()
    let profile = { ...completeCustomer, verificationStatus }
    let updateBody: unknown
    renderRoute('/account/profile', async (input, init) => {
      if (String(input).endsWith('/customers/me/identity-reference')) {
        updateBody = JSON.parse(String(init?.body))
        profile = { ...profile, verificationStatus: 'UNVERIFIED' }
        return response(profile)
      }
      return response(profile)
    })
    await user.click(await screen.findByRole('button', { name: 'Correct identity reference' }))
    await user.type(screen.getByLabelText('Replacement identity reference'), 'FICTIONAL-CORRECTED-REFERENCE')
    await user.click(screen.getByRole('button', { name: 'Confirm correction' }))
    expect(await screen.findByText('Identity reference corrected. Identity verification is still required.')).toBeVisible()
    expect(updateBody).toEqual({ identityReference: 'FICTIONAL-CORRECTED-REFERENCE' })
    expect(screen.queryByLabelText('Replacement identity reference')).not.toBeInTheDocument()
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map(q => q.state))).not.toContain('FICTIONAL-CORRECTED-REFERENCE')
    expect(JSON.stringify(queryClient.getMutationCache().getAll().map(m => m.state))).not.toContain('FICTIONAL-CORRECTED-REFERENCE')
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('FICTIONAL-CORRECTED-REFERENCE')
  })

  it.each(['success', 'failure'])('preserves uncertain correction recovery across background %s and failed explicit refresh', async background => {
    const user = userEvent.setup()
    const f = renderUncertainCorrection()
    await waitFor(() => expect(f.reads).toHaveLength(1))
    await act(async () => { f.reads[0]!(response(completeCustomer)) })
    await user.click(await screen.findByRole('button', { name: 'Correct identity reference' }))
    const reference = screen.getByLabelText('Replacement identity reference')
    const form = reference.closest('form')!
    await user.type(reference, 'FICTIONAL-UNCERTAIN-REFERENCE')
    await user.click(screen.getByRole('button', { name: 'Confirm correction' }))

    await waitFor(() => expect(f.reads).toHaveLength(2))
    expect(queryClient.getQueryState(accountKeys.customer())?.fetchStatus).toBe('fetching')
    const warning = screen.getByText('Correction was not confirmed. Refresh your profile before entering another correction.')
    expect(warning).toBeVisible()
    expect(screen.getByLabelText('Replacement identity reference')).toBe(reference)
    expect(reference).toBeDisabled()
    expect(reference).toHaveValue('')
    fireEvent.submit(form)
    expect(f.commands()).toBe(1)

    await act(async () => { f.reads[1]!(background === 'success'
      ? response(completeCustomer) : errorResponse('FORBIDDEN', 'Profile read unavailable.', 403)) })
    const refresh = screen.getByRole('button', { name: 'Refresh profile' })
    await waitFor(() => expect(refresh).toBeEnabled())
    expect(warning).toBeVisible()
    expect(reference).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Confirm correction' })).toBeDisabled()
    fireEvent.submit(form)
    expect(f.commands()).toBe(1)

    await user.click(refresh)
    await waitFor(() => expect(f.reads).toHaveLength(3))
    expect(warning).toBeVisible()
    expect(reference).toBeDisabled()
    await act(async () => { f.reads[2]!(errorResponse('FORBIDDEN', 'Profile read unavailable.', 403)) })
    await screen.findByText('Profile could not be loaded')
    expect(queryClient.getQueryState(accountKeys.customer())?.status).toBe('error')
    expect(screen.getByLabelText('Replacement identity reference')).toBe(reference)
    expect(warning).toBeVisible()
    expect(screen.getByText('Identity reference correction was not confirmed')).toBeVisible()
    expect(reference).toBeDisabled()
    fireEvent.submit(form)
    expect(f.commands()).toBe(1)

    await user.click(screen.getByRole('button', { name: 'Refresh profile' }))
    await waitFor(() => expect(f.reads).toHaveLength(4))
    expect(warning).toBeVisible()
    expect(reference).toBeDisabled()
    await act(async () => { f.reads[3]!(response(completeCustomer)) })
    await waitFor(() => expect(reference).toBeEnabled())
    expect(queryClient.getQueryState(accountKeys.customer())).toMatchObject({ status: 'success', fetchStatus: 'idle', isInvalidated: false })
    expect(screen.queryByRole('button', { name: 'Refresh profile' })).not.toBeInTheDocument()
    expect(screen.queryByText('Identity reference correction was not confirmed')).not.toBeInTheDocument()
    expect(warning).not.toBeInTheDocument()
    expect(f.commands()).toBe(1)
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map(q => q.state))).not.toContain('FICTIONAL-UNCERTAIN-REFERENCE')

    await user.type(reference, 'FICTIONAL-DELIBERATE-NEW-CORRECTION')
    await user.click(screen.getByRole('button', { name: 'Confirm correction' }))
    await waitFor(() => expect(f.commands()).toBe(2))
    await waitFor(() => expect(f.reads).toHaveLength(5))
    await act(async () => { f.reads[4]!(response(completeCustomer)) })
  })

  it.each([
    { status: 'INACTIVE' },
    { profileCompletionStatus: 'INCOMPLETE' },
    { verificationStatus: 'VERIFIED' },
    { verificationStatus: 'PENDING' },
  ])('removes correction after explicit reconciliation returns ineligible Customer facts: %j', async facts => {
    const user = userEvent.setup()
    const f = renderUncertainCorrection()
    await waitFor(() => expect(f.reads).toHaveLength(1))
    await act(async () => { f.reads[0]!(response(completeCustomer)) })
    await user.click(await screen.findByRole('button', { name: 'Correct identity reference' }))
    await user.type(screen.getByLabelText('Replacement identity reference'), 'FICTIONAL-UNCERTAIN-REFERENCE')
    await user.click(screen.getByRole('button', { name: 'Confirm correction' }))
    await waitFor(() => expect(f.reads).toHaveLength(2))
    await act(async () => { f.reads[1]!(response(completeCustomer)) })
    const refresh = screen.getByRole('button', { name: 'Refresh profile' })
    await waitFor(() => expect(refresh).toBeEnabled())
    await user.click(refresh)
    await waitFor(() => expect(f.reads).toHaveLength(3))
    await act(async () => { f.reads[2]!(response({ ...completeCustomer, ...facts })) })
    await waitFor(() => expect(screen.queryByLabelText('Replacement identity reference')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Correct identity reference' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refresh profile' })).not.toBeInTheDocument()
    expect(f.commands()).toBe(1)
  })

  it('guards correction dispatch against live Customer revalidation before React rerenders', async () => {
    const user = userEvent.setup()
    const f = renderUncertainCorrection()
    await waitFor(() => expect(f.reads).toHaveLength(1))
    await act(async () => { f.reads[0]!(response(completeCustomer)) })
    await user.click(await screen.findByRole('button', { name: 'Correct identity reference' }))
    const reference = screen.getByLabelText('Replacement identity reference')
    await user.type(reference, 'FICTIONAL-GUARDED-REFERENCE')
    let refresh!: Promise<void>
    await act(async () => {
      refresh = queryClient.invalidateQueries({ queryKey: accountKeys.customer() })
      fireEvent.submit(reference.closest('form')!)
      expect(f.commands()).toBe(0)
    })
    expect(screen.getByLabelText('Replacement identity reference')).toBe(reference)
    await act(async () => { f.reads[1]!(response(completeCustomer)); await refresh })
    expect(reference).toHaveValue('FICTIONAL-GUARDED-REFERENCE')
    expect(f.commands()).toBe(0)
  })

  it('keeps a verified profile locked', async () => {
    const user = userEvent.setup()
    let updateBody: Record<string, unknown> | undefined
    const verified = { ...completeCustomer, verificationStatus: 'VERIFIED' }
    renderRoute('/account/profile', async (input, init) => {
      if (String(input).endsWith('/customers/me/profile') && init?.method === 'PUT') {
        updateBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return response({ ...verified, profile: { ...verified.profile, ...updateBody } })
      }
      return response(verified)
    })
    await screen.findByText('Identity reference: On file')
    const fullName = screen.getByLabelText(/Full name/)
    expect(fullName).toHaveAttribute('readonly')
    expect(fullName).toHaveValue('Customer Demo')
    expect(screen.queryByRole('button', { name: 'Correct identity reference' })).not.toBeInTheDocument()
    for (const [label, value] of [
      [/Phone number/, '0911111111'], [/Residential address/, 'Changed address'],
      [/Employment status/, 'SELF_EMPLOYED'], [/Employer name/, 'Changed employer'],
    ] as const) {
      const field = screen.getByLabelText(label)
      expect(field).not.toHaveAttribute('readonly')
      await user.clear(field)
      await user.type(field, value)
    }
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    expect(await screen.findByText('Profile saved')).toBeVisible()
    expect(updateBody).toEqual({ phoneNumber: '0911111111', residentialAddress: 'Changed address',
      employmentStatus: 'SELF_EMPLOYED', employerName: 'Changed employer',
      termsConsentAccepted: true, dataProcessingConsentAccepted: true })
    expect(screen.getByLabelText(/Full name/)).toHaveValue('Customer Demo')
    expect(screen.queryByRole('button', { name: 'Correct identity reference' })).not.toBeInTheDocument()
  })

  it.each(['UNVERIFIED', 'REJECTED'])('keeps the %s full name editable through normal maintenance', async verificationStatus => {
    const user = userEvent.setup()
    let updateBody: Record<string, unknown> | undefined
    const profile = { ...completeCustomer, verificationStatus }
    renderRoute('/account/profile', async (input, init) => {
      if (String(input).endsWith('/customers/me/profile') && init?.method === 'PUT') {
        updateBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return response({ ...profile, profile: { ...profile.profile, fullName: 'Corrected Name' } })
      }
      return response(profile)
    })
    const fullName = await screen.findByLabelText(/Full name/)
    expect(fullName).not.toHaveAttribute('readonly')
    await user.clear(fullName)
    await user.type(fullName, 'Corrected Name')
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    expect(await screen.findByText('Profile saved')).toBeVisible()
    expect(updateBody).toMatchObject({ fullName: 'Corrected Name' })
    expect(updateBody).not.toHaveProperty('identityReference')
    expect(screen.getByRole('button', { name: 'Correct identity reference' })).toBeVisible()
  })

  it('renders completed identity as On file and omits it from ordinary profile updates', async () => {
    const user = userEvent.setup()
    let updateBody: Record<string, unknown> | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/customers/me/profile') && init?.method === 'PUT') {
        updateBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return response({
          ...completeCustomer,
          profile: { ...completeCustomer.profile, phoneNumber: '0909999999' },
        })
      }
      return response(completeCustomer)
    })
    renderRoute('/account/profile', fetchMock)

    expect(await screen.findByText('Identity reference: On file')).toBeVisible()
    await user.clear(screen.getByLabelText(/Phone number/))
    await user.type(screen.getByLabelText(/Phone number/), '0909999999')
    await user.click(screen.getByRole('button', { name: 'Save profile' }))

    expect(await screen.findByText('Profile saved')).toBeVisible()
    expect(updateBody).not.toHaveProperty('identityReference')
    expect(updateBody).not.toHaveProperty('customerId')
  })

  it('keeps backend business rejection separate from field validation', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/customers/me/profile') && init?.method === 'PUT') {
        return errorResponse('IDENTITY_REFERENCE_ALREADY_IN_USE', 'Identity reference is already associated with another customer.')
      }
      return response(incompleteCustomer)
    })
    renderRoute('/account/profile', fetchMock)

    await user.type(await screen.findByLabelText(/Full name/), 'Customer Demo')
    await user.type(screen.getByLabelText(/Phone number/), '0901234567')
    await user.type(screen.getByLabelText(/Identity reference/), 'IDREF-CONFLICT-001')
    await user.type(screen.getByLabelText(/Residential address/), '1 Meridian Street')
    await user.type(screen.getByLabelText(/Employment status/), 'SALARIED')
    await user.click(screen.getByLabelText('I accept the Meridian terms.'))
    await user.click(screen.getByLabelText('I consent to the processing of my data for this account.'))
    await user.click(screen.getByRole('button', { name: 'Save profile' }))

    expect(await screen.findByText('This identity reference cannot be saved. Check it against your identity document or contact Meridian support.')).toBeVisible()
    expect(screen.getByText(/Support reference: 55555555/)).toBeVisible()
    expect(screen.queryByText('Profile saved')).not.toBeInTheDocument()
  })
})

describe('Customer bank-account experience', () => {
  it('renders the empty state and clears the full account number after a successful masked response', async () => {
    const user = userEvent.setup()
    let accounts: CustomerBankAccount[] = []
    let submittedBody: Record<string, unknown> | undefined
    const addedAccount = { ...firstAccount, maskedAccountNumber: '****7890', accountNumberLastFour: '7890' }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/customers/me/bank-accounts') && init?.method === 'POST') {
        submittedBody = JSON.parse(String(init.body)) as Record<string, unknown>
        accounts = [addedAccount]
        return response(addedAccount, 201)
      }
      if (url.endsWith('/customers/me/bank-accounts')) return response(accounts)
      if (url.endsWith('/customers/me')) {
        return response({ ...completeCustomer, primaryActiveBankAccountPresent: accounts.length > 0 })
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    renderRoute('/account/bank-accounts', fetchMock)

    expect(await screen.findByText('No bank accounts yet')).toBeVisible()
    await user.type(await screen.findByLabelText(/Bank code/), 'VCB')
    await user.type(screen.getByLabelText(/Bank name/), 'Vietcombank')
    await user.type(screen.getByLabelText(/Account holder name/), 'Customer Demo')
    await user.type(screen.getByLabelText(/Account number/), '1234567890')
    await user.click(screen.getByRole('button', { name: 'Add bank account' }))

    expect(await screen.findByText('****7890')).toBeVisible()
    expect(screen.getByLabelText(/Account number/)).toHaveValue('')
    expect(screen.queryByText('1234567890')).not.toBeInTheDocument()
    expect(submittedBody).toEqual({
      bankCode: 'VCB',
      bankNameSnapshot: 'Vietcombank',
      accountHolderName: 'Customer Demo',
      accountNumber: '1234567890',
    })
    expect(submittedBody).not.toHaveProperty('customerId')
    expect(screen.getByText('Primary')).toBeVisible()
    expect(JSON.stringify(queryClient.getMutationCache().getAll().map((mutation) => mutation.state)))
      .not.toContain('1234567890')
  })

  it('confirms make-primary and deactivate mutations and refreshes authoritative state', async () => {
    const user = userEvent.setup()
    let accounts: CustomerBankAccount[] = [{ ...firstAccount }, { ...secondAccount }]
    const commands: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith(`/${secondAccount.customerBankAccountId}/make-primary`) && init?.method === 'POST') {
        commands.push('make-primary')
        accounts = accounts.map((account) => ({ ...account, primaryAccount: account.customerBankAccountId === secondAccount.customerBankAccountId }))
        return response(accounts[1])
      }
      if (url.endsWith(`/${firstAccount.customerBankAccountId}/deactivate`) && init?.method === 'POST') {
        commands.push('deactivate')
        accounts = accounts.map((account) => account.customerBankAccountId === firstAccount.customerBankAccountId
          ? { ...account, status: 'DEACTIVATED', primaryAccount: false, deactivatedAt: '2026-08-30T10:00:00' }
          : account)
        return response(accounts[0])
      }
      if (url.endsWith('/customers/me/bank-accounts')) return response(accounts)
      if (url.endsWith('/customers/me')) return response({ ...completeCustomer, primaryActiveBankAccountPresent: true })
      throw new Error(`Unexpected request: ${url}`)
    })
    renderRoute('/account/bank-accounts', fetchMock)

    const secondCard = (await screen.findByRole('heading', { name: 'Bank Two' })).closest('article') as HTMLElement
    const makePrimaryTrigger = within(secondCard).getByRole('button', { name: 'Make primary' })
    await user.click(makePrimaryTrigger)
    let primaryDialog = await screen.findByRole('dialog', { name: 'Make this the primary account?' })
    expect(within(primaryDialog).getByText(/\*\*\*\*2222/)).toBeVisible()
    const restoreFocus = vi.spyOn(makePrimaryTrigger, 'focus')
    await user.click(within(primaryDialog).getByRole('button', { name: 'Cancel' }))
    expect(makePrimaryTrigger).toHaveFocus()
    expect(restoreFocus).toHaveBeenCalledWith({ preventScroll: true })
    restoreFocus.mockRestore()

    await user.click(makePrimaryTrigger)
    primaryDialog = await screen.findByRole('dialog', { name: 'Make this the primary account?' })
    await user.click(within(primaryDialog).getByRole('button', { name: 'Make primary' }))
    await waitFor(() => expect(commands).toContain('make-primary'))

    const firstCard = screen.getByRole('heading', { name: 'Bank One' }).closest('article') as HTMLElement
    await user.click(within(firstCard).getByRole('button', { name: 'Deactivate' }))
    const deactivateDialog = await screen.findByRole('dialog', { name: 'Deactivate this bank account?' })
    await user.click(within(deactivateDialog).getByRole('button', { name: 'Deactivate account' }))

    await waitFor(() => expect(commands).toEqual(['make-primary', 'deactivate']))
    expect(await within(firstCard).findByText('Inactive')).toBeVisible()
  })

  it('shows mutation conflicts and refetches instead of leaving stale success state', async () => {
    const user = userEvent.setup()
    let listReads = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith(`/${secondAccount.customerBankAccountId}/make-primary`) && init?.method === 'POST') {
        return errorResponse('BANK_ACCOUNT_UPDATE_NOT_ALLOWED', 'Inactive bank account cannot be made primary.')
      }
      if (url.endsWith('/customers/me/bank-accounts')) {
        listReads += 1
        return response([{ ...firstAccount }, { ...secondAccount }])
      }
      return response({ ...completeCustomer, primaryActiveBankAccountPresent: true })
    })
    renderRoute('/account/bank-accounts', fetchMock)

    const secondCard = (await screen.findByRole('heading', { name: 'Bank Two' })).closest('article') as HTMLElement
    await user.click(within(secondCard).getByRole('button', { name: 'Make primary' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make primary' }))

    expect(await screen.findByText('This bank account cannot be updated right now. Review your saved accounts and primary account before trying again.')).toBeVisible()
    await waitFor(() => expect(listReads).toBeGreaterThan(1))
    expect(screen.queryByText('Bank accounts updated')).not.toBeInTheDocument()
  })
})
