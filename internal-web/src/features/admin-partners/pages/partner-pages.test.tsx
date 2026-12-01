import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestRouter } from '@/app/router/router'
import type { AuthResponse } from '@/features/auth/api/auth-api'
import * as authApi from '@/features/auth/api/auth-api'
import { AuthProvider } from '@/features/auth/model/auth-context'
import * as api from '@/lib/api'
import { ApiError, NetworkError } from '@/lib/api'
import { partnerAdminKeys } from '../api/queries'
import { createQueryClient } from '@/lib/query/query-client'

vi.mock('@/features/auth/api/auth-api', async () => {
  const actual = await vi.importActual<typeof import('@/features/auth/api/auth-api')>('@/features/auth/api/auth-api')
  return { ...actual, refresh: vi.fn(), logout: vi.fn() }
})
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return { ...actual, apiRequest: vi.fn() }
})

const companyId = '22222222-2222-2222-2222-222222222222'
const company = { id: companyId, companyCode: 'ACME', name: 'Acme Ltd', status: 'ACTIVE', salaryAdvancePolicyLimit: 20_000_000 }
const employee = {
  id: '22222222-2222-4222-8222-222222222222', partnerCompanyId: companyId,
  importBatchId: '33333333-3333-4333-8333-333333333333', employeeCode: 'EMP-001',
  maskedIdentityReference: '****CRET', salaryAmount: 10_000_000, salaryAdvanceLimit: 4_000_000,
  employmentStatus: 'ACTIVE', active: true,
}
const snapshot = { partnerCompanyId: companyId, effectiveMonth: '2026-09', authoritativeBatchId: employee.importBatchId, employees: [employee] }
const csvHeaders = 'employeeCode,identityReference,salaryAmount,salaryAdvanceLimit,employmentStatus,active'
const csvRow = 'EMP-NEW,ID-NEW,10000000,4000000,ACTIVE,true'
const actor = (permissions: string[]): AuthResponse => ({
  tokenType: 'Bearer', accessToken: 'token', expiresAt: '2026-09-16T12:00:00Z',
  userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'admin@meridian.local',
  userType: 'STAFF', customerId: null, roles: ['BACK_OFFICE_ADMIN'], permissions,
})

function renderPath(path: string) {
  const router = createTestRouter([path])
  const client = createQueryClient()
  const rendered = render(<QueryClientProvider client={client}><AuthProvider><RouterProvider router={router} /></AuthProvider></QueryClientProvider>)
  return { router, client, ...rendered }
}

function storedBrowserText() {
  const values: string[] = []
  for (let index = 0; index < sessionStorage.length; index += 1) values.push(sessionStorage.getItem(sessionStorage.key(index) ?? '') ?? '')
  for (let index = 0; index < localStorage.length; index += 1) values.push(localStorage.getItem(localStorage.key(index) ?? '') ?? '')
  return values.join('\n')
}

function mockReads() {
  vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
    if ((options as RequestInit | undefined)?.method) throw new Error('Unexpected command')
    if (String(path).endsWith('/employees/current')) return snapshot
    if (String(path).endsWith('/employee-import-batches')) return []
    if (String(path) === `/partner-companies/${companyId}`) return company
    if (String(path) === '/partner-companies') return [company]
    throw new Error(`Unexpected path ${path}`)
  })
}

describe('Partner administration pages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
    mockReads()
  })

  const historicalId = '44444444-4444-4444-8444-444444444444'
  const historicalBatch = { id: historicalId, partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'COMPLETED', validRowCount: 1, invalidRowCount: 0 }
  const historicalDetail = { ...historicalBatch, employees: [{ ...employee, importBatchId: historicalId, employeeCode: 'EMP-HISTORICAL' }], rejections: [] }
  const currentBatch = { ...historicalBatch, id: employee.importBatchId }
  const currentDetail = { ...currentBatch, employees: [employee], rejections: [] }
  function historyReads(detailRead: (id: string) => unknown = (id) => id === historicalId ? historicalDetail : currentDetail) {
    vi.mocked(api.apiRequest).mockImplementation(async (path) => {
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return [historicalBatch, currentBatch]
      if (String(path) === `/partner-companies/${companyId}`) return company
      if (String(path).includes('/employee-import-batches/')) return detailRead(String(path).split('/').at(-1) ?? '')
      throw new Error('Unexpected read')
    })
  }
  function historyActions() {
    return within(screen.getByRole('table', { name: 'Employee import history' })).getAllByRole('button', { name: /View details/ })
  }

  it('loads only the selected historical roster for a reader and returns keyboard focus on close', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    historyReads()
    const user = userEvent.setup()
    const { router, client } = renderPath(`/admin/partners/${companyId}`)
    await screen.findByRole('table', { name: 'Employee import history' })
    expect(vi.mocked(api.apiRequest).mock.calls.filter(([path]) => String(path).includes('/employee-import-batches/'))).toHaveLength(0)
    const trigger = historyActions()[0]!
    trigger.focus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Employee import details' })
    expect(await within(dialog).findByText('EMP-HISTORICAL')).toBeVisible()
    expect(within(dialog).getByText('Historical')).toBeVisible()
    expect(within(dialog).getByText('****CRET')).toBeVisible()
    expect(within(dialog).queryByRole('button', { name: /Import employees|Save details/ })).not.toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Current Partner employees', hidden: true })).not.toHaveTextContent('EMP-HISTORICAL')
    expect(router.state.location.pathname).toBe(`/admin/partners/${companyId}`)
    expect(router.state.location.search).toBe('')
    expect(storedBrowserText()).not.toContain('EMP-HISTORICAL')
    expect(storedBrowserText()).not.toContain('CRET')
    expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.queryKey))).not.toContain('EMP-HISTORICAL')
    const restoreFocus = vi.spyOn(trigger, 'focus')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(restoreFocus).toHaveBeenCalledWith({ preventScroll: true })
    await waitFor(() => expect(client.getQueryData(partnerAdminKeys.importBatch(companyId, historicalId))).toBeUndefined())
  })

  it('traps focus while showing import details and returns focus to the selected row after an outside click', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    historyReads()
    const user = userEvent.setup()
    renderPath(`/admin/partners/${companyId}`)
    await screen.findByRole('table', { name: 'Employee import history' })
    const trigger = historyActions()[1]!
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Employee import details' })
    expect(dialog).toHaveAccessibleDescription('Read-only recorded import evidence.')
    const close = within(dialog).getByRole('button', { name: 'Close details' })
    const copy = await within(dialog).findByRole('button', { name: 'Copy import ID' })
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(copy).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()
    expect(trigger.closest('[aria-hidden="true"]')).not.toBeNull()

    await user.click(document.querySelector('[data-state="open"][aria-hidden="true"]')!)
    expect(dialog).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('isolates sequential selection and marks Current only from the separate snapshot', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    historyReads()
    const user = userEvent.setup()
    renderPath(`/admin/partners/${companyId}`)
    await screen.findByRole('table', { name: 'Employee import history' })
    const historicalTrigger = historyActions()[0]!
    await user.click(historicalTrigger)
    await screen.findByText('EMP-HISTORICAL')
    await user.click(screen.getByRole('button', { name: 'Close details' }))
    await waitFor(() => expect(historicalTrigger).toHaveFocus())
    await user.click(historyActions()[1]!)
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('EMP-001')).toBeVisible()
    expect(within(dialog).getByText('Current')).toBeVisible()
    expect(within(dialog).queryByText('EMP-HISTORICAL')).not.toBeInTheDocument()
    const paths = vi.mocked(api.apiRequest).mock.calls.map(([path]) => String(path))
    expect(paths).toContain(`/partner-companies/${companyId}/employee-import-batches/${historicalId}`)
    expect(paths).toContain(`/partner-companies/${companyId}/employee-import-batches/${employee.importBatchId}`)
    expect(paths.every((path) => !path.includes('EMP-') && !path.includes('CRET'))).toBe(true)
  })

  it.each(['FAILED', 'PENDING', 'PROCESSING', 'FUTURE_STATE'])('does not imply a successful roster for %s', async (status) => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    historyReads(() => ({ ...historicalBatch, status, validRowCount: 1, invalidRowCount: 1, employees: [],
      rejections: status === 'FAILED' ? [{ rowIndex: 2, errorCode: 'INVALID_SALARY_AMOUNT', reason: 'Safe rejection.' }] : [] }))
    const user = userEvent.setup()
    renderPath(`/admin/partners/${companyId}`)
    await screen.findByRole('table', { name: 'Employee import history' })
    await user.click(historyActions()[0]!)
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText(status === 'FAILED' ? /No employee rows were imported/ : /This import is not completed/)).toBeVisible()
    expect(within(dialog).queryByRole('table')).not.toBeInTheDocument()
    if (status === 'FAILED') expect(within(dialog).getByText(/Row 2:/)).toBeVisible()
  })

  it('handles loading, a safe error and explicit retry without retaining the previous roster', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    let rejectRead: (error: Error) => void = () => {}
    let attempts = 0
    historyReads(() => {
      attempts += 1
      if (attempts === 1) return new Promise((_resolve, reject) => { rejectRead = reject })
      return { ...historicalDetail, employees: [] }
    })
    const user = userEvent.setup()
    renderPath(`/admin/partners/${companyId}`)
    await screen.findByRole('table', { name: 'Employee import history' })
    await user.click(historyActions()[0]!)
    expect(await screen.findByText('Loading import details…')).toBeVisible()
    rejectRead(new ApiError(400, 'VALIDATION_ERROR', 'Safe error', '/safe', '2026-09-01T00:00:00Z'))
    expect(await screen.findByText('Partner data unavailable')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('This completed import has no employee rows.')).toBeVisible()
    expect(attempts).toBe(2)
  })

  it('conceals a missing batch and handles a selection removed from refreshed history', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    historyReads(() => { throw new ApiError(404, 'PARTNER_EMPLOYEE_IMPORT_BATCH_NOT_FOUND', 'Missing', '/safe', '2026-09-01T00:00:00Z') })
    const user = userEvent.setup()
    const { client } = renderPath(`/admin/partners/${companyId}`)
    await screen.findByRole('table', { name: 'Employee import history' })
    await user.click(historyActions()[0]!)
    expect(await screen.findByText(/The selected import is unavailable for this Partner Company/)).toBeVisible()
    client.setQueryData(partnerAdminKeys.importBatches(companyId), [])
    expect(await screen.findByText(/The selected import is no longer available in this history/)).toBeVisible()
    const historyHeading = screen.getByText('Employee import history', { selector: 'h2' })
    const restoreFocus = vi.spyOn(historyHeading, 'focus')
    await user.click(screen.getByRole('button', { name: 'Close details' }))
    await waitFor(() => expect(historyHeading).toHaveFocus())
    expect(restoreFocus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('keeps selected evidence available without guessing authority when the snapshot read fails', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    historyReads()
    const read = vi.mocked(api.apiRequest).getMockImplementation()!
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if (String(path).endsWith('/employees/current')) throw new ApiError(400, 'VALIDATION_ERROR', 'Safe error', '/safe', '2026-09-01T00:00:00Z')
      return read(path, options)
    })
    const user = userEvent.setup()
    renderPath(`/admin/partners/${companyId}`)
    await screen.findByRole('table', { name: 'Employee import history' })
    await user.click(historyActions()[0]!)
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('EMP-HISTORICAL')).toBeVisible()
    expect(within(dialog).getByText('Current authority unavailable')).toBeVisible()
    expect(within(dialog).queryByText('Historical')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Current')).not.toBeInTheDocument()
  })

  it('copies the exact import ID with success and failure feedback without prominent UUIDs', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    historyReads()
    const user = userEvent.setup()
    const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    renderPath(`/admin/partners/${companyId}`)
    const history = await screen.findByRole('table', { name: 'Employee import history' })
    const buttons = within(history).getAllByRole('button', { name: 'Copy import ID' })
    expect(history).not.toHaveTextContent(historicalId)
    await user.click(buttons[0]!)
    expect(clipboard).toHaveBeenCalledWith(historicalId)
    const success = await within(history).findByText('Import ID copied.')
    expect(success).toHaveAttribute('role', 'status')
    expect(success).toHaveClass('sr-only')
    expect(buttons[0]!.querySelector('svg.lucide-check')).toBeInTheDocument()
    clipboard.mockRejectedValueOnce(new Error('Clipboard denied'))
    await user.click(buttons[0]!)
    const failure = await within(history).findByText('Could not copy import ID. Try again.')
    expect(failure).toBeVisible()
    expect(failure).not.toHaveClass('sr-only')
    clipboard.mockRestore()
  })

  it('shows masked employee identity on the authorized detail route without raw references or storage', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    renderPath(`/admin/partners/${companyId}`)
    expect(await screen.findByRole('heading', { name: 'Acme Ltd' })).toBeVisible()
    expect(screen.getByText('EMP-001')).toBeVisible()
    expect(screen.getByText('****CRET')).toBeVisible()
    expect(screen.queryByText('ID-SECRET')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save details' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Upload CSV')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Partner Employee CSV')).not.toBeInTheDocument()
    expect(vi.mocked(api.apiRequest).mock.calls.every(([path]) => !String(path).includes('EMP-001') && !String(path).includes('ID-SECRET'))).toBe(true)
    expect(storedBrowserText()).not.toContain('EMP-001')
    expect(storedBrowserText()).not.toContain('ID-SECRET')
  })

  it('shows only current snapshot rows and marks only the backend-selected history batch', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    const olderId = '44444444-4444-4444-8444-444444444444'
    const failedId = '55555555-5555-4555-8555-555555555555'
    const pendingId = '66666666-6666-4666-8666-666666666666'
    const histories = [
      { id: olderId, partnerCompanyId: companyId, effectiveMonth: '2026-08', status: 'COMPLETED', validRowCount: 1, invalidRowCount: 0 },
      { id: employee.importBatchId, partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'COMPLETED', validRowCount: 1, invalidRowCount: 0 },
      { id: failedId, partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'FAILED', validRowCount: 0, invalidRowCount: 1 },
      { id: pendingId, partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'PENDING', validRowCount: 0, invalidRowCount: 0 },
    ]
    vi.mocked(api.apiRequest).mockImplementation(async (path) => {
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return histories
      if (String(path) === `/partner-companies/${companyId}`) return company
      throw new Error(`Unexpected path ${path}`)
    })

    renderPath(`/admin/partners/${companyId}`)
    const table = await screen.findByRole('table', { name: 'Current Partner employees' })
    expect(table).toHaveTextContent('EMP-001')
    expect(table.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(screen.getByText('2026-09', { selector: 'dd' })).toBeVisible()
    expect(screen.queryByText(employee.importBatchId)).not.toBeInTheDocument()
    const history = screen.getByRole('table', { name: 'Employee import history' })
    const rows = within(history).getAllByRole('row').slice(1)
    expect(rows[1]).toHaveTextContent('Current')
    for (const index of [0, 2, 3]) expect(rows[index]).toHaveTextContent('Historical')
    expect(within(history).getAllByRole('button', { name: /View details/ })).toHaveLength(4)
  })

  it('shows no current snapshot without displaying historical employees and retains history', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    vi.mocked(api.apiRequest).mockImplementation(async (path) => {
      if (String(path).endsWith('/employees/current')) return { partnerCompanyId: companyId, effectiveMonth: '2026-09', authoritativeBatchId: null, employees: [] }
      if (String(path).endsWith('/employee-import-batches')) return [{ id: employee.importBatchId, partnerCompanyId: companyId, effectiveMonth: '2026-08', status: 'COMPLETED', validRowCount: 1, invalidRowCount: 0 }]
      if (String(path) === `/partner-companies/${companyId}`) return company
      throw new Error(`Unexpected path ${path}`)
    })

    renderPath(`/admin/partners/${companyId}`)
    expect(await screen.findByText(/No completed employee import is available for 2026-09/)).toBeVisible()
    expect(screen.queryByRole('table', { name: 'Current Partner employees' })).not.toBeInTheDocument()
    const history = screen.getByRole('table', { name: 'Employee import history' })
    expect(history).toHaveTextContent('2026-08')
    expect(history).toHaveTextContent('Historical')
    expect(history).not.toHaveTextContent('Current')
  })

  it('shows company and import commands only with read plus manage', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    renderPath(`/admin/partners/${companyId}`)
    expect(await screen.findByRole('button', { name: 'Save details' })).toBeVisible()
    expect(screen.getByLabelText('Upload CSV')).toBeChecked()
    expect(screen.getByLabelText('Partner Employee CSV')).toBeVisible()
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Enter manually'))
    expect(screen.getByRole('button', { name: 'Import employees' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Add employee row' })).toBeVisible()
  })

  it('renders the backend-ordered company list safely for a read-only actor', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read']))
    vi.mocked(api.apiRequest).mockImplementation(async (path) => {
      if (String(path) === '/partner-companies') return [{ ...company, status: 'FUTURE_STATE' }]
      throw new Error(`Unexpected path ${path}`)
    })

    renderPath('/admin/partners')

    expect(await screen.findByRole('heading', { name: 'Partner Companies' })).toBeVisible()
    expect(await screen.findByText('ACME')).toBeVisible()
    expect(screen.getByText('Status unavailable')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute('href', `/admin/partners/${companyId}`)
    expect(screen.queryByRole('button', { name: 'Create company' })).not.toBeInTheDocument()
  })

  it('creates a company only from the supported fields and refreshes the list', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    let listReads = 0
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if (String(path) === '/partner-companies' && !(options as RequestInit | undefined)?.method) {
        listReads += 1
        return []
      }
      if (String(path) === '/partner-companies' && (options as RequestInit).method === 'POST') return company
      throw new Error(`Unexpected path ${path}`)
    })
    renderPath('/admin/partners')
    const user = userEvent.setup()
    await screen.findByText('No Partner Companies are configured.')
    await user.type(screen.getByLabelText('Company code'), 'ACME')
    await user.type(screen.getByLabelText('Company name'), 'Acme Ltd')
    await user.clear(screen.getByLabelText('Salary Advance policy limit'))
    await user.type(screen.getByLabelText('Salary Advance policy limit'), '20000000')
    await user.click(screen.getByRole('button', { name: 'Create company' }))

    await waitFor(() => expect(listReads).toBeGreaterThan(1))
    const command = vi.mocked(api.apiRequest).mock.calls.find(([, options]) => (options as RequestInit | undefined)?.method === 'POST')
    expect(command?.[0]).toBe('/partner-companies')
    expect((command?.[1] as { body: unknown }).body).toEqual({
      companyCode: 'ACME', name: 'Acme Ltd', status: 'ACTIVE', salaryAdvancePolicyLimit: 20_000_000,
    })
  })

  it('shows a duplicate company code as an operator decision without the API message', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST') {
        throw new ApiError(409, 'PARTNER_COMPANY_CODE_ALREADY_EXISTS', 'Raw backend details', String(path), '2026-09-16T08:00:00Z')
      }
      return []
    })
    renderPath('/admin/partners')
    const user = userEvent.setup()
    await screen.findByText('No Partner Companies are configured.')
    await user.type(screen.getByLabelText('Company code'), 'ACME')
    await user.type(screen.getByLabelText('Company name'), 'Acme Ltd')
    await user.click(screen.getByRole('button', { name: 'Create company' }))

    expect(await screen.findByText(/company code is already in use/i)).toBeVisible()
    expect(document.body.textContent).not.toContain('Raw backend details')
  })

  it('keeps detail editing distinct and confirms availability-reducing status changes', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      const method = (options as RequestInit | undefined)?.method
      if (method === 'PUT') return { ...company, name: 'Updated Ltd' }
      if (method === 'POST' && String(path).endsWith('/status')) return { ...company, status: 'SUSPENDED' }
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return []
      if (String(path) === `/partner-companies/${companyId}`) return company
      if (String(path) === '/partner-companies') return [company]
      throw new Error(`Unexpected path ${path}`)
    })
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.clear(screen.getByLabelText('Company name'))
    await user.type(screen.getByLabelText('Company name'), 'Updated Ltd')
    await user.click(screen.getByRole('button', { name: 'Save details' }))
    expect(await screen.findByText('Company details updated.')).toBeVisible()
    const suspendedTrigger = screen.getByRole('button', { name: 'Set suspended' })
    await user.click(suspendedTrigger)
    let statusDialog = screen.getByRole('dialog', { name: 'Confirm Partner Company status' })
    expect(statusDialog).toBeVisible()
    expect(screen.getByText('Active → Suspended')).toBeVisible()
    expect(screen.getByText(/reduces future Salary Advance eligibility/i)).toBeVisible()
    expect(vi.mocked(api.apiRequest).mock.calls.some(([path]) => path === `/partner-companies/${companyId}/status`)).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(suspendedTrigger).toHaveFocus())
    expect(vi.mocked(api.apiRequest).mock.calls.some(([path]) => path === `/partner-companies/${companyId}/status`)).toBe(false)

    await user.click(suspendedTrigger)
    statusDialog = screen.getByRole('dialog', { name: 'Confirm Partner Company status' })
    await user.click(within(statusDialog).getByRole('button', { name: 'Set suspended' }))
    expect(await screen.findByText('Company status updated.')).toBeVisible()

    expect(vi.mocked(api.apiRequest).mock.calls.some(([path, options]) =>
      path === `/partner-companies/${companyId}` && (options as RequestInit | undefined)?.method === 'PUT')).toBe(true)
    expect(vi.mocked(api.apiRequest).mock.calls.some(([path, options]) =>
      path === `/partner-companies/${companyId}/status`
      && (options as RequestInit | undefined)?.method === 'POST'
      && JSON.stringify((options as { body?: unknown }).body) === JSON.stringify({ status: 'SUSPENDED' }))).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Set inactive' }))
    expect(screen.getByText('Active → Inactive')).toBeVisible()
    statusDialog = screen.getByRole('dialog', { name: 'Confirm Partner Company status' })
    await user.click(within(statusDialog).getByRole('button', { name: 'Set inactive' }))
    await waitFor(() => expect(vi.mocked(api.apiRequest).mock.calls.some(([path, options]) =>
      path === `/partner-companies/${companyId}/status`
      && JSON.stringify((options as { body?: unknown }).body) === JSON.stringify({ status: 'INACTIVE' }))).toBe(true))
  })

  it('keeps Partner Company reactivation direct', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    const suspendedCompany = { ...company, status: 'SUSPENDED' }
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST' && String(path).endsWith('/status')) return company
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return []
      if (String(path) === `/partner-companies/${companyId}`) return suspendedCompany
      if (String(path) === '/partner-companies') return [suspendedCompany]
      throw new Error(`Unexpected path ${path}`)
    })
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.click(screen.getByRole('button', { name: 'Set active' }))

    expect(screen.queryByRole('dialog', { name: 'Confirm Partner Company status' })).not.toBeInTheDocument()
    await waitFor(() => expect(vi.mocked(api.apiRequest).mock.calls.some(([path, options]) =>
      path === `/partner-companies/${companyId}/status`
      && JSON.stringify((options as { body?: unknown }).body) === JSON.stringify({ status: 'ACTIVE' }))).toBe(true))
  })

  it('shows a failed snapshot without replacing current employees and refreshes history', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    let employeeReads = 0
    let historyReads = 0
    let imported = false
    const newBatchId = '77777777-7777-4777-8777-777777777777'
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST' && String(path).endsWith('/employee-import-batches')) {
        imported = true
        return { importBatchId: newBatchId, partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'FAILED', validRowCount: 1, invalidRowCount: 1, rejections: [{ rowIndex: 2, errorCode: 'INVALID_SALARY_AMOUNT', reason: 'Salary amount must be nonnegative.' }] }
      }
      if (String(path).endsWith('/employees/current')) { employeeReads += 1; return snapshot }
      if (String(path).endsWith('/employee-import-batches')) { historyReads += 1; return imported ? [{ id: newBatchId, partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'FAILED', validRowCount: 1, invalidRowCount: 1 }] : [] }
      if (String(path) === `/partner-companies/${companyId}`) return company
      if (String(path) === '/partner-companies') return [company]
      throw new Error(`Unexpected path ${path}`)
    })
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.click(screen.getByLabelText('Enter manually'))
    await user.click(screen.getByRole('button', { name: 'Add employee row' }))
    expect(screen.getByText('Employee row 2')).toBeVisible()
    await user.click(screen.getAllByRole('button', { name: 'Remove row' })[1]!)
    expect(screen.queryByText('Employee row 2')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Effective month'), '2026-09')
    await user.type(screen.getByLabelText('Employee code'), 'EMP-NEW')
    await user.type(screen.getByLabelText('Identity reference'), 'ID-NEW')
    await user.clear(screen.getByLabelText('Salary amount'))
    await user.type(screen.getByLabelText('Salary amount'), '10000000')
    await user.clear(screen.getByLabelText('Salary Advance limit'))
    await user.type(screen.getByLabelText('Salary Advance limit'), '4000000')
    await user.click(screen.getByRole('button', { name: 'Import employees' }))

    expect(await screen.findByText('Employee roster was not replaced')).toBeVisible()
    expect(screen.getByText(/No employee rows were imported/)).toBeVisible()
    expect(screen.queryByText('Employee import completed.')).not.toBeInTheDocument()
    expect(screen.getByText(/Row 2: Salary must be a nonnegative amount/)).toBeVisible()
    await waitFor(() => {
      expect(employeeReads).toBeGreaterThan(1)
      expect(historyReads).toBeGreaterThan(1)
    })
    expect(screen.getByRole('table', { name: 'Current Partner employees' })).toHaveTextContent('EMP-001')
    expect(screen.getByRole('table', { name: 'Current Partner employees' })).not.toHaveTextContent('EMP-NEW')
    expect(screen.getByRole('table', { name: 'Employee import history' })).toHaveTextContent('Historical')
  })

  it('treats an idempotency conflict as definitive and does not offer exact retry', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST' && String(path).endsWith('/employee-import-batches')) {
        throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'The saved import cannot be retried. Refresh the current employee list and import history before starting another import.', String(path), '2026-09-16T08:00:00Z')
      }
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return []
      if (String(path) === `/partner-companies/${companyId}`) return company
      return [company]
    })
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.click(screen.getByLabelText('Enter manually'))
    await user.type(screen.getByLabelText('Effective month'), '2026-09')
    await user.type(screen.getByLabelText('Employee code'), 'EMP-NEW')
    await user.type(screen.getByLabelText('Identity reference'), 'ID-NEW')
    await user.click(screen.getByRole('button', { name: 'Import employees' }))

    expect(await screen.findByText('The saved import cannot be retried. Refresh the current employee list and import history before starting another import.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Retry this import' })).not.toBeInTheDocument()
  })

  it('renders a valid CSV review and sends structured JSON without the raw file', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    let submitted: unknown
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST' && String(path).endsWith('/employee-import-batches')) {
        submitted = (options as { body: unknown }).body
        return { importBatchId: '55555555-5555-4555-8555-555555555555', partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'COMPLETED', validRowCount: 1, invalidRowCount: 0, rejections: [] }
      }
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return []
      if (String(path) === `/partner-companies/${companyId}`) return company
      return [company]
    })
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.type(screen.getByLabelText('Effective month'), '2026-09')
    await user.upload(screen.getByLabelText('Partner Employee CSV'), new File(
      [`${csvHeaders}\n${csvRow}\n`],
      'partner-employees.csv',
      { type: 'text/csv' },
    ))

    expect(await screen.findByText('Selected file: partner-employees.csv')).toBeVisible()
    expect(screen.getByText('Total data rows').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText('Rows ready for import').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText('Rows requiring correction').nextElementSibling).toHaveTextContent('0')
    expect(screen.getByRole('table', { name: 'Partner Employee CSV preview' })).toHaveTextContent('EMP-NEW')
    expect(storedBrowserText()).not.toContain('EMP-NEW')
    expect(storedBrowserText()).not.toContain('ID-NEW')

    await user.click(screen.getByRole('button', { name: 'Import CSV rows' }))
    await screen.findByText('Employee import completed.')
    expect(submitted).toEqual({
      requestId: expect.any(String),
      effectiveMonth: '2026-09',
      rows: [{
        employeeCode: 'EMP-NEW', identityReference: 'ID-NEW', salaryAmount: 10_000_000,
        salaryAdvanceLimit: 4_000_000, employmentStatus: 'ACTIVE', active: true,
      }],
    })
    expect(submitted).not.toBeInstanceOf(FormData)
    expect(JSON.stringify(submitted)).not.toContain(csvHeaders)
  })

  it('shows client CSV shape problems and does not offer submission', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.upload(screen.getByLabelText('Partner Employee CSV'), new File(
      [`${csvHeaders}\nEMP-NEW,ID-SECRET,not-money,4000000,ACTIVE,true`],
      'invalid-partner-employees.csv',
      { type: 'text/csv' },
    ))

    expect(await screen.findByText('Data row 1 — Salary amount must be a nonnegative number.')).toBeVisible()
    expect(screen.getByText('Rows requiring correction').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByRole('table', { name: 'Partner Employee CSV preview' })).toHaveTextContent('Problem')
    expect(screen.getByRole('button', { name: 'Import CSV rows' })).toBeDisabled()
    expect(vi.mocked(api.apiRequest).mock.calls.every(([, options]) => (options as RequestInit | undefined)?.method !== 'POST')).toBe(true)
  })

  it('retains an unknown CSV import only in page memory and explicitly retries the exact request and rows', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('44444444-4444-4444-8444-444444444444')
    let attempts = 0
    const submitted: unknown[] = []
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST' && String(path).endsWith('/employee-import-batches')) {
        attempts += 1
        submitted.push((options as { body: unknown }).body)
        if (attempts === 1) throw new NetworkError('response lost')
        return { importBatchId: '55555555-5555-4555-8555-555555555555', partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'COMPLETED', validRowCount: 1, invalidRowCount: 0, rejections: [] }
      }
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return []
      if (String(path) === `/partner-companies/${companyId}`) return company
      return [company]
    })
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.type(screen.getByLabelText('Effective month'), '2026-09')
    await user.upload(screen.getByLabelText('Partner Employee CSV'), new File(
      [`${csvHeaders}\n${csvRow}`],
      'partner-employees.csv',
      { type: 'text/csv' },
    ))
    await user.click(await screen.findByRole('button', { name: 'Import CSV rows' }))
    expect(await screen.findByRole('heading', { name: 'We could not confirm the import' })).toBeVisible()
    expect(storedBrowserText()).not.toContain('EMP-NEW')
    expect(storedBrowserText()).not.toContain('ID-NEW')
    expect(screen.getByLabelText('Effective month')).toBeDisabled()
    expect(screen.getByLabelText('Partner Employee CSV')).toBeDisabled()
    expect(screen.getByLabelText('Enter manually')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Discard and start a new import' })).not.toBeInTheDocument()
    expect(screen.getByText(/leaving or reloading does not mean the import failed/i)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Retry this import' }))
    expect(await screen.findByText('Employee import completed.')).toBeVisible()
    await waitFor(() => expect(submitted).toHaveLength(2))
    expect(submitted[1]).toEqual(submitted[0])
    expect(submitted[0]).toMatchObject({ requestId: '44444444-4444-4444-8444-444444444444', effectiveMonth: '2026-09' })
  })

  it('treats an idempotency conflict during exact import recovery as definitive', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('44444444-4444-4444-8444-444444444444')
    let attempts = 0
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST' && String(path).endsWith('/employee-import-batches')) {
        attempts += 1
        if (attempts === 1) throw new NetworkError('response lost')
        throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'The saved import cannot be retried. Refresh the current employee list and import history before starting another import.', String(path), '2026-09-16T08:00:00Z')
      }
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return []
      if (String(path) === `/partner-companies/${companyId}`) return company
      return [company]
    })
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.click(screen.getByLabelText('Enter manually'))
    await user.type(screen.getByLabelText('Effective month'), '2026-09')
    await user.type(screen.getByLabelText('Employee code'), 'EMP-NEW')
    await user.type(screen.getByLabelText('Identity reference'), 'ID-NEW')
    await user.click(screen.getByRole('button', { name: 'Import employees' }))
    await user.click(await screen.findByRole('button', { name: 'Retry this import' }))

    expect(await screen.findByText('The saved import cannot be retried. Refresh the current employee list and import history before starting another import.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Retry this import' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Effective month')).toBeEnabled()
    expect(attempts).toBe(2)
  })

  it('bounds a large CSV preview while submitting every parsed row in order', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue(actor(['partner:read', 'partner:manage']))
    let submittedRows: unknown[] = []
    vi.mocked(api.apiRequest).mockImplementation(async (path, options) => {
      if ((options as RequestInit | undefined)?.method === 'POST' && String(path).endsWith('/employee-import-batches')) {
        submittedRows = (options as { body: { rows: unknown[] } }).body.rows
        return { importBatchId: '55555555-5555-4555-8555-555555555555', partnerCompanyId: companyId, effectiveMonth: '2026-09', status: 'COMPLETED', validRowCount: 30, invalidRowCount: 0, rejections: [] }
      }
      if (String(path).endsWith('/employees/current')) return snapshot
      if (String(path).endsWith('/employee-import-batches')) return []
      if (String(path) === `/partner-companies/${companyId}`) return company
      return [company]
    })
    const rows = Array.from({ length: 30 }, (_, index) => `EMP-${String(index + 1).padStart(3, '0')},ID-${index + 1},10000000,4000000,ACTIVE,true`)
    renderPath(`/admin/partners/${companyId}`)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Acme Ltd' })
    await user.type(screen.getByLabelText('Effective month'), '2026-09')
    await user.upload(screen.getByLabelText('Partner Employee CSV'), new File(
      [[csvHeaders, ...rows].join('\n')],
      'large-partner-import.csv',
      { type: 'text/csv' },
    ))

    expect(await screen.findByText('Showing the first 25 of 30 rows. The full parsed batch will be submitted.')).toBeVisible()
    expect(screen.getByRole('table', { name: 'Partner Employee CSV preview' }).querySelectorAll('tbody tr')).toHaveLength(25)
    await user.click(screen.getByRole('button', { name: 'Import CSV rows' }))
    await screen.findByText('Employee import completed.')
    expect(submittedRows).toHaveLength(30)
    expect(submittedRows[0]).toMatchObject({ employeeCode: 'EMP-001' })
    expect(submittedRows[29]).toMatchObject({ employeeCode: 'EMP-030' })
  })
})
