import { TRAINING_PREVIEW_TOOLS as PLAN_PREVIEW_TOOLS, TRAINING_READ_TOOLS as PLAN_READ_TOOLS } from '../mcp/training-plans.schemas';
import { GOAL_PREVIEW_TOOLS, GOAL_READ_TOOLS } from '../mcp/training-goals.schemas';
import { TEMPLATE_PREVIEW_TOOLS, TEMPLATE_READ_TOOLS } from '../mcp/plan-templates.schemas';
const TRAINING_PREVIEW_TOOLS = [...PLAN_PREVIEW_TOOLS, ...GOAL_PREVIEW_TOOLS, ...TEMPLATE_PREVIEW_TOOLS] as const;
const TRAINING_READ_TOOLS = [...PLAN_READ_TOOLS, ...GOAL_READ_TOOLS, ...TEMPLATE_READ_TOOLS] as const;
import { MCP_MANUAL_MEASUREMENT_READ_TOOLS } from '../mcp/manual-measurements.schemas';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { McpServer } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { ZodError } from 'zod';
import {
  createMcpServer,
  MCP_ACTIVITY_SAMPLES_INSTRUCTIONS,
  type AuthenticatedMcpRequest,
} from '../mcp/server';
import type { McpDataErrorCode } from '../mcp/data.service';
import { MCP_OAUTH_SCOPES } from '../mcp/oauth.service';
import type { AssistantLocationAccess } from '../../../shared/assistant.types';
import type { AssistantPromptWorkflow } from '../../../shared/assistant.prompts';
import { assistantRecoveryDurationSeconds, type AssistantWorkoutReview } from '../../../shared/assistant-workout-review';
import {
  ASSISTANT_CONTENT_PROPOSAL_TOOLS,
  assistantContentProposalInputJsonSchema,
  createAssistantContentProposal,
  isAssistantContentProposalTool,
  type AssistantContentProposalTool,
} from './content-proposal';
import {
  AssistantMetricHistoryQueryError,
  mergeAssistantMetricHistoryResponses,
  splitAssistantMetricHistoryQuery,
} from './metric-history-query';
import { projectGeminiToolInputSchema } from './gemini-tool-schema';
import { getAssistantErrorDiagnostic, type AssistantErrorDiagnostic } from './error-diagnostics';

export const ASSISTANT_BASE_MCP_TOOL_NAMES = [
  'list_activity_types',
  'list_measurement_types',
  'query_measurements',
  'list_metrics',
  'query_metric',
  'query_metrics',
  'list_training_metrics',
  'get_training_metric',
  'get_training_impact',
  'prepare_training_metrics',
  'list_sleep_vitals',
  'list_sleep_sessions',
  'get_sleep_trend',
  'get_today_readiness',
  'get_current_readiness',
  'get_daily_report',
  'query_activities',
  'list_activity_laps',
  'list_activity_jumps',
  'list_activity_swim_lengths',
  'get_activity_overview',
  'list_activity_chart_metrics',
  'list_activity_chart_metrics_v2',
  'list_activity_chart_metrics_v3',
  'get_activity_chart_data',
  'get_activity_chart_data_v2',
  'get_activity_chart_data_v3',
  'get_activity_metrics',
  'rank_activities_by_metric',
  'list_routes',
] as const;

export const ASSISTANT_ACTIVITY_LOCATION_MCP_TOOL_NAMES = [
  'search_activities_near_location',
] as const;

export const ASSISTANT_MCP_TOOL_NAMES = [
  'get_training_thresholds',
  'preview_training_threshold_change',
  ...ASSISTANT_BASE_MCP_TOOL_NAMES,
  ...ASSISTANT_ACTIVITY_LOCATION_MCP_TOOL_NAMES,
  'get_workout_reflection',
  'query_timeline_notes',
  'query_activities_with_tags',
  'query_editable_timeline_notes',
  ...ASSISTANT_CONTENT_PROPOSAL_TOOLS,
  ...MCP_MANUAL_MEASUREMENT_READ_TOOLS,
  ...TRAINING_READ_TOOLS,
  ...TRAINING_PREVIEW_TOOLS,
] as const;

export type AssistantMcpToolName = typeof ASSISTANT_MCP_TOOL_NAMES[number];

export interface AssistantMcpToolDefinition {
  name: AssistantMcpToolName;
  title: string;
  description: string;
  inputSchema: Record<string, unknown> & { type: 'object' };
  outputSchema?: Record<string, unknown> & { type: 'object' };
}

export interface AssistantMcpToolResult {
  structuredContent: Record<string, unknown>;
}

const RECOVERABLE_ASSISTANT_TOOL_ERROR_CODES = [
  'invalid_request',
  'invalid_metric',
  'invalid_timezone',
  'metric_not_ready',
  'detail_not_available',
  'query_too_large',
  'invalid_tool_input',
] as const satisfies readonly (
  Exclude<McpDataErrorCode, 'temporarily_unavailable'> | 'invalid_tool_input'
)[];

type RecoverableAssistantToolErrorCode =
  typeof RECOVERABLE_ASSISTANT_TOOL_ERROR_CODES[number];

const RECOVERABLE_ASSISTANT_TOOL_ERROR_CODE_SET = new Set<string>(
  RECOVERABLE_ASSISTANT_TOOL_ERROR_CODES,
);
const MCP_TOOL_ERROR_CODE_SET = new Set<string>([
  ...RECOVERABLE_ASSISTANT_TOOL_ERROR_CODES,
  'temporarily_unavailable',
  'internal_error',
]);

export type AssistantMcpToolFailureCode = McpDataErrorCode | 'internal_error'
  | 'invalid_tool_input' | 'client_call_failed' | 'missing_structured_result' | 'unclassified_error';
export type AssistantMcpToolFailureStage = 'input_validation' | 'tool_response'
  | 'client_call' | 'result_validation';

export class AssistantMcpToolFailure extends Error {
  readonly diagnostic?: AssistantErrorDiagnostic;

  constructor(
    readonly code: AssistantMcpToolFailureCode,
    readonly stage: AssistantMcpToolFailureStage,
    cause?: unknown,
  ) {
    super('The Assistant MCP tool could not complete the request.');
    this.name = 'AssistantMcpToolFailure';
    if (cause !== undefined) this.diagnostic = getAssistantErrorDiagnostic(cause);
  }
}

const ASSISTANT_TOOL_ERROR_GUIDANCE: Record<
  RecoverableAssistantToolErrorCode,
  string
> = {
  invalid_request: 'Use the advertised input schema. Discover canonical activity types before filtering activity data.',
  invalid_metric: 'Discover the supported metric before selecting it.',
  invalid_timezone: 'Use the current IANA time zone supplied with this request.',
  metric_not_ready: 'Call prepare_training_metrics for this kind first; when it reports ready, read the snapshot.',
  detail_not_available: 'Select another available record or explain that this detail is unavailable.',
  query_too_large: 'Use a valid, narrower date range. Long activity-metric histories are paged automatically by the Assistant.',
  invalid_tool_input: 'Correct the request to match the advertised input schema exactly, without unadvertised fields. For workout recipes, use an exact supported sport, version 1, and steps with stable unique ids, purpose, ending, and a targets array. A relative target requires its exact numeric reference; when that value is unavailable, omit the target instead of inventing it.',
};

/**
 * A deliberately narrow, server-classified MCP error that the model may use
 * to correct a malformed query within the same bounded Assistant turn.
 * Unexpected backend errors never become model input.
 */
export class AssistantRecoverableMcpToolError extends Error {
  constructor(
    readonly code: RecoverableAssistantToolErrorCode,
    readonly guidance: string,
    readonly retryable = true,
  ) {
    super('The Assistant MCP tool needs corrected input.');
    this.name = 'AssistantRecoverableMcpToolError';
  }
}

export const ASSISTANT_GARMIN_REPLACEMENT_BLOCKED_GUIDANCE =
  'Garmin replacement is blocked for this review. Open the workout’s Garmin sync details, run Check, and review its current status before requesting a replacement. Missing-copy evidence does not prove deletion. Nothing was applied or sent; Send and Retry were not used.';

export class AssistantTrainingMetricsPreparingError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Training metrics are still preparing.');
    this.name = 'AssistantTrainingMetricsPreparingError';
  }
}

export interface AssistantMcpSession {
  getTrainingWorkoutReviews?: (proposalRef: string, prompt: string) => Promise<AssistantWorkoutReview[]>;
  instructions: string;
  tools: AssistantMcpToolDefinition[];
  callTool: (
    name: AssistantMcpToolName,
    args: Record<string, unknown>,
  ) => Promise<AssistantMcpToolResult>;
  close: () => Promise<void>;
}

interface AssistantMcpSessionDependencies {
  privateTemplates?(uid: string, conversationId: string): Promise<boolean>;
  createServer: (
    auth: AuthenticatedMcpRequest,
    publicBaseUrl: string,
  ) => McpServer;
}

const ASSISTANT_TOOL_NAME_SET = new Set<string>(ASSISTANT_MCP_TOOL_NAMES);
const ASSISTANT_CONNECTION_ID = 'first-party-assistant-v1';
const ASSISTANT_CLIENT_ID = 'https://quantified-self.io/internal/assistant';
const TIMELINE_NOTE_DATE_GUIDANCE = 'Use valid YYYY-MM-DD calendar dates for startDate and endDate, never timestamps. Use endDate: null for an ongoing note. Supply timeZone as a separate IANA timezone; ask the user if dates are ambiguous.';

const ASSISTANT_CONTENT_TOOL_COPY: Record<AssistantContentProposalTool, { title: string; description: string }> = {
  prepare_workout_reflection_save: { title: 'Prepare workout reflection', description: 'Prepare explicit private reflection text for QS review only. First discover the exact activity and read get_workout_reflection for the explicit activity or whole-recording target and current revision. This cannot change workout RPE; direct RPE changes to QS Edit details. This never writes or adapts Training.' },
  prepare_workout_reflection_delete: { title: 'Prepare reflection deletion', description: 'Prepare permanent clearing of one exact current reflection for QS review only. First read its explicit activity/recording target and revision. Require explicit deletion intent; this never deletes the recording or changes completion.' },
  prepare_manual_measurement_create: { title: 'Prepare a manual Health measurement', description: 'Prepare a manual entry for QS review only. Discover units and metadata first. Resolve now from catalog serverTime once; preserve that instant and a UUID on retries. Never guess VO2 metadata or blood-pressure readings.' },
  prepare_manual_measurement_update: { title: 'Prepare a manual measurement edit', description: 'Prepare a manual entry edit for QS review only. First get the exact manual entry and current revision. Omitted time/metadata stay unchanged. Provider imports cannot be edited.' },
  prepare_manual_measurement_delete: { title: 'Prepare manual measurement deletion', description: 'Prepare permanent deletion for QS review only. First get the exact manual entry and current revision; never infer which entry to delete from an ambiguous query.' },
  prepare_activity_tag_change: {
    title: 'Prepare an activity tag change',
    description: 'Prepare a complete activity tag replacement for review in Quantified Self. First read the selected activity and pass its exact current tags as expectedTags. This never writes data.',
  },
  prepare_timeline_note_create: {
    title: 'Prepare a Timeline note',
    description: `Prepare one new Timeline note from explicit user-provided content for review in Quantified Self. ${TIMELINE_NOTE_DATE_GUIDANCE} Reuse the same mutationId when correcting or retrying this create attempt. This never writes data.`,
  },
  prepare_timeline_note_update: {
    title: 'Prepare a Timeline note edit',
    description: `Prepare a complete replacement of one current Timeline note for review in Quantified Self. First read its current reference, revision and authored fields. ${TIMELINE_NOTE_DATE_GUIDANCE} This never writes data.`,
  },
  prepare_timeline_note_delete: {
    title: 'Prepare Timeline note deletion',
    description: 'Prepare permanent deletion of one current Timeline note for review in Quantified Self. First read its current reference and revision. This never writes data.',
  },
};

function parseMcpToolErrorCode(message: string): McpDataErrorCode | 'internal_error' | null {
  let payload: unknown;
  try {
    payload = JSON.parse(message);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const code = (payload as { error?: unknown }).error;
  if (typeof code !== 'string' || !MCP_TOOL_ERROR_CODE_SET.has(code)) {
    return null;
  }
  return code as McpDataErrorCode | 'internal_error';
}

function recoverableAssistantToolError(message: string, name: AssistantMcpToolName): AssistantRecoverableMcpToolError | null {
  const code = parseMcpToolErrorCode(message);
  if (!code || !RECOVERABLE_ASSISTANT_TOOL_ERROR_CODE_SET.has(code)) {
    return null;
  }
  // Strict input-validation failures remain correctable. A server rejection of
  // a valid replacement request is instead a closed review, not another Send.
  if (name === 'preview_garmin_workout_replacement'
    && (code === 'invalid_request' || code === 'detail_not_available')) {
    return new AssistantRecoverableMcpToolError(code,
      ASSISTANT_GARMIN_REPLACEMENT_BLOCKED_GUIDANCE, false);
  }
  return new AssistantRecoverableMcpToolError(
    code as RecoverableAssistantToolErrorCode,
    ASSISTANT_TOOL_ERROR_GUIDANCE[code as RecoverableAssistantToolErrorCode],
  );
}

const defaultDependencies: AssistantMcpSessionDependencies = {
  privateTemplates: async (uid, conversationId) => (await import('../training-plans/plan-templates')).assistantPrivateTemplateAccess(uid, conversationId),
  createServer: (auth, publicBaseUrl) => createMcpServer(auth, publicBaseUrl),
};

function isAssistantToolName(value: string): value is AssistantMcpToolName {
  return ASSISTANT_TOOL_NAME_SET.has(value);
}

async function callAssistantMcpTool(
  client: Client,
  name: AssistantMcpToolName,
  args: Record<string, unknown>,
): Promise<AssistantMcpToolResult> {
  let result: Awaited<ReturnType<Client['callTool']>>;
  try {
    result = await client.callTool({ name, arguments: args });
  } catch (error) {
    throw new AssistantMcpToolFailure('client_call_failed', 'client_call', error);
  }
  if ('isError' in result && result.isError) {
    const content = 'content' in result && Array.isArray(result.content)
      ? result.content
      : [];
    const message = content
      .filter(item => item.type === 'text')
      .map(item => item.text)
      .join(' ')
      .trim();
    const recoverableError = recoverableAssistantToolError(message, name);
    if (recoverableError) {
      throw recoverableError;
    }
    if (message.includes('Input validation error: Invalid arguments for tool ')) {
      throw new AssistantRecoverableMcpToolError(
        'invalid_tool_input',
        ASSISTANT_TOOL_ERROR_GUIDANCE.invalid_tool_input,
      );
    }
    throw new AssistantMcpToolFailure(parseMcpToolErrorCode(message) ?? 'unclassified_error', 'tool_response');
  }
  if (!('structuredContent' in result)
    || !result.structuredContent
    || typeof result.structuredContent !== 'object') {
    throw new AssistantMcpToolFailure('missing_structured_result', 'result_validation');
  }
  const structuredContent = result.structuredContent as Record<string, unknown>;
  if (name === 'prepare_training_metrics'
    && structuredContent.status === 'preparing') {
    throw new AssistantTrainingMetricsPreparingError(
      typeof structuredContent.retryAfterSeconds === 'number'
        ? structuredContent.retryAfterSeconds
        : 5,
    );
  }
  return {
    structuredContent: result.structuredContent as Record<string, unknown>,
  };
}

function projectAssistantInputSchema(
  name: AssistantMcpToolName,
  inputSchema: AssistantMcpToolDefinition['inputSchema'],
  activityLocationEnabled: boolean,
): AssistantMcpToolDefinition['inputSchema'] {
  let projectedSchema = inputSchema;
  if (name === 'search_activities_near_location') {
    const properties = inputSchema.properties;
    if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
      const schemaWithoutExclusiveRangeMetadata = { ...inputSchema };
      delete schemaWithoutExclusiveRangeMetadata.oneOf;
      projectedSchema = {
        ...schemaWithoutExclusiveRangeMetadata,
        properties: {
          ...(properties as Record<string, unknown>),
          // Gemini function declarations accept a narrower JSON Schema subset
          // than MCP. Keep the authoritative MCP union at execution time, but
          // present the model with one object whose description states the
          // same mutually exclusive location modes.
          location: {
            type: 'object',
            description: 'Provide either query alone, or both latitudeDegrees and longitudeDegrees. Do not combine place text with coordinates.',
            properties: {
              query: {
                type: 'string',
                minLength: 1,
                maxLength: 200,
              },
              latitudeDegrees: {
                type: 'number',
                minimum: -90,
                maximum: 90,
              },
              longitudeDegrees: {
                type: 'number',
                minimum: -180,
                maximum: 180,
              },
            },
            additionalProperties: false,
          },
        },
      };
    }
  }
  if (activityLocationEnabled || !['get_activity_chart_data', 'get_activity_chart_data_v2', 'get_activity_chart_data_v3'].includes(name)) {
    return projectedSchema;
  }
  const properties = projectedSchema.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    return projectedSchema;
  }
  const coordinateFreeProperties = {
    ...(properties as Record<string, unknown>),
  };
  delete coordinateFreeProperties.includeLocation;
  delete coordinateFreeProperties.maxLocationPoints;
  return {
    ...projectedSchema,
    properties: coordinateFreeProperties,
    ...(Array.isArray(projectedSchema.required)
      ? {
          required: projectedSchema.required.filter(field => (
            field !== 'includeLocation' && field !== 'maxLocationPoints'
          )),
        }
      : {}),
  };
}

function projectAssistantGeminiSchema(
  name: AssistantMcpToolName,
  schema: AssistantMcpToolDefinition['inputSchema'],
): AssistantMcpToolDefinition['inputSchema'] {
  try {
    return projectGeminiToolInputSchema(schema);
  } catch (error) {
    throw new Error(`Assistant tool ${name} has an incompatible model input schema: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
}

export async function createAssistantMcpSession(
  uid: string,
  publicBaseUrl: string,
  dependencies: AssistantMcpSessionDependencies = defaultDependencies,
  locationAccess: AssistantLocationAccess = 'coordinate_free',
  timelineNotesEnabled = false,
  trainingPlansEnabled = false,
  trainingPlanChangesEnabled = false,
  trainingDeliveryEnabled = false,
  conversationId?: string,
  activityTagChangesEnabled = false,
  timelineNoteChangesEnabled = false,
  measurementChangesEnabled = false,
  reflectionChangesEnabled = false,
  activityDisciplines?: AssistantPromptWorkflow['activityDisciplineOverrides'],
  trainingThresholdsEnabled = false,
): Promise<AssistantMcpSession> {
  if ((activityTagChangesEnabled || timelineNoteChangesEnabled || measurementChangesEnabled || reflectionChangesEnabled || trainingThresholdsEnabled) && !conversationId) {
    throw new Error('Assistant content changes require a current conversation.');
  }
  if (timelineNoteChangesEnabled && !timelineNotesEnabled) {
    throw new Error('Assistant Timeline note changes require Timeline notes access.');
  }
  const activityLocationEnabled = locationAccess === 'precise_activity';
  const expectedToolNames: readonly AssistantMcpToolName[] = [
    ...ASSISTANT_BASE_MCP_TOOL_NAMES,
    ...(trainingThresholdsEnabled ? ['get_training_thresholds' as const, 'preview_training_threshold_change' as const] : []),
    ...(reflectionChangesEnabled ? ['get_workout_reflection' as const, 'prepare_workout_reflection_save' as const, 'prepare_workout_reflection_delete' as const] : []),
    ...(measurementChangesEnabled ? [...MCP_MANUAL_MEASUREMENT_READ_TOOLS,
      'prepare_manual_measurement_create' as const, 'prepare_manual_measurement_update' as const,
      'prepare_manual_measurement_delete' as const] : []),
    ...(activityLocationEnabled ? ASSISTANT_ACTIVITY_LOCATION_MCP_TOOL_NAMES : []),
    ...(timelineNotesEnabled ? ['query_timeline_notes' as const] : []),
    ...(activityTagChangesEnabled
      ? ['query_activities_with_tags' as const, 'prepare_activity_tag_change' as const]
      : []),
    ...(timelineNoteChangesEnabled
      ? ['query_editable_timeline_notes' as const, 'prepare_timeline_note_create' as const,
          'prepare_timeline_note_update' as const, 'prepare_timeline_note_delete' as const]
      : []),
    ...(trainingPlansEnabled ? TRAINING_READ_TOOLS : []),
    ...(trainingPlanChangesEnabled
      ? TRAINING_PREVIEW_TOOLS.filter(name => !['preview_training_deletion', 'preview_garmin_workout_replacement'].includes(name) || trainingDeliveryEnabled)
      : trainingDeliveryEnabled ? ['preview_training_changes' as const, 'preview_garmin_workout_replacement' as const] : []),
  ];
  const auth: AuthenticatedMcpRequest = {
    uid,
    clientId: ASSISTANT_CLIENT_ID,
    connectionId: conversationId
      ? `${ASSISTANT_CONNECTION_ID}:${conversationId}`
      : ASSISTANT_CONNECTION_ID,
    scopes: [
      MCP_OAUTH_SCOPES.MetricsRead,
      MCP_OAUTH_SCOPES.MeasurementsRead,
      ...(trainingThresholdsEnabled ? [MCP_OAUTH_SCOPES.TrainingThresholdsRead, MCP_OAUTH_SCOPES.TrainingThresholdsWrite] : []),
      ...(measurementChangesEnabled ? [MCP_OAUTH_SCOPES.MeasurementsWrite] : []),
      ...(reflectionChangesEnabled ? [MCP_OAUTH_SCOPES.WorkoutReflectionsRead, MCP_OAUTH_SCOPES.WorkoutReflectionsWrite] : []),
      MCP_OAUTH_SCOPES.SleepRead,
      MCP_OAUTH_SCOPES.ActivityDetailsRead,
      ...(activityLocationEnabled
        ? [MCP_OAUTH_SCOPES.ActivityLocationRead]
        : []),
      MCP_OAUTH_SCOPES.RoutesRead,
      ...(timelineNotesEnabled ? [MCP_OAUTH_SCOPES.TimelineNotesRead] : []),
      ...(activityTagChangesEnabled ? [MCP_OAUTH_SCOPES.EventsWrite] : []),
      ...(timelineNoteChangesEnabled ? [MCP_OAUTH_SCOPES.TimelineNotesWrite] : []),
      ...(trainingPlansEnabled ? [MCP_OAUTH_SCOPES.TrainingPlansRead] : []),
      ...(trainingPlansEnabled && conversationId && await dependencies.privateTemplates?.(uid, conversationId) ? [MCP_OAUTH_SCOPES.PrivatePlanTemplatesRead] : []),
      ...(trainingPlanChangesEnabled ? [MCP_OAUTH_SCOPES.TrainingPlansWrite] : []),
      ...(trainingDeliveryEnabled ? [MCP_OAUTH_SCOPES.TrainingDeliveryWrite] : []),
    ],
    ...(conversationId ? { assistantConversationId: conversationId } : {}),
    ...(activityDisciplines ? { assistantActivityDisciplines: activityDisciplines } : {}),
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = dependencies.createServer(auth, publicBaseUrl);
  const client = new Client({
    name: 'quantified-self-first-party-assistant',
    version: '1.0.0',
  });

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listedTools = (await client.listTools()).tools;
    const listedToolsByName = new Map(listedTools.map(tool => [tool.name, tool]));
    const tools = expectedToolNames.flatMap((name) => {
      if (isAssistantContentProposalTool(name)) {
        const copy = ASSISTANT_CONTENT_TOOL_COPY[name];
        return [{
          name,
          title: copy.title,
          description: copy.description,
          inputSchema: projectAssistantGeminiSchema(name, assistantContentProposalInputJsonSchema(name)),
        }];
      }
      const tool = listedToolsByName.get(name);
      return tool ? [{
        name: tool.name as AssistantMcpToolName,
        title: tool.title || tool.name,
        // The public preview describes native MCP approval. In this adapter the
        // same proposal is confirmed by the user in QS, never by a model tool.
        description: (tool.description || tool.title || tool.name).replace(
          /\bapply_(?:training_changes|saved_workout_change|training_goal_change|training_threshold_change)\b/g,
          'app-owned Apply confirmation in Quantified Self (not a model tool)',
        ),
        inputSchema: projectAssistantGeminiSchema(name, projectAssistantInputSchema(
          name,
          tool.inputSchema as AssistantMcpToolDefinition['inputSchema'],
          activityLocationEnabled,
        )),
        ...(tool.outputSchema
          ? { outputSchema: tool.outputSchema as AssistantMcpToolDefinition['outputSchema'] }
          : {}),
      }] : [];
    });
    const listedToolNames = new Set(tools.map(tool => tool.name));
    const missingToolNames = expectedToolNames.filter(name => !listedToolNames.has(name));
    if (missingToolNames.length > 0) {
      throw new Error(`Assistant MCP tools are unavailable: ${missingToolNames.join(', ')}`);
    }

    let contentProposalReserved = false;
    const readyTrainingKinds = new Set<string>();
    return {
      getTrainingWorkoutReviews: async (proposalRef, prompt) => {
        const { loadAssistantTrainingWorkoutReviews } = await import('../mcp/training-plans-write.service');
        const seconds = assistantRecoveryDurationSeconds(prompt);
        try {
          return await loadAssistantTrainingWorkoutReviews({ uid, connectionId: auth.connectionId, scopes: auth.scopes, proposalRef,
            ...(seconds === null ? {} : { recoveryDurationSeconds: seconds }) });
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'invalid_request') {
            throw new AssistantRecoverableMcpToolError('invalid_request',
              'Prepare a fresh complete workout review. For a recovery-duration-only request preserve every other field, including the exact destination.');
          }
          throw error;
        }
      },
      // The Assistant keeps its compact evidence budget; detailed sample pagination is an external-client workflow.
      instructions: (client.getInstructions() || '').replace(MCP_ACTIVITY_SAMPLES_INSTRUCTIONS, '').trim(),
      tools,
      callTool: async (name, args) => {
        if (!isAssistantToolName(name) || !expectedToolNames.includes(name)) {
          throw new Error('The requested tool is not available to the Assistant.');
        }
        if (name === 'get_training_metric' && !readyTrainingKinds.has(`${args.metricKind || ''}`)) {
          throw new AssistantRecoverableMcpToolError(
            'metric_not_ready',
            'Call prepare_training_metrics for this metricKind first, then retry this read when it reports ready.',
          );
        }
        if (isAssistantContentProposalTool(name)) {
          if (contentProposalReserved) {
            throw new Error('The Assistant can prepare only one content change per response.');
          }
          try {
            const proposal = createAssistantContentProposal(name, args);
            contentProposalReserved = true;
            return { structuredContent: proposal as unknown as Record<string, unknown> };
          } catch (error) {
            // Only local note-input validation is correctable. Never turn
            // permission, output-validation or backend failures into model guidance.
            if (error instanceof ZodError
              && (name === 'prepare_timeline_note_create' || name === 'prepare_timeline_note_update')) {
              throw new AssistantRecoverableMcpToolError('invalid_tool_input',
                `Correct the Timeline-note input to match the advertised schema. ${TIMELINE_NOTE_DATE_GUIDANCE}${name === 'prepare_timeline_note_create'
                  ? ' Reuse the same mutationId for this create attempt.' : ''}`);
            }
            throw error;
          }
        }
        if (name === 'preview_training_threshold_change') {
          if (contentProposalReserved) throw new Error('The Assistant can prepare only one content change per response.');
          // Reserve before awaiting the server so parallel tool calls cannot
          // silently replace another reviewed change. Failed previews release it.
          contentProposalReserved = true;
          try { return await callAssistantMcpTool(client, name, args); }
          catch (error) { contentProposalReserved = false; throw error; }
        }
        let metricHistoryPages: Record<string, unknown>[] | null;
        try {
          metricHistoryPages = splitAssistantMetricHistoryQuery(name, args);
        } catch (error) {
          if (error instanceof AssistantMetricHistoryQueryError) {
            throw new AssistantRecoverableMcpToolError(
              'query_too_large',
              'Choose an explicit historical range within the Assistant processing limit.',
            );
          }
          throw error;
        }
        if (!metricHistoryPages) {
          const response = await callAssistantMcpTool(client, name, args);
          if (name === 'prepare_training_metrics') {
            for (const kind of Array.isArray(response.structuredContent.readyMetricKinds)
              ? response.structuredContent.readyMetricKinds : []) {
              if (typeof kind === 'string') readyTrainingKinds.add(kind);
            }
          }
          return response;
        }
        const responses: Record<string, unknown>[] = [];
        for (const page of metricHistoryPages) {
          responses.push((await callAssistantMcpTool(client, name, page)).structuredContent);
        }
        return {
          structuredContent: mergeAssistantMetricHistoryResponses(name, responses),
        };
      },
      close: async () => {
        await Promise.allSettled([
          client.close(),
          server.close(),
        ]);
      },
    };
  } catch (error) {
    await Promise.allSettled([
      client.close(),
      server.close(),
    ]);
    throw error;
  }
}
