/**
 * @fileoverview Timed like prompts added by `packages/extension/like-survey.ts`.
 * Generated file: run `pnpm like-survey --write` to update it.
 */
import type { LearnedPrompt } from './like-prompt.ts';

export const LEARNED_PROMPTS: LearnedPrompt[] = [
  {"source":"689987c6bd55b2509bf6aee5","run":[{"t":"choose_project_timer_action","p":[null,"START",null,null]},{"t":"wait_until_true","p":[{"t":"boolean_basic_operator","p":[{"any":true},"LESS_OR_EQUAL",{"t":"get_project_timer_value","p":[null,null]}]},null]},{"t":"choose_project_timer_action","p":[null,"RESET",null,null]}]},
];
