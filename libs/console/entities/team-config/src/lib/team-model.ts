import type { TeamModel } from '@shared/contracts';

const MODEL_KEYS: Readonly<Record<TeamModel, string>> = {
  'claude-fable-5-1': 'fable',
  'claude-opus-5-5': 'opus',
  'claude-sonnet-5': 'sonnet',
  'claude-haiku-4-5-20251001': 'haiku',
};

/** The catalogue key of a model's short name (`teamConfig.model.<key>`); typed, so a new model fails to compile. */
export function modelKeyOf(model: TeamModel): string {
  return MODEL_KEYS[model];
}

/** A stored value that names a model of the allow-list; anything else is shown as it is, never translated. */
export function isKnownModel(value: string): value is TeamModel {
  return Object.hasOwn(MODEL_KEYS, value);
}
