import { Effect } from 'effect';
import { stepCountIs, ToolLoopAgent, type Tool } from 'ai';
import { AiProvider } from '~/effect/ai';
import type { AgentKind } from '~/agents/agent_kinds';
import type { FocusContext } from '~/agents/focus';
import {
  AGENT_MODELS,
  AGENT_UTILITY_MODEL,
  type AgentModelConfig,
  type AgentModelId
} from '~/agents/models';
import { agentInstructionSections, toSystemMessages } from '~/agents/prompts/instructions';
import { creatorSqlQueryTool, sqlQueryTool } from '~/agents/tools/sql_query';
import { createWebSearchTool } from '~/agents/tools/web_search';
import { createGestureCreatorTools } from '~/agents/tools/gesture_creator_tools';
import type { ProposeGestureOutput } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage, AgentUITools } from '~/agents/ui_message';
import { gatewayProviderOptions } from './provider_options';

/** The tools as the UI message type knows them; the Gesture Creator's only in its chats. */
export type AgentTools = {
  [Name in keyof AgentUITools]?: Tool<AgentUITools[Name]['input'], AgentUITools[Name]['output']>;
};

/** Tool calls + replies per user turn. */
const MAX_STEPS = 25;

/** What the stop condition reads of a step: its tool results. */
type StepToolResults = {
  toolResults: readonly ({ toolName: string; output: unknown } | undefined)[];
};

/** The last step proposed a gesture successfully (a refused proposal lets the agent fix it). */
export const proposedGesture = ({ steps }: { steps: readonly StepToolResults[] }) =>
  steps.at(-1)?.toolResults.some(
    (result) =>
      result?.toolName === 'propose_gesture' &&
      // SAFETY: propose_gesture's output is ProposeGestureOutput (its tool's output type).
      (result.output as ProposeGestureOutput).ok
  ) ?? false;

/**
 * Tools exposed to the model: Gesture Creator batch runs (`endAtProposal`) omit `sql_query` (they
 * draw from the glyph alone, and the schema it needs would grow every run's prompt) and
 * `suggest_gesture_note` (no admin is in the loop to accept a note). Interactive creator chats
 * keep `sql_query` for questions about the data (revisions, batch reviews, status). All tools stay
 * registered in `tools` so older or continued chats still validate.
 */
export function activeToolsForAgent(
  tools: AgentTools,
  kind: AgentKind,
  endAtProposal: boolean
): (keyof AgentTools)[] | undefined {
  if (kind !== 'gesture_creator' || !endAtProposal) return undefined;
  const hidden = new Set<keyof AgentTools>(['sql_query', 'suggest_gesture_note']);
  // SAFETY: Object.keys of the tools record yields exactly its tool names.
  return (Object.keys(tools) as (keyof AgentTools)[]).filter((name) => !hidden.has(name));
}

export const resolveAgentModel = Effect.fn('agents.resolve_model')(function* (
  modelId: AgentModelId
) {
  const ai = yield* AiProvider;
  return ai.gatewayModel(AGENT_MODELS[modelId].providerModelId);
});

export const createAgent = Effect.fn('agents.create_agent')(function* (
  modelId: AgentModelId,
  kind: AgentKind,
  /** The conversation so far (the Gesture Creator's proposals refer back to its traces). */
  history: () => readonly AgentUIMessage[] = () => [],
  /** A focused chat's gesture and font: the tools refuse every other one. */
  focus: FocusContext | null = null,
  /**
   * End the reply once a proposal succeeds (batch runs: the card shows the proposal's summary,
   * so a closing message would only be paid for and never read).
   */
  endAtProposal = false,
  /** Offer same-font base akṣara strokes on inspect_glyph (का on क). */
  reuseBase = true
) {
  const model = yield* resolveAgentModel(modelId);
  const searchModel = yield* resolveAgentModel(AGENT_UTILITY_MODEL);
  const tools: AgentTools = {
    // The creator never sees saved strokes, so its query results withhold them.
    sql_query: kind === 'gesture_creator' ? creatorSqlQueryTool : sqlQueryTool,
    web_search: createWebSearchTool(
      searchModel,
      AGENT_MODELS[AGENT_UTILITY_MODEL].providerModelId,
      // Stroke-order pages are rare and a search can cost more than a whole traced reply: the
      // Gesture Creator gets one lookup per reply (3 results, and the search model is told to
      // call parallel_search at most once).
      kind === 'gesture_creator' ? { maxResults: 3, maxCalls: 1 } : {}
    )
  };
  if (kind === 'gesture_creator') {
    Object.assign(
      tools,
      createGestureCreatorTools(
        history,
        focus?.gesture ?? null,
        AGENT_MODELS[modelId].imageView,
        reuseBase
      )
    );
  }
  const activeTools = activeToolsForAgent(tools, kind, endAtProposal);
  // Tracing is spatial work: give the creator more room to think (per model: some trace as well
  // with less, and their reasoning tokens are most of the reply's output).
  const config: AgentModelConfig = AGENT_MODELS[modelId];
  const effort = kind === 'gesture_creator' ? config.gestureEffort : 'medium';
  const agent = new ToolLoopAgent({
    model,
    instructions: toSystemMessages(agentInstructionSections(kind, focus, { batch: endAtProposal })),
    tools,
    activeTools,
    stopWhen: endAtProposal ? [stepCountIs(MAX_STEPS), proposedGesture] : stepCountIs(MAX_STEPS),
    // The gateway caches each step's prompt prefix itself (no breakpoints to move per step).
    providerOptions: gatewayProviderOptions(config.providerModelId, {
      effort,
      mediaResolution: config.mediaResolution
    })
  });
  return { agent, tools };
});
