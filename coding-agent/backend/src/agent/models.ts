/**
 * Claude model IDs used by the backend, kept in one place so that a retired
 * model only has to be replaced here (and in the frontend's ModelSelector).
 */
export const DEFAULT_MODEL = 'claude-sonnet-5-6';

/** Small, cheap model used only to name checkpoints */
export const CHECKPOINT_NAME_MODEL = 'claude-haiku-5-5';

/** Context window sizes in tokens */
export const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  'claude-sonnet-5-6': 1_000_000,
  'claude-opus-5-6': 1_000_000,
  'claude-haiku-5-5': 1_000_000,
};
