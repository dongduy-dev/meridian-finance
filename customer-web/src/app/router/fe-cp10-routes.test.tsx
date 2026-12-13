import { queryClient } from '@/app/providers/query-client'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { environment } from '@/app/config/environment'
import { AppProviders } from '@/app/providers/AppProviders'
import { AuthSessionManager } from '@/features/auth/auth-session'
import { ApiError } from '@/lib/api'
import { clearAccessCredential } from '@/lib/auth/access-credential'
import { formatDateOnly, formatMoney, formatTimestamp } from '@/lib/format/presentation'
import { createAuthApiMock, createTestAuthManager } from '@/test/auth'

import { createTestRouter } from './router'

const applicationId = '10000000-0000-4000-8000-000000000001'
const accountId = '20000000-0000-4000-8000-000000000001'
const scheduleId = '30000000-0000-4000-8000-000000000001'
const transactionOne = '40000000-0000-4000-8000-000000000001'
const transactionTwo = '40000000-0000-4000-8000-000000000002'
const scheduleItemOne = '50000000-0000-4000-8000-000000000001'

function moneyText(value: number) {
  return formatMoney(value).replace(/\u00a0/g, ' ')
}

function expectVisibleFact(record: HTMLElement, label: string, value: string) {
  const term = within(record).getByText(label, { selector: 'dt' })
  const description = term.nextElementSibling
  expect(description?.tagName).toBe('DD')
  expect(description?.textContent?.replace(/\u00a0/g, ' ')).toBe(value)
  expect(description).toBeVisible()
}

const accountSummaries = ([
  ['ACTIVE', 'LA-ACTIVE', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001'],
  ['OVERDUE', 'LA-OVERDUE', '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002'],
  ['SETTLED', 'LA-SETTLED', '10000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000003'],
  ['CLOSED', 'LA-CLOSED', '10000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000004'],
  ['FUTURE_ACCOUNT_STATE', 'LA-FUTURE', '10000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000005'],
] as const).map(([status, accountNumber, loanApplicationId, loanAccountId], index) => ({
  loanApplicationId,
  loanAccountId,
  accountNumber,
  applicationNumber: `APP-${index + 1}`,
  productCode: 'UNSECURED_CONSUMER_LOAN',
  productType: 'UNSECURED',
  status,
  activatedAt: `2026-08-${30 - index}T08:00:00`,
  originatedPrincipal: 10_000_000 - index,
  totalPaid: index * 1_000_000,
  totalOutstanding: 10_000_000 - index * 1_000_000,
  servicingActive: status === 'ACTIVE' || status === 'OVERDUE',
}))

const servicingAmounts = {
  principalPaid: 1_111_111,
  interestPaid: 123_456,
  feePaid: 0,
  totalPaid: 1_234_567,
  principalOutstanding: 8_888_889,
  interestOutstanding: 987_654,
  feeOutstanding: 0,
  totalOutstanding: 9_876_543,
}

const detail = {
  loanApplicationId: applicationId,
  loanAccountId: accountId,
  accountNumber: 'LA-20260901-VERY-LONG-ACCOUNT-NUMBER-000001',
  status: 'ACTIVE',
  activatedAt: '2026-09-01T08:00:00',
  originatedPrincipal: 10_000_000,
  approvedTermMonths: 2,
  totalInterest: 1_111_110,
  totalFee: 0,
  totalRepayment: 12_000_000,
  servicing: {
    ...servicingAmounts,
    servicingEvaluationDate: '2026-09-01',
    lastPaymentValueDate: null,
    lastPaymentRecordedAt: null,
  },
  disbursementDestination: {
    bankCode: 'VCB',
    bankName: 'Vietcombank',
    accountHolderName: 'MERIDIAN CUSTOMER',
    maskedAccountNumber: '********',
  },
  finalRepaymentSchedule: {
    scheduleId,
    scheduleType: 'FINAL',
    version: 1,
    firstDueDate: '2020-01-01',
    lastDueDate: '2026-10-01',
    items: [{
      installmentNumber: 1,
      dueDate: '2020-01-01',
      principalDue: 5_000_000,
      interestDue: 555_555,
      feeDue: 0,
      totalDue: 5_555_555,
      servicing: {
        principalPaid: 0,
        interestPaid: 0,
        feePaid: 0,
        totalPaid: 0,
        principalOutstanding: 5_000_000,
        interestOutstanding: 555_555,
        feeOutstanding: 0,
        totalOutstanding: 5_555_555,
        status: 'NOT_DUE',
        statusEvaluationDate: '2026-09-01',
        lastPaymentValueDate: null,
        lastPaymentRecordedAt: null,
      },
    }, {
      installmentNumber: 2,
      dueDate: '2026-10-01',
      principalDue: 5_000_000,
      interestDue: 555_555,
      feeDue: 100_000,
      totalDue: 5_654_321,
      servicing: {
        principalPaid: 1_111_111,
        interestPaid: 123_456,
        feePaid: 12_345,
        totalPaid: 1_246_900,
        principalOutstanding: 3_888_889,
        interestOutstanding: 432_099,
        feeOutstanding: 87_655,
        totalOutstanding: 4_408_600,
        status: 'FUTURE_INSTALLMENT_STATUS',
        statusEvaluationDate: '2026-09-01',
        lastPaymentValueDate: '2026-08-31',
        lastPaymentRecordedAt: '2026-08-31T09:30:00',
      },
    }],
  },
}

function historyItem(transactionId: string, receivedAmount: number, recordedAt: string) {
  return {
    repaymentTransactionId: transactionId,
    receivedAmount,
    paymentValueDate: '2026-08-31',
    recordedAt,
    principalAllocated: 111_111,
    principalReleased: 0,
    resultingLoanAccountStatus: 'FUTURE_ACCOUNT_STATE',
    accountBalance: {
      principalPaid: 2_000_000,
      interestPaid: 222_222,
      feePaid: 0,
      totalPaid: 2_222_222,
      principalOutstanding: 7_000_000,
      interestOutstanding: 777_777,
      feeOutstanding: 0,
      totalOutstanding: 7_777_777,
      lastPaymentValueDate: '2026-08-31',
      lastPaymentRecordedAt: recordedAt,
      servicingEvaluationDate: '2026-08-31',
      status: 'FUTURE_BALANCE_STATE',
    },
    allocations: [{
      sequence: 1,
      repaymentScheduleItemId: scheduleItemOne,
      installmentNumber: 1,
      component: 'FUTURE_COMPONENT',
      allocatedAmount: receivedAmount,
    }],
    affectedInstallments: [{
      repaymentScheduleItemId: scheduleItemOne,
      installmentNumber: 1,
      dueDate: '2020-01-01',
      previousStatus: 'NOT_DUE',
      resultingStatus: 'FUTURE_INSTALLMENT_STATUS',
      evaluationDate: '2026-08-31',
      principalPaid: 2_000_000,
      interestPaid: 222_222,
      feePaid: 0,
      totalPaid: 2_222_222,
      principalOutstanding: 3_000_000,
      interestOutstanding: 333_333,
      feeOutstanding: 0,
      totalOutstanding: 3_333_333,
      lastPaymentValueDate: '2026-08-31',
      lastPaymentRecordedAt: recordedAt,
      statusChanged: true,
    }],
  }
}

interface Fixture {
  accounts?: unknown
  detail?: unknown
  history?: unknown
  indexError?: Response
  detailError?: Response
  historyError?: Response
  requests: string[]
}

function fixture(overrides: Partial<Fixture> = {}): Fixture {
  return {
    accounts: accountSummaries,
    detail,
    history: {
      page: 0,
      size: 20,
      totalElements: 2,
      totalPages: 1,
      items: [
        historyItem(transactionTwo, 222_222, '2026-08-31T10:00:00'),
        historyItem(transactionOne, 111_111, '2026-08-31T09:00:00'),
      ],
    },
    requests: [],
    ...overrides,
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function error(path: string, errorCode: string, status: number) {
  return json({ timestamp: '2026-09-01T10:00:00Z', status, errorCode, message: `Safe ${errorCode} response.`, path }, status)
}

function fixtureFetch(state: Fixture) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    state.requests.push(`${method} ${url}`)
    if (method !== 'GET') throw new Error(`Unexpected mutation: ${method} ${url}`)
    if (url.endsWith('/loan-accounts')) return state.indexError ?? json(state.accounts)
    if (url.includes(`/loan-applications/${applicationId}/repayments?`)) return state.historyError ?? json(state.history)
    if (url.endsWith(`/loan-applications/${applicationId}/loan-account`)) return state.detailError ?? json(state.detail)
    throw new Error(`Unexpected request: ${method} ${url}`)
  }
}

function renderRoute(path: string, state = fixture()) {
  vi.stubGlobal('fetch', vi.fn(fixtureFetch(state)))
  const router = createTestRouter([path])
  render(<AppProviders router={router} authManager={createTestAuthManager()} />)
  return { router, state }
}

afterEach(() => {
  clearAccessCredential()
  queryClient.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  cleanup()
})

describe('FE-CP10 LoanAccount index', () => {
  it.each(['/loans', `/loans/${applicationId}`])('keeps %s protected', async (path) => {
    clearAccessCredential()
    const authApi = createAuthApiMock()
    vi.mocked(authApi.refresh).mockRejectedValue(new ApiError({ status: 401, errorCode: 'INVALID_REFRESH_TOKEN', message: 'Invalid session.' }))
    const manager = new AuthSessionManager(authApi, vi.fn())
    const router = createTestRouter([path])
    render(<AppProviders router={router} authManager={manager} />)
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
  })

  it('renders loading and API-error states', async () => {
    let resolve!: (response: Response) => void
    const pending = new Promise<Response>((complete) => { resolve = complete })
    vi.stubGlobal('fetch', vi.fn(() => pending))
    const router = createTestRouter(['/loans'])
    render(<AppProviders router={router} authManager={createTestAuthManager()} />)
    expect(await screen.findByLabelText('Loading loans')).toBeVisible()
    resolve(error('/api/v1/loan-accounts', 'SYSTEM_STATE_CONFLICT', 409))
    expect(await screen.findByText('Loans could not be loaded')).toBeVisible()
  })

  it('renders a normal empty state', async () => {
    renderRoute('/loans', fixture({ accounts: [] }))
    expect(await screen.findByText('No loans yet')).toBeVisible()
  })

  it('shows statuses in backend order, displays business references, and navigates cards by loanApplicationId', async () => {
    const user = userEvent.setup()
    const { router } = renderRoute('/loans')
    expect(await screen.findByRole('heading', { name: 'Your loans' })).toHaveFocus()
    await screen.findByRole('heading', { name: 'LA-ACTIVE' })
    for (const status of ['Active', 'Overdue', 'Settled', 'Closed', 'Status unavailable']) {
      expect(screen.getByText(status)).toBeVisible()
    }
    const accountHeadings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    expect(accountHeadings).toEqual(['LA-ACTIVE', 'LA-OVERDUE', 'LA-SETTLED', 'LA-CLOSED', 'LA-FUTURE'])
    const cards = screen.getAllByRole('article')
    const [financialFacts, businessReferences] = cards[0]!.querySelectorAll('dl')
    expect(financialFacts).toHaveClass('grid', 'gap-4', 'md:grid-cols-3')
    expect(businessReferences).toHaveClass('grid', 'gap-4', 'md:grid-cols-3')
    for (const [index, account] of accountSummaries.entries()) {
      const card = within(cards[index]!)
      expect(card.getAllByText(account.accountNumber)).toEqual([card.getByRole('heading', { name: account.accountNumber })])
      expectVisibleFact(cards[index]!, 'Application', account.applicationNumber)
      expectVisibleFact(cards[index]!, 'Activated', formatTimestamp(account.activatedAt))
      expect(cards[index]).not.toHaveTextContent(account.loanApplicationId)
      expect(cards[index]).not.toHaveTextContent(account.loanAccountId)
      expect(card.getByRole('link', { name: 'View loan details' })).toHaveAttribute('href', `/loans/${account.loanApplicationId}`)
    }
    await user.click(screen.getAllByRole('link', { name: 'View loan details' })[1]!)
    await waitFor(() => expect(router.state.location.pathname).toBe(`/loans/${accountSummaries[1]!.loanApplicationId}`))
  })
})

describe('FE-CP10 LoanAccount detail', () => {
  it('renders loading and concealed unavailable states', async () => {
    let resolve!: (response: Response) => void
    const pending = new Promise<Response>((complete) => { resolve = complete })
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => String(input).includes('/loan-account') ? pending : json([])))
    const router = createTestRouter([`/loans/${applicationId}`])
    render(<AppProviders router={router} authManager={createTestAuthManager()} />)
    expect(await screen.findByLabelText('Loading loan details')).toBeVisible()
    resolve(error(`/api/v1/loan-applications/${applicationId}/loan-account`, 'LOAN_ACCOUNT_NOT_FOUND', 404))
    expect(await screen.findByText('This loan could not be found or is not available to you.')).toBeVisible()
    expect(screen.queryByText(/foreign|inconsistent/i)).not.toBeInTheDocument()
  })

  it('presents exact backend financials, mask, final dates, and nullable payment state without Customer actions', async () => {
    const { state } = renderRoute(`/loans/${applicationId}`)
    expect(await screen.findByRole('heading', { name: detail.accountNumber })).toHaveFocus()
    expect(screen.getAllByText(moneyText(servicingAmounts.totalPaid)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(moneyText(servicingAmounts.totalOutstanding)).length).toBeGreaterThan(0)
    expect(screen.getByText('********')).toBeVisible()
    expect(screen.queryByText(/6789|full account/i)).not.toBeInTheDocument()
    expect(screen.getByText(`Due ${formatDateOnly('2020-01-01')}`)).toBeVisible()
    expect(screen.getByText(`${formatDateOnly('2020-01-01')} – ${formatDateOnly('2026-10-01')}`)).toBeVisible()
    expect(screen.getByText('Current schedule · Version 1')).toBeVisible()
    expect(screen.getAllByText('No payment recorded').length).toBeGreaterThan(0)
    for (const action of [/make payment/i, /record repayment/i, /settle loan/i, /close account/i, /evaluate overdue/i, /reveal account/i, /confirm disbursement/i]) {
      expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument()
      expect(screen.queryByRole('link', { name: action })).not.toBeInTheDocument()
    }
    for (const id of [applicationId, accountId, scheduleId]) expect(screen.queryByText(id)).not.toBeInTheDocument()
    expect(state.requests).toEqual([`GET ${environment.apiBaseUrl}/loan-applications/${applicationId}/loan-account`])
    expect(screen.getAllByText(moneyText(1_234_567)).length).toBeGreaterThan(0)
    expect(screen.queryAllByText(moneyText(12_000_000 - 1_234_567))).toHaveLength(0)
  })

  it('shows backend dates, statuses, and all three totals even when every installment is collapsed', async () => {
    renderRoute(`/loans/${applicationId}`)
    const schedule = await screen.findByRole('region', { name: 'Repayment schedule' })
    const rows = within(schedule).getAllByRole('article')
    expect(rows).toHaveLength(2)
    for (const [index, item] of detail.finalRepaymentSchedule.items.entries()) {
      const row = rows[index]!
      expect(row).toHaveAccessibleName(`Installment ${item.installmentNumber}`)
      expect(within(row).getByRole('heading', { level: 3, name: `Installment ${item.installmentNumber}` })).toBeVisible()
      expect(within(row).getByText(`Due ${formatDateOnly(item.dueDate)}`)).toBeVisible()
      const totals = row.querySelector(':scope > dl') as HTMLElement
      expect(totals).toHaveClass('grid', 'min-w-0', 'sm:grid-cols-3')
      expectVisibleFact(totals, 'Total due', moneyText(item.totalDue))
      expectVisibleFact(totals, 'Total paid', moneyText(item.servicing.totalPaid))
      expectVisibleFact(totals, 'Total outstanding', moneyText(item.servicing.totalOutstanding))
      expect(row).toHaveClass('[overflow-wrap:anywhere]')
      expect(row.querySelector('details')).not.toHaveAttribute('open')
      expect(within(row).getByText('Scheduled terms')).not.toBeVisible()
    }
    expect(within(rows[0]!).getByText('Not due')).toBeVisible()
    const unknown = within(rows[1]!).getByText('Status unavailable')
    expect(unknown).toBeVisible()
    expect(unknown.parentElement).toHaveClass('bg-muted')
    expect(within(schedule).queryByText('Overdue')).not.toBeInTheDocument()
  })

  it('discloses the exact recorded breakdown for each installment independently', async () => {
    const user = userEvent.setup()
    renderRoute(`/loans/${applicationId}`)
    const first = await screen.findByRole('article', { name: 'Installment 1' })
    const second = screen.getByRole('article', { name: 'Installment 2' })
    const firstTrigger = within(first).getByText('Breakdown')
    const secondTrigger = within(second).getByText('Breakdown')
    expect(secondTrigger.tagName).toBe('SUMMARY')
    expect(secondTrigger).toHaveTextContent('Breakdown for installment 2')
    expect(secondTrigger).toHaveClass('min-h-11')
    const secondDetails = secondTrigger.closest('details')!
    const breakdown = secondDetails.querySelector(':scope > div') as HTMLElement

    await user.click(secondTrigger)
    expect(secondDetails).toHaveAttribute('open')
    expect(secondTrigger).toHaveFocus()
    expect(within(first).getByText('Scheduled terms')).not.toBeVisible()
    expect(breakdown).toBeVisible()

    const item = detail.finalRepaymentSchedule.items[1]!
    const { servicing } = item
    const amounts = [
      ['Principal due', item.principalDue],
      ['Interest due', item.interestDue],
      ['Fee due', item.feeDue],
      ['Total due', item.totalDue],
      ['Principal paid', servicing.principalPaid],
      ['Interest paid', servicing.interestPaid],
      ['Fee paid', servicing.feePaid],
      ['Total paid', servicing.totalPaid],
      ['Principal outstanding', servicing.principalOutstanding],
      ['Interest outstanding', servicing.interestOutstanding],
      ['Fee outstanding', servicing.feeOutstanding],
      ['Total outstanding', servicing.totalOutstanding],
    ] as const
    for (const [label, value] of amounts) expectVisibleFact(breakdown, label, moneyText(value))
    expectVisibleFact(breakdown, 'Status updated', formatDateOnly(servicing.statusEvaluationDate))
    expectVisibleFact(breakdown, 'Last effective payment date', formatDateOnly(servicing.lastPaymentValueDate!))
    expectVisibleFact(breakdown, 'Last payment recorded', formatTimestamp(servicing.lastPaymentRecordedAt!))

    await user.tab({ shift: true })
    expect(firstTrigger).toHaveFocus()
    await user.click(firstTrigger)
    expect(firstTrigger.closest('details')).toHaveAttribute('open')
    expectVisibleFact(first, 'Last effective payment date', 'No payment recorded')
    expectVisibleFact(first, 'Last payment recorded', 'No payment recorded')
    expect(breakdown).toBeVisible()

    await user.click(secondTrigger)
    expect(secondDetails).not.toHaveAttribute('open')
    expect(breakdown).not.toBeVisible()
    expect(within(first).getByText('Scheduled terms')).toBeVisible()
    const totals = second.querySelector(':scope > dl') as HTMLElement
    expectVisibleFact(totals, 'Total due', moneyText(item.totalDue))
    expectVisibleFact(totals, 'Total paid', moneyText(servicing.totalPaid))
    expectVisibleFact(totals, 'Total outstanding', moneyText(servicing.totalOutstanding))
    expect(within(second).getByText(`Due ${formatDateOnly(item.dueDate)}`)).toBeVisible()
    expect(within(second).getByText('Status unavailable')).toBeVisible()
  })

  it('keeps the schedule context when there are no returned installments', async () => {
    renderRoute(`/loans/${applicationId}`, fixture({
      detail: { ...detail, finalRepaymentSchedule: { ...detail.finalRepaymentSchedule, items: [] } },
    }))
    const schedule = await screen.findByRole('region', { name: 'Repayment schedule' })
    expect(within(schedule).getByText('Current schedule · Version 1')).toBeVisible()
    expect(within(schedule).getByText('No schedule items available')).toBeVisible()
    expect(within(schedule).queryByText('Breakdown')).not.toBeInTheDocument()
  })
})

describe('FE-CP10 repayment history', () => {
  it('uses URL-backed view/page state, fixed size 20, backend order, and disclosures', async () => {
    const user = userEvent.setup()
    const { router, state } = renderRoute(`/loans/${applicationId}`)
    await user.click(await screen.findByRole('link', { name: 'Repayment history' }))
    await waitFor(() => expect(router.state.location.search).toBe('?tab=repayments&page=0'))
    expect(await screen.findByRole('heading', { name: 'Repayment history' })).toBeVisible()
    expect(state.requests.some((request) => request.endsWith(`/repayments?page=0&size=20`))).toBe(true)
    const receivedLabels = screen.getAllByText('Received amount')
    const receivedAmounts = receivedLabels.map((label) => (
      within(label.parentElement as HTMLElement).getByText(/₫/).textContent?.replace(/\u00a0/g, ' ')
    ))
    expect(receivedAmounts).toEqual([moneyText(222_222), moneyText(111_111)])
    await user.click(screen.getAllByText('How this payment was applied')[0]!)
    expect(screen.getAllByText(/Component unavailable/)[0]).toBeVisible()
    await user.click(screen.getAllByText('Installments after this payment')[0]!)
    expect(screen.getAllByText('Status unavailable')[0]).toBeVisible()
    const firstHistoryCard = receivedLabels[0]!.closest('article') as HTMLElement
    expect(within(firstHistoryCard).getByText(moneyText(7_777_777))).toBeVisible()
    expect(within(firstHistoryCard).queryByText(moneyText(servicingAmounts.totalOutstanding))).not.toBeInTheDocument()
    expect(screen.queryByText(/external payment|payment reference/i)).not.toBeInTheDocument()
    for (const id of [transactionOne, transactionTwo, scheduleItemOne]) expect(screen.queryByText(id)).not.toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Overview' }))
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(await screen.findByRole('heading', { name: 'Repayment schedule' })).toBeVisible()
  })

  it('moves Previous/Next through URL pages and preserves zero-based requests', async () => {
    const user = userEvent.setup()
    const state = fixture({ history: { page: 1, size: 20, totalElements: 45, totalPages: 3, items: [historyItem(transactionOne, 111_111, '2026-08-31T09:00:00')] } })
    const { router } = renderRoute(`/loans/${applicationId}?tab=repayments&page=1`, state)
    expect(await screen.findByText(/Page/)).toHaveTextContent('Page 2')
    await user.click(screen.getByRole('button', { name: 'Previous repayment history page' }))
    await waitFor(() => expect(router.state.location.search).toBe('?tab=repayments&page=0'))
    await user.click(screen.getByRole('button', { name: 'Next repayment history page' }))
    await waitFor(() => expect(router.state.location.search).toBe('?tab=repayments&page=1'))
  })

  it('normalizes invalid URL pages to zero before the request', async () => {
    const { router, state } = renderRoute(`/loans/${applicationId}?tab=repayments&page=-7`)
    await screen.findByRole('heading', { name: 'Repayment history' })
    await waitFor(() => expect(router.state.location.search).toBe('?tab=repayments&page=0'))
    expect(state.requests.some((request) => request.endsWith('/repayments?page=0&size=20'))).toBe(true)
    expect(state.requests.some((request) => request.includes('page=-7'))).toBe(false)
  })

  it('keeps detail context when history fails and handles empty history normally', async () => {
    const first = renderRoute(`/loans/${applicationId}?tab=repayments&page=0`, fixture({ historyError: error('/repayments', 'SYSTEM_STATE_CONFLICT', 409) }))
    expect(await screen.findByText('Repayment history could not be loaded')).toBeVisible()
    expect(screen.getByRole('heading', { name: detail.accountNumber })).toBeVisible()
    first.router.dispose()
    cleanup()
    queryClient.clear()

    renderRoute(`/loans/${applicationId}?tab=repayments&page=0`, fixture({ history: { page: 0, size: 20, totalElements: 0, totalPages: 0, items: [] } }))
    expect(await screen.findByText('No payments recorded yet')).toBeVisible()
    expect(screen.queryByText(/nothing is owed|no payment required/i)).not.toBeInTheDocument()
  })
})
