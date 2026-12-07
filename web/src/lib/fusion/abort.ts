/** Stop waiting immediately when a source is replaced, even if an upstream operation retries internally.
 * The caller still owns teardown; handlers stay attached to consume any late rejection.
 */
export function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException("Cancelled", "AbortError"));
    const finish = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    operation.then(value => { finish(); resolve(value); }, error => { finish(); reject(error); });
    if (signal.aborted) { finish(); abort(); }
  });
}
