import { queryClient } from '@/app/providers/query-client'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppProviders } from '@/app/providers/AppProviders'
import { AuthSessionManager } from '@/features/auth/auth-session'
import { correctionErrorMessage } from '@/features/corrections/correction-presentation'
import { ApiError } from '@/lib/api'
import { createAuthApiMock, createTestAuthManager } from '@/test/auth'
import { stubDocumentDownload } from '@/test/document-download'

import { createTestRouter } from './router'

const applicationId = '10000000-0000-4000-8000-000000000001'
const secondApplicationId = '10000000-0000-4000-8000-000000000002'
const supportingTaskId = '20000000-0000-4000-8000-000000000001'
const replacementTaskId = '20000000-0000-4000-8000-000000000002'
const reviewTaskId = '20000000-0000-4000-8000-000000000003'
const correctionRequestId = '30000000-0000-4000-8000-000000000001'
const supportingItemId = '40000000-0000-4000-8000-000000000001'
const replacementItemId = '40000000-0000-4000-8000-000000000002'
const versionId = '50000000-0000-4000-8000-000000000001'

const summary = {
  loanApplicationId: applicationId,
  applicationNumber: 'UCL-20260831-000001',
  productCode: 'UNSECURED_CONSUMER_LOAN',
  productType: 'UNSECURED',
  requestedAmount: 8_000_000,
  requestedTermMonths: 6,
  status: 'RETURNED_FOR_REVISION',
  submittedAt: '2026-08-31T08:00:00',
  lifecycleActive: true,
  requiredAction: 'COMPLETE_CORRECTIONS',
}

const detail = {
  loanApplicationId: applicationId,
  applicationNumber: summary.applicationNumber,
  productCode: summary.productCode,
  productType: summary.productType,
  requestedAmount: summary.requestedAmount,
  requestedTermMonths: summary.requestedTermMonths,
  status: summary.status,
  submittedAt: summary.submittedAt,
}

const supportingTask = {
  correctionTaskId: supportingTaskId,
  correctionRequestId,
  status: 'OPEN',
  scope: 'SUPPORTING_DOCUMENT_UPLOAD',
  documentType: 'INCOME_PROOF',
  checklistItemId: supportingItemId,
  reasonCode: 'RECENT_PAYSLIP_REQUIRED',
  customerInstruction: 'Upload a recent payslip with the full filename kept readable on narrow screens.',
  createdAt: '2026-08-31T09:00:00',
  completedAt: null,
}

const replacementTask = {
  ...supportingTask,
  correctionTaskId: replacementTaskId,
  scope: 'DOCUMENT_REPLACEMENT',
  documentType: 'BANK_STATEMENT',
  checklistItemId: replacementItemId,
  reasonCode: 'DOCUMENT_REPLACEMENT_REQUIRED',
  customerInstruction: 'Replace the bank statement with a readable current version.',
}

const reviewTask = {
  ...supportingTask,
  correctionTaskId: reviewTaskId,
  scope: 'DOCUMENT_REVIEW',
  checklistItemId: replacementItemId,
  reasonCode: 'FUTURE_REASON',
  customerInstruction: 'Unexpected review instruction.',
}

const currentVersion = {
  documentVersionId: versionId,
  checklistItemId: replacementItemId,
  versionNumber: 1,
  originalFilename: 'a-very-long-bank-statement-filename-for-responsive-correction-review.pdf',
  mimeType: 'application/pdf',
  byteSize: 4096,
  uploadedAt: '2026-08-31T08:30:00',
}

const checklist = {
  checklistId: '60000000-0000-4000-8000-000000000001',
  loanApplicationId: applicationId,
  stage: 'CORRECTION',
  uploadComplete: false,
  processingReady: false,
  items: [
    { checklistItemId: supportingItemId, documentType: 'INCOME_PROOF', requirementStatus: 'REQUIRED', customerStatus: 'NOT_UPLOADED', uploadComplete: false, processingReady: false, currentVersion: null },
    { checklistItemId: replacementItemId, documentType: 'BANK_STATEMENT', requirementStatus: 'REQUIRED', customerStatus: 'REPLACEMENT_REQUESTED', uploadComplete: true, processingReady: false, currentVersion },
  ],
}

interface FixtureState {
  applications: Array<Record<string, unknown>>
  detail: Record<string, unknown>
  tasks: Array<Record<string, unknown>>
  checklist: typeof checklist
  indexFailureOnce?: boolean
  detailNotFound?: boolean
  taskQueryFailure?: boolean
  proofMissing?: boolean
  completionUncertainOnce?: boolean
  resubmissionUncertainOnce?: boolean
  cancellationUncertainOnce?: boolean
  taskCompleted?: boolean
  resubmitted?: boolean
  cancelled?: boolean
  indexReads: number
  completionBodies: Array<Record<string, string>>
  resubmissionBodies: Array<Record<string, string>>
  cancellationBodies: Array<Record<string, string>>
  uploadPosts: number
  checklistReads: number
  detailReads: number
  detailParseFailureAfterUpload?: boolean
  downloadFailure?: boolean
}

function state(overrides: Partial<FixtureState> = {}): FixtureState {
  return {
    applications: [summary, { ...summary, loanApplicationId: secondApplicationId, applicationNumber: 'APP-FUTURE-STATE', status: 'FUTURE_APPLICATION_STATUS', requiredAction: 'FUTURE_ACTION' }],
    detail,
    tasks: [supportingTask, replacementTask, reviewTask],
    checklist,
    indexReads: 0,
    completionBodies: [],
    resubmissionBodies: [],
    cancellationBodies: [],
    uploadPosts: 0,
    checklistReads: 0,
    detailReads: 0,
    ...overrides,
  }
}

function json(body: unknown, status = 200, requestId?: string) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(requestId ? { 'X-Request-ID': requestId } : {}) },
  })
}

function error(path: string, errorCode: string, status = 409) {
  return json({ timestamp: '2026-08-31T10:00:00Z', status, errorCode, message: `Safe ${errorCode} response.`, path }, status, 'support-reference-cp8')
}

function fixtureFetch(fixture: FixtureState) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.includes('/documents/') && url.endsWith('/content') && method === 'GET') {
      if (fixture.downloadFailure) return json({ timestamp: '2026-08-31T10:00:00Z', status: 500, errorCode: 'STORAGE_FAILURE', message: 'raw storage detail /private/correction', path: url }, 500, 'download-correction-ref')
      return new Response('%PDF current correction', { headers: { 'Content-Type': 'application/pdf' } })
    }
    if (url.endsWith(`/loan-applications/${applicationId}/corrections/tasks/${supportingTaskId}/complete`) && method === 'POST') {
      fixture.completionBodies.push(JSON.parse(String(init?.body)))
      if (fixture.completionUncertainOnce && fixture.completionBodies.length === 1) throw new TypeError('uncertain completion result')
      if (fixture.proofMissing) return error(url, 'CORRECTION_TASK_PROOF_MISSING')
      fixture.taskCompleted = true
      return json({ ...supportingTask, status: 'COMPLETED', completedAt: '2026-08-31T10:00:00' })
    }
    if (url.endsWith(`/loan-applications/${applicationId}/corrections/resubmit`) && method === 'POST') {
      fixture.resubmissionBodies.push(JSON.parse(String(init?.body)))
      if (fixture.resubmissionUncertainOnce && fixture.resubmissionBodies.length === 1) throw new TypeError('uncertain resubmission result')
      fixture.resubmitted = true
      return json({ correctionRequestId, loanApplicationId: applicationId, loanApplicationStatus: 'SUBMITTED', resubmissionRequestId: fixture.resubmissionBodies.at(-1)?.resubmissionRequestId, resubmittedAt: '2026-08-31T10:05:00' })
    }
    if (url.endsWith(`/loan-applications/${applicationId}/cancel`) && method === 'POST') {
      fixture.cancellationBodies.push(JSON.parse(String(init?.body)))
      if (fixture.cancellationUncertainOnce && fixture.cancellationBodies.length === 1) throw new TypeError('uncertain cancellation result')
      fixture.cancelled = true
      return json({ loanApplicationId: applicationId, resultingStatus: 'CANCELLED', cancelledAt: '2026-08-31T10:10:00', idempotentReplay: fixture.cancellationBodies.length > 1 })
    }
    if (url.includes('/documents/') && url.endsWith('/versions') && method === 'POST') {
      fixture.uploadPosts += 1
      return json({ ...currentVersion, documentVersionId: '70000000-0000-4000-8000-000000000001', checklistItemId: supportingItemId, originalFilename: 'uploaded.pdf', uploadedAt: '2026-08-31T10:00:00' }, 201)
    }
    if (url.endsWith(`/loan-applications/${applicationId}/corrections/tasks`) && method === 'GET') {
      if (fixture.taskQueryFailure) return error(url, 'QUERY_UNAVAILABLE', 400)
      return json(fixture.tasks.map((task) => task.correctionTaskId === supportingTaskId && fixture.taskCompleted ? { ...task, status: 'COMPLETED', completedAt: '2026-08-31T10:00:00' } : task))
    }
    if (url.endsWith(`/loan-applications/${applicationId}/documents`) && method === 'GET') {
      fixture.checklistReads += 1
      return json(fixture.checklist)
    }
    if (url.endsWith(`/loan-applications/${applicationId}`) && method === 'GET') {
      fixture.detailReads += 1
      if (fixture.detailNotFound) return error(url, 'LOAN_APPLICATION_NOT_FOUND', 404)
      if (fixture.detailParseFailureAfterUpload && fixture.uploadPosts > 0) {
        return json({ ...fixture.detail, requestedAmount: 'invalid-amount' })
      }
      if (fixture.cancelled) return json({ ...fixture.detail, status: 'CANCELLED' })
      if (fixture.resubmitted) return json({ ...fixture.detail, status: 'SUBMITTED' })
      return json(fixture.detail)
    }
    if (url.endsWith('/loan-applications') && method === 'GET') {
      fixture.indexReads += 1
      if (fixture.indexFailureOnce && fixture.indexReads === 1) return error(url, 'QUERY_UNAVAILABLE', 400)
      return json(fixture.applications.map((application) => application.loanApplicationId === applicationId && (fixture.resubmitted || fixture.cancelled) ? { ...application, status: fixture.cancelled ? 'CANCELLED' : 'SUBMITTED', requiredAction: 'NONE', lifecycleActive: !fixture.cancelled } : application))
    }
    throw new Error(`Unexpected request: ${method} ${url}`)
  }
}

function renderRoute(path: string, fixture: FixtureState) {
  const fetchMock = vi.fn(fixtureFetch(fixture))
  vi.stubGlobal('fetch', fetchMock)
  const router = createTestRouter([path])
  const authManager = createTestAuthManager()
  render(<AppProviders router={router} authManager={authManager} />)
  return { fetchMock, router, authManager }
}

afterEach(() => {
  queryClient.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('FE-CP8 application tracking', () => {
  it('renders the backend-ordered application index with safe status and real detail routes', async () => {
    renderRoute('/applications', state())
    expect(await screen.findByRole('heading', { name: 'Your applications' })).toHaveFocus()
    const links = await screen.findAllByRole('link', { name: 'View application' })
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `/applications/${applicationId}`,
      `/applications/${secondApplicationId}`,
    ])
    expect(screen.getByText('Status unavailable')).toBeVisible()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
    expect(screen.queryByText(/timeline/i)).not.toBeInTheDocument()
  })

  it('handles application index empty and error/retry states without invented controls', async () => {
    const user = userEvent.setup()
    const empty = state({ applications: [] })
    const first = renderRoute('/applications', empty)
    expect(await screen.findByText('No applications yet')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Explore products' })).toHaveAttribute('href', '/products')
    first.router.dispose()
    queryClient.clear()
    cleanup()

    const failed = state({ indexFailureOnce: true })
    renderRoute('/applications', failed)
    expect(await screen.findByText('Applications could not be loaded')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(summary.applicationNumber)).toBeVisible()
  })

  it('loads safe application detail, uses only the indexed action, and fabricates no timeline', async () => {
    let resolveDetail!: (value: Response) => void
    const pendingDetail = new Promise<Response>((resolve) => { resolveDetail = resolve })
    const fixture = state()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(`/loan-applications/${applicationId}`)) return pendingDetail
      return fixtureFetch(fixture)(input, init)
    })
    vi.stubGlobal('fetch', fetchMock)
    const router = createTestRouter([`/applications/${applicationId}`])
    render(<AppProviders router={router} authManager={createTestAuthManager()} />)

    expect(await screen.findByLabelText('Loading application details')).toBeVisible()
    resolveDetail(json(detail))
    expect(await screen.findByRole('heading', { name: summary.applicationNumber, level: 1 })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Review requested changes' })).toHaveAttribute('href', `/applications/${applicationId}/corrections`)
    expect(screen.queryByRole('heading', { name: /timeline/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/offer terms|contract details|staff notes/i)).not.toBeInTheDocument()
  })

  it('uses a generic concealed unavailable state for application 404', async () => {
    renderRoute(`/applications/${applicationId}`, state({ detailNotFound: true }))
    expect(await screen.findByRole('heading', { name: 'Application unavailable', level: 1 })).toBeVisible()
    expect(screen.getByText('This application could not be found or is not available to you.')).toBeVisible()
    expect(screen.queryByText('Safe LOAN_APPLICATION_NOT_FOUND response.')).not.toBeInTheDocument()
  })
})

describe('FE-CP8 Customer corrections', () => {
  it.each([false, true])('retrieves the current correction document without mutations (failure: %s)', async (downloadFailure) => {
    const user = userEvent.setup()
    const browser = stubDocumentDownload()
    const fixture = state({ downloadFailure })
    const { fetchMock, authManager } = renderRoute(`/applications/${applicationId}/corrections`, fixture)
    const button = await screen.findByRole('button', { name: 'Download document' })
    await user.click(button)
    if (downloadFailure) {
      expect(await screen.findByText("We couldn't download this document. Refresh the page and try again.")).toBeVisible()
      expect(screen.getByText('Support reference: download-correction-ref')).toBeVisible()
      expect(screen.queryByText(/raw storage detail|\/private\/correction/)).not.toBeInTheDocument()
      expect(browser.createObjectURL).not.toHaveBeenCalled()
    } else {
      await waitFor(() => expect(browser.downloads).toEqual([{ filename: currentVersion.originalFilename, url: 'blob:current-document' }]))
    }
    const contentRequests = fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/content'))
    expect(contentRequests).toHaveLength(1)
    expect(String(contentRequests[0]?.[0])).toContain(`/loan-applications/${applicationId}/documents/${replacementItemId}/versions/${versionId}/content`)
    expect(contentRequests[0]?.[1]).toMatchObject({ method: 'GET', cache: 'no-store' })
    expect(screen.getByText(currentVersion.originalFilename)).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Uploaded file · Version 1' })).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Mark as complete' })).toHaveLength(2)
    expect(fixture.uploadPosts).toBe(0)
    expect(fixture.completionBodies).toEqual([])
    expect(fixture.resubmissionBodies).toEqual([])
    expect(fixture.cancellationBodies).toEqual([])
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
    expect(authManager.getSnapshot().status).toBe('authenticated')
  })
  it('shows the current filename and version after replacement without completing the correction', async () => {
    const user = userEvent.setup()
    const browser = stubDocumentDownload()
    const fixture = state()
    const replacement = { ...currentVersion, documentVersionId: '70000000-0000-4000-8000-000000000001', versionNumber: 2, originalFilename: 'bản-thay-thế-sao-kê-ngân-hàng-rất-dài.pdf' }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(`/documents/${replacementItemId}/versions`) && init?.method === 'POST') {
        fixture.checklist = { ...checklist, items: checklist.items.map(item => item.checklistItemId === replacementItemId ? { ...item, currentVersion: replacement } : item) }
        return json(replacement, 201)
      }
      return fixtureFetch(fixture)(input, init)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<AppProviders router={createTestRouter([`/applications/${applicationId}/corrections`])} authManager={createTestAuthManager()} />)

    expect(await screen.findByText(currentVersion.originalFilename)).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Uploaded file · Version 1' })).toBeVisible()
    await user.upload(screen.getByLabelText('Choose replacement file'), new File(['%PDF'], replacement.originalFilename, { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Replace document' }))

    expect(await screen.findByRole('heading', { name: 'Uploaded file · Version 2' })).toBeVisible()
    expect(screen.getByText(replacement.originalFilename, { exact: true })).toBeVisible()
    expect(screen.queryByText(currentVersion.originalFilename)).not.toBeInTheDocument()
    expect(fixture.completionBodies).toEqual([])
    expect(screen.getAllByRole('button', { name: 'Mark as complete' })).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Download document' }))
    await waitFor(() => expect(browser.downloads).toEqual([{ filename: replacement.originalFilename, url: 'blob:current-document' }]))
    const requests = fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/content'))
    expect(requests).toHaveLength(1)
    expect(String(requests[0]?.[0])).toContain(`/documents/${replacementItemId}/versions/${replacement.documentVersionId}/content`)
    expect(requests[0]?.[1]?.method).toBe('GET')
    expect(fixture.completionBodies).toEqual([])
  })

  it('refetches checklist and application reads after a replacement upload', async () => {
    const user = userEvent.setup()
    const fixture = state()
    const { authManager } = renderRoute(`/applications/${applicationId}/corrections`, fixture)
    await screen.findByLabelText('Choose replacement file')
    expect(fixture.checklistReads).toBe(1)
    expect(fixture.detailReads).toBe(1)
    expect(fixture.indexReads).toBe(1)

    await user.upload(screen.getByLabelText('Choose replacement file'),
      new File(['%PDF'], 'replacement.pdf', { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Replace document' }))

    await waitFor(() => expect(fixture.uploadPosts).toBe(1))
    await waitFor(() => {
      expect(fixture.checklistReads).toBeGreaterThan(1)
      expect(fixture.detailReads).toBeGreaterThan(1)
      expect(fixture.indexReads).toBeGreaterThan(1)
    })
    expect(screen.getByRole('heading', { name: 'Update your application' })).toBeVisible()
    expect(authManager.getSnapshot().status).toBe('authenticated')
  })

  it('keeps a post-upload detail parse failure local to the resource', async () => {
    const user = userEvent.setup()
    const fixture = state({ detailParseFailureAfterUpload: true })
    const { authManager } = renderRoute(`/applications/${applicationId}/corrections`, fixture)
    await screen.findByLabelText('Choose replacement file')

    await user.upload(screen.getByLabelText('Choose replacement file'),
      new File(['%PDF'], 'replacement.pdf', { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Replace document' }))

    expect(await screen.findByText('Application details could not be loaded')).toBeVisible()
    expect(screen.queryByText('We could not check your session')).not.toBeInTheDocument()
    expect(authManager.getSnapshot().status).toBe('authenticated')
  })

  it('describes a state conflict without claiming the application changed', () => {
    const message = correctionErrorMessage(new ApiError({
      status: 409,
      errorCode: 'SYSTEM_STATE_CONFLICT',
      message: 'Safe system conflict.',
    }), 'Fallback message.')

    expect(message).toBe("We couldn't confirm the latest application status. Review the latest information and try again if needed.")
    expect(message).not.toMatch(/application changed/i)
  })

  it('composes upload/replacement from the existing document flow and renders Staff/unknown work read-only', async () => {
    const user = userEvent.setup()
    const fixture = state()
    renderRoute(`/applications/${applicationId}/corrections`, fixture)

    expect(await screen.findByRole('heading', { name: 'Update your application' })).toHaveFocus()
    expect(await screen.findByText(supportingTask.customerInstruction)).toBeVisible()
    expect(screen.getByText(replacementTask.customerInstruction)).toBeVisible()
    expect(screen.getByText('Reason unavailable')).toBeVisible()
    expect(screen.getByText('Action unavailable')).toBeVisible()
    expect(screen.getByLabelText('Choose file')).toBeVisible()
    expect(screen.getByLabelText('Choose replacement file')).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Mark as complete' })).toHaveLength(2)

    await user.upload(screen.getByLabelText('Choose file'), new File(['%PDF'], 'uploaded.pdf', { type: 'application/pdf' }))
    await user.click(screen.getByRole('button', { name: 'Upload document' }))
    expect(await screen.findByText('Document uploaded')).toBeVisible()
    expect(fixture.uploadPosts).toBe(1)
    expect(fixture.completionBodies).toHaveLength(0)
    expect(screen.getAllByText('Open').length).toBeGreaterThan(0)
  })

  it('keeps proof-missing tasks open and refreshes authoritative state', async () => {
    const user = userEvent.setup()
    const fixture = state({ proofMissing: true, tasks: [supportingTask] })
    renderRoute(`/applications/${applicationId}/corrections`, fixture)
    await user.click(await screen.findByRole('button', { name: 'Mark as complete' }))
    expect(await screen.findByText(/required document is not ready/i)).toBeVisible()
    expect(screen.getByText('Open')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Mark as complete' })).toBeVisible()
  })

  it('reuses one completion identity after an uncertain result and completes only from returned task state', async () => {
    const user = userEvent.setup()
    const fixture = state({ completionUncertainOnce: true, tasks: [supportingTask] })
    renderRoute(`/applications/${applicationId}/corrections`, fixture)
    await user.click(await screen.findByRole('button', { name: 'Mark as complete' }))
    expect(await screen.findByText(/Refresh your requested changes before trying again/i)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Mark as complete' }))
    expect(await screen.findByText('This requested change is complete.')).toBeVisible()
    expect(fixture.completionBodies).toHaveLength(2)
    expect(fixture.completionBodies[0]?.completionRequestId).toBe(fixture.completionBodies[1]?.completionRequestId)
  })

  it('offers resubmission only when all returned tasks are completed and the backend action still requires corrections', async () => {
    const user = userEvent.setup()
    const completedTask = { ...supportingTask, status: 'COMPLETED', completedAt: '2026-08-31T10:00:00' }
    const fixture = state({ tasks: [completedTask], resubmissionUncertainOnce: true })
    const { router } = renderRoute(`/applications/${applicationId}/corrections`, fixture)
    const resubmit = await screen.findByRole('button', { name: 'Submit updates' })
    await user.click(resubmit)
    expect(await screen.findByText(/Check your application status before submitting your updates again/i)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Submit updates' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/applications/${applicationId}`))
    expect(await screen.findByText('Updates submitted')).toBeVisible()
    expect(screen.getByText(/current application status: Submitted/i)).toBeVisible()
    expect(fixture.resubmissionBodies).toHaveLength(2)
    expect(fixture.resubmissionBodies[0]?.resubmissionRequestId).toBe(fixture.resubmissionBodies[1]?.resubmissionRequestId)
  })

  it('shows a calm waiting state and no resubmit when Customer tasks are complete but requiredAction is NONE', async () => {
    const completedTask = { ...supportingTask, status: 'COMPLETED', completedAt: '2026-08-31T10:00:00' }
    renderRoute(`/applications/${applicationId}/corrections`, state({ applications: [{ ...summary, requiredAction: 'NONE' }], tasks: [completedTask] }))
    expect(await screen.findByText('All requested changes are complete')).toBeVisible()
    expect(screen.getByText('This requested change has been completed. No further upload is needed for this change.')).toBeVisible()
    expect(screen.queryByText('Upload the requested supporting document, then mark this change as complete.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Submit updates' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Staff work is pending/i)).not.toBeInTheDocument()
  })

  it('keeps correction query errors visible with an explicit retry', async () => {
    renderRoute(`/applications/${applicationId}/corrections`, state({ taskQueryFailure: true }))
    expect(await screen.findByText('Requested changes could not be loaded')).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0)
  })
})

describe('FE-CP8 narrow cancellation', () => {
  it.each([
    ['SALARY_ADVANCE', 'RETURNED_FOR_REVISION', true],
    ['UNSECURED_CONSUMER_LOAN', 'RETURNED_FOR_REVISION', true],
    ['COLLATERAL_LOAN', 'RETURNED_FOR_REVISION', false],
    ['UNSECURED_CONSUMER_LOAN', 'UNDER_REVIEW', false],
  ])('uses product %s and status %s without widening cancellation', async (productCode, status, visible) => {
    renderRoute(`/applications/${applicationId}/corrections`, state({ detail: { ...detail, productCode, status } }))
    await screen.findByText(supportingTask.customerInstruction)
    expect(Boolean(screen.queryByRole('button', { name: 'Cancel application' }))).toBe(visible)
  })

  it('confirms cancellation, reuses its identity after uncertainty, and navigates to returned CANCELLED state', async () => {
    const user = userEvent.setup()
    const fixture = state({ tasks: [supportingTask], cancellationUncertainOnce: true })
    const { router } = renderRoute(`/applications/${applicationId}/corrections`, fixture)
    const trigger = await screen.findByRole('button', { name: 'Cancel application' })
    await user.click(trigger)
    const restoreFocus = vi.spyOn(trigger, 'focus')
    await user.click(within(await screen.findByRole('dialog', { name: 'Cancel this application?' })).getByRole('button', { name: 'Keep application' }))
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(restoreFocus).toHaveBeenCalledWith({ preventScroll: true })
    expect(fixture.cancellationBodies).toHaveLength(0)
    restoreFocus.mockRestore()
    await user.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this application?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel application' }))
    expect(await within(dialog).findByText(/Check your application status before trying to cancel again/i)).toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel application' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/applications/${applicationId}`))
    expect(await screen.findByText('Application cancelled')).toBeVisible()
    expect(screen.getByText(/current application status: Cancelled/i)).toBeVisible()
    expect(fixture.cancellationBodies).toHaveLength(2)
    expect(fixture.cancellationBodies[0]?.requestId).toBe(fixture.cancellationBodies[1]?.requestId)
  })
})

describe('FE-CP8 route protection', () => {
  it('shows session recovery only when bootstrap refresh genuinely fails', async () => {
    const api = createAuthApiMock()
    vi.mocked(api.refresh).mockRejectedValue(new ApiError({
      status: 503, errorCode: 'SERVICE_TEMPORARILY_UNAVAILABLE', message: 'Unavailable.',
    }))
    const router = createTestRouter([`/applications/${applicationId}/corrections`])
    render(<AppProviders router={router} authManager={new AuthSessionManager(api, vi.fn())} />)

    expect(await screen.findByRole('heading', { name: 'We could not check your session' })).toBeVisible()
    expect(screen.getByText('Session check interrupted')).toBeVisible()
    expect(api.refresh).toHaveBeenCalledOnce()
  })

  it.each([
    '/applications',
    `/applications/${applicationId}`,
    `/applications/${applicationId}/corrections`,
  ])('keeps %s behind Customer authentication', async (path) => {
    const api = createAuthApiMock()
    vi.mocked(api.refresh).mockRejectedValue(new ApiError({ status: 401, errorCode: 'INVALID_REFRESH_TOKEN', message: 'Invalid refresh token.' }))
    const router = createTestRouter([path])
    render(<AppProviders router={router} authManager={new AuthSessionManager(api, vi.fn())} />)
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible()
    expect(router.state.location.pathname).toBe('/login')
  })
})


describe('Staff-assisted application tracking and corrections', () => {
  it.each(['NONE', 'REVIEW_APPROVED_OFFER'])('uses Staff guidance on detail even with indexed requiredAction %s', async (requiredAction) => {
    renderRoute(`/applications/${applicationId}`, state({ detail: { ...detail, originationChannel: 'STAFF_ASSISTED' }, applications: [{ ...summary, originationChannel: 'STAFF_ASSISTED', requiredAction }] }))
    expect(await screen.findByText('Application handled with Meridian staff')).toBeVisible()
    expect(screen.getByText(/Contact your Loan Officer if you need to update it/)).toBeVisible()
    expect(screen.queryByText('There is nothing you need to do for this application right now.')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Review offer|Review requested changes|Upload documents|Review contract/ })).not.toBeInTheDocument()
  })

  it('preserves the digital no-action detail state', async () => {
    renderRoute(`/applications/${applicationId}`, state({ applications: [{ ...summary, requiredAction: 'NONE' }] }))
    expect(await screen.findByText('There is nothing you need to do for this application right now.')).toBeVisible()
    expect(screen.queryByText('Application handled with Meridian staff')).not.toBeInTheDocument()
  })

  it('waits for channel then shows guidance without querying Customer tasks or documents', async () => {
    let resolveDetail!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { resolveDetail = resolve })
    const fixture = state({ detail: { ...detail, originationChannel: 'STAFF_ASSISTED' } })
    // Cached contradictory digital data must not make the Staff-assisted page actionable.
    queryClient.setQueryData(['corrections', 'tasks', applicationId], [supportingTask])
    queryClient.setQueryData(['documents', 'checklist', applicationId], checklist)
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith(`/loan-applications/${applicationId}`) ? pending : fixtureFetch(fixture)(input, init))
    vi.stubGlobal('fetch', fetchMock)
    render(<AppProviders router={createTestRouter([`/applications/${applicationId}/corrections`])} authManager={createTestAuthManager()} />)
    expect(await screen.findByLabelText('Loading application details')).toBeVisible()
    expect(fetchMock.mock.calls.some(([input]) => /corrections\/tasks|\/documents$/.test(String(input)))).toBe(false)
    resolveDetail(json(fixture.detail))
    expect(await screen.findByText(/Requested updates for this application are coordinated through Meridian staff/)).toBeVisible()
    expect(screen.getByText(/Contact your Loan Officer if you need help with the next step/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /Mark as complete|Submit updates|Cancel application|Upload document|Replace document/ })).not.toBeInTheDocument()
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(fetchMock.mock.calls.some(([input]) => /corrections\/tasks|\/documents$/.test(String(input)))).toBe(false)
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
    expect(fixture.completionBodies).toEqual([])
    expect(fixture.resubmissionBodies).toEqual([])
    expect(fixture.cancellationBodies).toEqual([])
  })
})
