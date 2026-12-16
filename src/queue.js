// Per-key serial queue.
// WhatsApp users send several messages in a row; without this, two messages from the
// same customer run concurrently, both read the same session row and both reply,
// corrupting the booking flow. Keyed by business+customer.

const chains = new Map();

/**
 * Run `fn` after every previously queued task for `key` has settled.
 * Failures never break the chain for the next task.
 * @returns {Promise<any>} the promise for this task
 */
export function serial(key, fn) {
  const previous = chains.get(key) || Promise.resolve();
  const task = previous.then(
    () => fn(),
    () => fn(), // a previous failure must not stall the queue
  );
  const settled = task.then(
    () => undefined,
    () => undefined,
  );
  chains.set(key, settled);
  settled.finally(() => {
    if (chains.get(key) === settled) chains.delete(key);
  });
  return task;
}

/** Test helper: how many keys currently have queued work. */
export function pendingKeys() {
  return chains.size;
}
