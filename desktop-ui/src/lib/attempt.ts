export async function attempt<T, E = void>(
  work: () => T | Promise<T>,
  onError?: (error: unknown) => E | Promise<E>,
  after?: () => void,
): Promise<T | E> {
  try {
    return await work();
  } catch (error) {
    if (!onError) throw error;
    return await onError(error);
  } finally {
    after?.();
  }
}
export function attemptSync<T, E = void>(
  work: () => T,
  onError?: (error: unknown) => E,
  after?: () => void,
): T | E {
  try {
    return work();
  } catch (error) {
    if (!onError) throw error;
    return onError(error);
  } finally {
    after?.();
  }
}
