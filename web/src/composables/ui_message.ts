/**
 * @fileoverview Locale-independent UI message descriptors.
 *
 * Errors and notices are stored as message keys (or raw server text) and only
 * translated at render time, so switching the UI language re-renders messages
 * that are already on screen.
 */

import {translate, type MessageKey} from './i18n';

/** Interpolation parameters for a translated message. */
export type MessageParams = Record<string, string | number>;

/** A message to translate later, or verbatim text such as a server `detail`. */
export type UiMessage =
  | {key: MessageKey; params?: MessageParams}
  | {text: string};

/** Builds a descriptor for a translated message. */
export function keyedMessage(key: MessageKey, params?: MessageParams): UiMessage {
  return params ? {key, params} : {key};
}

/** Builds a descriptor for text that is shown verbatim. */
export function rawMessage(text: string): UiMessage {
  return {text};
}

/** Renders a descriptor in the active locale; `null` renders as an empty string. */
export function renderUiMessage(message: UiMessage | null): string {
  if (message === null) {
    return '';
  }
  return 'text' in message ? message.text : translate(message.key, message.params);
}
