/** A loader's fetch keeps its original URLs/options while sharing the view's cancellation lifetime. */
export function fetchWithSignal(signal: AbortSignal): typeof fetch {
  // SAFETY: wrapper implements the fetch call signature forwarding input, init, and AbortSignal
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('View unloaded', 'AbortError'));
    return fetch(input, { ...init, signal });
  }) as typeof fetch;
}
