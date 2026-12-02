import { expect, type Locator } from '@playwright/test';

/**
 * Opens a fold by its button and waits for it to finish opening.
 *
 * A fold grows open with its own motion, and the page under it moves as it grows. A press on a
 * control inside the fold while it still grows can land where the control was a moment before,
 * and nothing is pressed: the watch list on the prices page missed every press made mid-opening
 * and none made once it was open. A spec that presses inside a fold opens it here first.
 */
export async function openFold(button: Locator) {
  await button.click();
  await expect(button, 'the fold is open').toHaveAttribute('aria-expanded', 'true');
  const fold = button.page().locator(`[id="${await button.getAttribute('aria-controls')}"]`);
  await fold.evaluate((node) => Promise.all(node.getAnimations().map((motion) => motion.finished.catch(() => undefined))));
}
