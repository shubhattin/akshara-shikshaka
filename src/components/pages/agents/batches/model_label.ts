import { agent_model_id_schema, AGENT_MODELS } from '~/agents/models';

/** Label of a stored model, or the raw id when it no longer exists. */
export function modelLabel(model: string): string {
  const parsed = agent_model_id_schema.safeParse(model);
  return parsed.success ? AGENT_MODELS[parsed.data].label : model;
}
