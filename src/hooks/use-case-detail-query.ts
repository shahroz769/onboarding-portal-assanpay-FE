import { useEffect } from 'react'
import {
  queryOptions,
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import type { InfiniteData, QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import {
  advanceStage,
  closeUnsuccessful,
  confirmCaseEmailDelivered,
  createCaseComment,
  fetchCaseComments,
  fetchCaseDetail,
  fetchCaseHistory,
  markLiveLimitsApplied,
  moveCaseBackToWorking,
  regenerateResubmissionLink,
  saveMidCreationDetails,
  saveFieldReviews,
  saveDocumentReviewSubMerchant,
  saveWordpressWebsiteCase,
  sendAgreementEmail,
  sendMidCreationEmail,
  sendForResubmission,
  takeOwnership,
  uploadAgreementFinalAgreement,
  uploadReceivedAgreement,
  uploadSubMerchantEmailProof,
  uploadSubMerchantFinalForm,
  fetchResubmissionEmailPreview,
  confirmResubmissionEmailManual,
  fetchAgreementEmailPreview,
  confirmAgreementEmailManual,
  fetchMidCreationEmailPreview,
  confirmMidCreationEmailManual,
  sendLiveEmail,
  fetchLiveEmailPreview,
  confirmLiveEmailManual,
  generatePortalPasswordCode,
  revealPortalPasswordCode,
  revealPortalApiCredentials,
  savePortalApiCredentials,
} from '#/apis/cases'
import type {
  CaseTransitionResult,
  ManualCommunicationChannel,
} from '#/apis/cases'
import { useAuth } from '#/features/auth/auth-client'
import { getApiErrorMessage } from '#/lib/get-api-error-message'
import { merchantDetailKey } from '#/hooks/use-merchants-query'
import type {
  CaseDetail,
  CloseUnsuccessfulInput,
  CreateCommentInput,
  SaveFieldReviewsInput,
  SaveDocumentReviewSubMerchantInput,
  SendMidCreationEmailInput,
  SendLiveEmailInput,
  SaveMidCreationDetailsInput,
  EmailRecipientSelection,
  EmailRecipientType,
  CaseListResponse,
  Queue,
  QueueWorkflowType,
} from '#/schemas/cases.schema'
import { CASES_KEY, QUEUES_KEY } from './use-cases-query'
import { userDirectoryQueryOptions } from './use-users-query'
import {
  emailSendingModeQueryOptions,
  limitsAndMdrQueryOptions,
  merchantPortalQueryOptions,
} from './use-configuration-query'

export const CASE_DETAIL_KEY = ['case-detail'] as const
export const CASE_COMMENTS_KEY = ['case-comments'] as const
export const CASE_HISTORY_KEY = ['case-history'] as const
const CASE_DETAIL_STALE_TIME = 30_000

// Email delivery status (Resend webhooks) isn't polled: the server pushes a
// case-email-status signal on the notifications stream, which refreshes the
// case detail and history (see NotificationsProvider).
export function caseDetailQueryOptions(caseId: string) {
  return queryOptions({
    queryKey: [...CASE_DETAIL_KEY, caseId],
    queryFn: () => fetchCaseDetail(caseId),
    enabled: !!caseId,
    staleTime: CASE_DETAIL_STALE_TIME,
  })
}

export function caseCommentsQueryOptions(caseId: string) {
  return queryOptions({
    queryKey: [...CASE_COMMENTS_KEY, caseId],
    queryFn: () => fetchCaseComments(caseId),
    enabled: !!caseId,
    staleTime: CASE_DETAIL_STALE_TIME,
  })
}

export function caseHistoryQueryOptions(caseId: string) {
  return queryOptions({
    queryKey: [...CASE_HISTORY_KEY, caseId],
    queryFn: () => fetchCaseHistory(caseId),
    enabled: !!caseId,
    staleTime: CASE_DETAIL_STALE_TIME,
  })
}

/**
 * The case's workflow from data already in the cache: its row in a loaded
 * cases list gives the queue, and the loaded queues give the workflow.
 * Undefined when the case wasn't listed (e.g. a link opened directly).
 */
function cachedCaseWorkflowType(queryClient: QueryClient, caseId: string) {
  let queueId: string | undefined
  for (const [, data] of queryClient.getQueriesData<
    InfiniteData<CaseListResponse>
  >({ queryKey: CASES_KEY })) {
    queueId = data?.pages
      ?.flatMap((page) => page.cases ?? [])
      .find((item) => item.id === caseId)?.queueId
    if (queueId) break
  }
  if (!queueId) return undefined

  for (const [, queues] of queryClient.getQueriesData<Queue[]>({
    queryKey: QUEUES_KEY,
  })) {
    const queue = Array.isArray(queues)
      ? queues.find((item) => item.id === queueId)
      : undefined
    if (queue) return queue.workflowType
  }
  return undefined
}

/**
 * Starts the case page's data from its route loader, as navigation begins:
 * comments, history and the user directory in parallel with the case. The
 * workflow's configuration starts with them too when the cache already knows
 * the case's workflow (opened from a cases list), otherwise as soon as the
 * case says which workflow it is in. Resolves with the case; a failed case
 * request rejects into the route's errorComponent.
 *
 * `onCachedWorkflowType` runs before the case request is awaited when the
 * cache already knows the workflow, so the route can start downloading the
 * workflow's renderer alongside the requests instead of after them.
 */
export async function loadCaseDetailPage(
  queryClient: QueryClient,
  caseId: string,
  onCachedWorkflowType?: (workflowType: QueueWorkflowType) => void,
) {
  void queryClient.prefetchQuery(caseCommentsQueryOptions(caseId))
  void queryClient.prefetchQuery(caseHistoryQueryOptions(caseId))
  void queryClient.prefetchQuery(userDirectoryQueryOptions())
  const knownWorkflowType = cachedCaseWorkflowType(queryClient, caseId)
  if (knownWorkflowType) {
    onCachedWorkflowType?.(knownWorkflowType)
    prefetchCaseWorkflowConfiguration(queryClient, knownWorkflowType)
  }
  const detail = await queryClient.ensureQueryData(
    caseDetailQueryOptions(caseId),
  )
  if (detail.queue.workflowType) {
    prefetchCaseWorkflowConfiguration(queryClient, detail.queue.workflowType)
  }
  return detail
}

/**
 * The case page's data, already started by loadCaseDetailPage. Refetches keep
 * showing the current case; the configuration prefetch follows the workflow
 * if a transition moves the case to another one.
 */
export function useCaseDetailPageQuery(caseId: string) {
  const queryClient = useQueryClient()
  const query = useSuspenseQuery(caseDetailQueryOptions(caseId))
  const workflowType = query.data.queue.workflowType

  useEffect(() => {
    if (workflowType) {
      prefetchCaseWorkflowConfiguration(queryClient, workflowType)
    }
  }, [queryClient, workflowType])

  return query
}

function prefetchCaseWorkflowConfiguration(
  queryClient: QueryClient,
  workflowType: string,
) {
  if (
    workflowType === 'testing' ||
    workflowType === 'live' ||
    workflowType === 'agreement' ||
    workflowType === 'document_review'
  ) {
    void queryClient.prefetchQuery(emailSendingModeQueryOptions())
  }

  if (workflowType === 'testing' || workflowType === 'live') {
    void queryClient.prefetchQuery(limitsAndMdrQueryOptions())
  }

  if (workflowType === 'live') {
    void queryClient.prefetchQuery(merchantPortalQueryOptions())
  }
}

export function invalidateCaseWorkflowQueries(
  queryClient: QueryClient,
  caseId: string,
) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: [...CASE_DETAIL_KEY, caseId],
    }),
    queryClient.invalidateQueries({
      queryKey: [...CASE_HISTORY_KEY, caseId],
    }),
    queryClient.invalidateQueries({ queryKey: CASES_KEY }),
  ])
}

function invalidateCaseDetailQueries(queryClient: QueryClient, caseId: string) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: [...CASE_DETAIL_KEY, caseId],
    }),
    queryClient.invalidateQueries({
      queryKey: [...CASE_HISTORY_KEY, caseId],
    }),
  ])
}

function applyCaseTransition(
  queryClient: QueryClient,
  caseId: string,
  transition: CaseTransitionResult,
  owner?: { id: string; name: string },
) {
  queryClient.setQueryData<CaseDetail>(
    [...CASE_DETAIL_KEY, caseId],
    (current) => {
      if (!current) return current

      const currentStage =
        current.stages.find(
          (stage) => stage.id === transition.currentStageId,
        ) ?? current.currentStage

      return {
        ...current,
        case: {
          ...current.case,
          status: transition.status,
          closeOutcome: transition.closeOutcome,
          closeReason: transition.closeReason,
          closedAt: transition.closedAt,
          slaBreached: transition.slaBreached,
          updatedAt: transition.updatedAt,
        },
        currentStage,
        owner:
          transition.ownerId === null
            ? null
            : owner?.id === transition.ownerId
              ? owner
              : current.owner,
      }
    },
  )
}

export function useTakeOwnership(caseId: string) {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: () => takeOwnership(caseId),
    onSuccess: (transition) => {
      applyCaseTransition(
        queryClient,
        caseId,
        transition,
        user ? { id: user.id, name: user.name } : undefined,
      )
      toast.success('Ownership taken successfully')
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, 'Failed to take ownership'))
    },
    onSettled: () => {
      void invalidateCaseWorkflowQueries(queryClient, caseId)
    },
  })
}

export function useAdvanceStage(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: () => advanceStage(caseId),
    onSuccess: (transition) => {
      applyCaseTransition(queryClient, caseId, transition)
      toast.success('Stage advanced successfully')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to advance stage'))
    },
    onSettled: () => {
      void invalidateCaseWorkflowQueries(queryClient, caseId)
    },
  })
}

export function useSaveFieldReviews(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: SaveFieldReviewsInput) =>
      saveFieldReviews(caseId, input),
    onSuccess: async () => {
      await invalidateCaseDetailQueries(queryClient, caseId)
      toast.success('Field reviews saved')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to save field reviews'))
    },
  })
}

export function useUploadReceivedAgreement(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (file: File) => uploadReceivedAgreement({ caseId, file }),
    onSuccess: () => {
      toast.success('Received Agreement uploaded')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: CASES_KEY })
    },
    onError: (error: unknown) => {
      toast.error(
        getApiErrorMessage(error, 'Failed to upload received Agreement'),
      )
    },
  })
}

export function useSaveDocumentReviewSubMerchant(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: SaveDocumentReviewSubMerchantInput) =>
      saveDocumentReviewSubMerchant(caseId, input),
    onSuccess: () => {
      toast.success('Sub-merchants saved')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to save sub-merchants'))
    },
  })
}

export function useMoveCaseBackToWorking(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: () => moveCaseBackToWorking(caseId),
    onSuccess: () => {
      toast.success('Case moved back to Working')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to move the case'))
    },
    onSettled: () => {
      void invalidateCaseWorkflowQueries(queryClient, caseId)
    },
  })
}

export function useConfirmCaseEmailDelivered(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (emailLogId: string) =>
      confirmCaseEmailDelivered(caseId, emailLogId),
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to confirm delivery'))
    },
    onSettled: () => {
      void invalidateCaseWorkflowQueries(queryClient, caseId)
    },
  })
}

export function useCloseUnsuccessful(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: CloseUnsuccessfulInput) =>
      closeUnsuccessful(caseId, input),
    onSuccess: (transition) => {
      applyCaseTransition(queryClient, caseId, transition)
      toast.success('Case closed')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to close case'))
    },
    onSettled: () => {
      void invalidateCaseWorkflowQueries(queryClient, caseId)
    },
  })
}

export function useCreateComment(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: CreateCommentInput) => createCaseComment(caseId, input),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: [...CASE_COMMENTS_KEY, caseId],
      })
    },
    onError: (error) => {
      // The composer keeps its text on failure, so say so.
      toast.error(getApiErrorMessage(error, 'Unable to post comment'), {
        description: 'Your draft is kept, so you can try again.',
      })
    },
  })
}

export function useSendForResubmission(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: EmailRecipientSelection) =>
      sendForResubmission(caseId, input),
    onSuccess: async (data) => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)

      if (data.status === 'sent') {
        toast.success('Email sent — case moved to Awaiting Merchant')
      } else {
        toast.error(
          data.error
            ? `Failed to send email: ${data.error}`
            : 'Failed to send resubmission email',
        )
      }
    },
    onError: (error: unknown) => {
      toast.error(
        getApiErrorMessage(error, 'Failed to send resubmission email'),
      )
    },
  })
}

export function useRegenerateResubmissionLink(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: () => regenerateResubmissionLink(caseId),
    onSuccess: async () => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)
      toast.success('New resubmission link generated')
    },
    onError: (error: unknown) => {
      toast.error(
        getApiErrorMessage(error, 'Failed to regenerate resubmission link'),
      )
    },
  })
}

export function useUploadSubMerchantFinalForm(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: { file: File; subMerchantKey: string }) =>
      uploadSubMerchantFinalForm({
        caseId,
        file: input.file,
        subMerchantKey: input.subMerchantKey,
      }),
    onSuccess: () => {
      toast.success('Final Form uploaded')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to upload Final Form'))
    },
  })
}

export function useUploadSubMerchantEmailProof(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: { file: File }) =>
      uploadSubMerchantEmailProof({ caseId, file: input.file }),
    onSuccess: () => {
      toast.success('Email proof uploaded')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to upload email proof'))
    },
  })
}

export function useUploadAgreementFinalAgreement(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: { file: File }) =>
      uploadAgreementFinalAgreement({
        caseId,
        file: input.file,
      }),
    onSuccess: () => {
      toast.success('Final Agreement uploaded')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to upload Final Agreement'))
    },
  })
}

export function useSendAgreementEmail(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (
      input: { remarks?: string | null } & EmailRecipientSelection,
    ) => sendAgreementEmail(caseId, input),
    onSuccess: async (data) => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)

      if (data.status === 'sent') {
        toast.success('Agreement email sent')
      } else {
        toast.error(
          data.error
            ? `Failed to send agreement email: ${data.error}`
            : 'Failed to send agreement email',
        )
      }
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to send agreement email'))
    },
  })
}

export function useSendMidCreationEmail(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: SendMidCreationEmailInput) =>
      sendMidCreationEmail(caseId, input),
    onSuccess: async (data) => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)

      if (data.status === 'sent') {
        toast.success('MID credentials email sent')
      } else {
        toast.error(
          data.error
            ? `Failed to send MID credentials: ${data.error}`
            : 'Failed to send MID credentials',
        )
      }
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to send MID credentials'))
    },
  })
}

export function useSendLiveEmail(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: SendLiveEmailInput) => sendLiveEmail(caseId, input),
    onSuccess: async (data) => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)

      if (data.status === 'sent') {
        toast.success('Live email sent')
      } else {
        toast.error(
          data.error
            ? `Failed to send live email: ${data.error}`
            : 'Failed to send live email',
        )
      }
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to send live email'))
    },
  })
}

export function useFetchResubmissionEmailPreview(caseId: string) {
  return useMutation({
    mutationFn: (input: EmailRecipientSelection) =>
      fetchResubmissionEmailPreview(caseId, input),
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to load email preview'))
    },
  })
}

export function useConfirmResubmissionEmailManual(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      tokenId: string
      file: File
      channel?: ManualCommunicationChannel
      recipientEmailType: EmailRecipientType
    }) => confirmResubmissionEmailManual({ caseId, ...input }),
    onSuccess: async () => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)
      toast.success('Resubmission email marked as sent')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to confirm manual email'))
    },
  })
}

export function useFetchAgreementEmailPreview(caseId: string) {
  return useMutation({
    mutationFn: (
      input: { remarks?: string | null } & EmailRecipientSelection,
    ) => fetchAgreementEmailPreview(caseId, input),
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to load email preview'))
    },
  })
}

export function useConfirmAgreementEmailManual(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      tokenId: string
      remarks?: string | null
      file: File
      channel?: ManualCommunicationChannel
      recipientEmailType: EmailRecipientType
    }) => confirmAgreementEmailManual({ caseId, ...input }),
    onSuccess: async () => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)
      toast.success('Agreement email marked as sent')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to confirm manual email'))
    },
  })
}

export function useFetchMidCreationEmailPreview(caseId: string) {
  return useMutation({
    mutationFn: (input: SendMidCreationEmailInput) =>
      fetchMidCreationEmailPreview(caseId, input),
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to load email preview'))
    },
  })
}

export function useConfirmMidCreationEmailManual(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (
      input: {
        tokenId: string
        file: File
        channel?: ManualCommunicationChannel
      } & SendMidCreationEmailInput,
    ) => confirmMidCreationEmailManual({ caseId, ...input }),
    onSuccess: async () => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)
      toast.success('MID credentials email marked as sent')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to confirm manual email'))
    },
  })
}

export function useFetchLiveEmailPreview(caseId: string) {
  return useMutation({
    mutationFn: (input: SendLiveEmailInput) =>
      fetchLiveEmailPreview(caseId, input),
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to load email preview'))
    },
  })
}

export function useConfirmLiveEmailManual(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (
      input: {
        tokenId: string
        file: File
        channel?: ManualCommunicationChannel
      } & SendLiveEmailInput,
    ) => confirmLiveEmailManual({ caseId, ...input }),
    onSuccess: async () => {
      await invalidateCaseWorkflowQueries(queryClient, caseId)
      toast.success('Live email marked as sent')
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to confirm manual email'))
    },
  })
}

// Mutations rather than queries, so the code never sits in the query cache.
export function useRevealPortalPasswordCode(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => revealPortalPasswordCode(caseId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to reveal the code'))
    },
  })
}

export function useGeneratePortalPasswordCode(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => generatePortalPasswordCode(caseId),
    onSuccess: () => {
      toast.success('Portal password code generated')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to generate the code'))
    },
  })
}

// gcTime 0 drops the submitted values from the mutation cache as soon as the
// component stops observing; callers also reset() after success.
export function useSavePortalApiCredentials(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { apiKey: string; apiSecret: string }) =>
      savePortalApiCredentials(caseId, input),
    gcTime: 0,
    onSuccess: () => {
      toast.success('API credentials saved')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to save API credentials'))
    },
  })
}

// A mutation rather than a query, so the values never sit in the query cache.
export function useRevealPortalApiCredentials(caseId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => revealPortalApiCredentials(caseId),
    gcTime: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to reveal API credentials'))
    },
  })
}

export function useSaveMidCreationDetails(caseId: string, merchantId?: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: SaveMidCreationDetailsInput) =>
      saveMidCreationDetails(caseId, input),
    onSuccess: () => {
      toast.success('MID details saved')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: CASES_KEY })
      if (merchantId) {
        queryClient.invalidateQueries({
          queryKey: merchantDetailKey(merchantId),
        })
      }
    },
    onError: (error: unknown) => {
      toast.error(getApiErrorMessage(error, 'Failed to save MID details'))
    },
  })
}

export function useMarkLiveLimitsApplied(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: () => markLiveLimitsApplied(caseId),
    onSuccess: () => {
      toast.success('Live limits marked as applied')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: CASES_KEY })
    },
    onError: (error: unknown) => {
      toast.error(
        getApiErrorMessage(error, 'Failed to mark live limits as applied'),
      )
    },
  })
}

export function useSaveWordpressWebsiteCase(caseId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: {
      clonedWebsiteLink: string
      screenshots: File[]
      subMerchantLogoScreenshots: Array<{
        subMerchantId: string
        file: File
      }>
      assanpayCheckoutScreenshots: File[]
    }) =>
      saveWordpressWebsiteCase({
        caseId,
        clonedWebsiteLink: input.clonedWebsiteLink,
        screenshots: input.screenshots,
        subMerchantLogoScreenshots: input.subMerchantLogoScreenshots,
        assanpayCheckoutScreenshots: input.assanpayCheckoutScreenshots,
      }),
    onSuccess: () => {
      toast.success('WordPress website details saved')
      queryClient.invalidateQueries({ queryKey: [...CASE_DETAIL_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: [...CASE_HISTORY_KEY, caseId] })
      queryClient.invalidateQueries({ queryKey: CASES_KEY })
    },
    onError: (error: unknown) => {
      toast.error(
        getApiErrorMessage(error, 'Failed to save WordPress website details'),
      )
    },
  })
}
