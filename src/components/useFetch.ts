import { useCallback, useEffect, useRef, useState } from 'react';
import type { FetchResult } from '../types';

export interface UseFetchOptions {
  /** When false, no fetch runs (lazy tabs/pickers). Flipping to true fetches. */
  enabled?: boolean;
}

export function useFetch<T>(
  loader: (force: boolean) => Promise<FetchResult<T>>,
  deps: unknown[],
  options: UseFetchOptions = {},
) {
  const enabled = options.enabled ?? true;
  const [result, setResult] = useState<FetchResult<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  // Monotonic sequence: only the latest run may write state. A slow earlier
  // response (deps changed, tab switched, double refresh) is ignored.
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current++; // invalidate any in-flight run
    };
  }, []);

  const run = useCallback(async (force: boolean): Promise<FetchResult<T> | null> => {
    const seq = ++seqRef.current;
    const isCurrent = () => mountedRef.current && seqRef.current === seq;
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const r = await loaderRef.current(force);
      if (!isCurrent()) return null; // stale response — a newer run owns state
      setResult(r);
      setError(null);
      return r;
    } catch (e) {
      if (!isCurrent()) return null;
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      seqRef.current++; // ignore responses for a now-disabled fetch
      setLoading(false);
      setRefreshing(false);
      return;
    }
    run(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled]);

  return { result, error, loading, refreshing, refresh: () => run(true) };
}
