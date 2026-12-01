/** Stop browser work at the deadline and wait for its pending operation to settle. */
export async function raceRendererOperationWithDeadline<T>(
  operation: Promise<T>,
  deadline: Promise<T>,
  isDeadlineError: (error: unknown) => boolean,
  stopBrowser: () => Promise<void>,
): Promise<T> {
  try {
    return await Promise.race([operation, deadline]);
  } catch (error) {
    if (!isDeadlineError(error)) throw error;
    await stopBrowser();
    await operation.catch(() => undefined);
    throw error;
  }
}
