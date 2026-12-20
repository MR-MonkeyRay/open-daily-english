/**
 * @fileoverview Shared keyboard guard for two-step destructive quiz confirmations.
 */

/**
 * Prevents auto-repeated Enter or Space keydowns from activating a confirmation
 * submit button, so holding the key that opened the prompt cannot also confirm it.
 */
export function guardConfirmKeydown(event: KeyboardEvent): void {
  if (
    event.repeat &&
    (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar')
  ) {
    event.preventDefault();
  }
}
