export type { AiProviderAdapter, AiProviderName, AiEvent, ChatMessage, ToolDefinition } from "./provider.js";
export {
  ProviderOutageError,
  ProviderRateLimitError,
  MalformedProviderResponseError,
  NoProviderConfiguredError,
  ProviderNotImplementedError,
  ProviderAuthenticationError,
  ProviderPermissionError,
  ProviderModelNotFoundError,
  ProviderInvalidRequestError,
} from "./provider.js";

// Concrete provider adapters are intentionally NOT exported from the package
// index (SEC-14): the guarded factory below is the only sanctioned execution
// path. This is a friction layer, not a sandbox -- in-process code can still
// import an adapter module directly, as providerRequest.test.ts documents.
export { FakeAiProviderAdapter, type FakeScenario } from "./adapters/fakeAdapter.js";

export {
  executeGuardedProviderRequest,
  guardProviderRequest,
  guardProviderValue,
  ProviderBoundaryBlockedError,
  ProviderRequestFailureError,
  PROVIDER_REQUEST_BOUNDARY_POLICY,
  PROVIDER_ATTACHMENT_MAX_ENCODED_LENGTH,
  PROVIDER_ATTACHMENT_MAX_RAW_BYTES,
  type GuardedProviderRequestOptions,
  type ProviderAttachment,
  type ProviderBoundaryBlockCode,
  type ProviderRequest,
  type SafeProviderRequest,
} from "./providerRequest.js";

export { resolveProviderAdapter, buildAdapterForProvider, isProviderImplemented, IMPLEMENTED_PROVIDERS } from "./resolver.js";
export { buildAiContext, type AiContext, type AiCreditCardSummary } from "./context.js";

export {
  connectProvider,
  switchProvider,
  updateProviderKey,
  validateProviderKey,
  disconnectProvider,
  getActiveProvider,
  getProviderStatus,
  type ProviderMutationResult,
  type ProviderMutationError,
} from "./providerManagement.js";

export { proposeCommand, confirmCommand, cancelPendingCommand, getProposal, type ProposalResult, type ProposalPreviewField, type ConfirmResult, type ConfirmError } from "./confirmation.js";

export { getToolDefinitions, executeTool, type ToolExecutionResult } from "./tools/registry.js";
export { READ_TOOLS } from "./tools/readTools.js";
export { WRITE_TOOLS } from "./tools/writeTools.js";
export { PLAN_TOOLS, PLAN_WRITE_TOOLS } from "./tools/planTools.js";
export type { ToolHandlerContext } from "./tools/readTools.js";

export { buildPlanContext, type PlanContext, type PlanAmount, type PlanAmountSource, type PlanContextItem, type PlanContextLink, type PlanContextTransaction } from "./planContext.js";

export { sendMessage, type OrchestratorEvent, type SendMessageOptions, RATE_LIMIT_RETRY_BACKOFF_MS } from "./orchestrator.js";
export {
  extractReceiptFromImage,
  ReceiptExtractionCapabilityError,
  ReceiptExtractionUnsupportedDocumentError,
  ReceiptExtractionPrivacyModeError,
  type ReceiptExtraction,
  type ReceiptExtractionOptions,
} from "./receiptExtraction.js";
export { SPENSA_SYSTEM_PROMPT } from "./systemPrompt.js";
export { getConversation, listConversations, getConversationMessages, deleteConversation, regenerateReply } from "./conversations.js";

// Re-exported so the Web UI never needs to import @spencare/domain-infra
// directly (dependency-cruiser's "no-web-ui-direct-database" rule) --
// packages/ai is the layer the UI is allowed to depend on for every
// AI/Spensa-related type, the same way packages/domain/application is for
// every other domain's row types.
export type { AiConversationRow, AiMessageRow, AiMessageRole, AiMessageContent, AiProvider, AiProviderStatus } from "@spencare/domain-infra";
