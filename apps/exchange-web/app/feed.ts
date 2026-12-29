import { useEffect, useState } from "react";
import { amount } from "./model";
export type Snapshot = Record<
  string,
  { last: number; high: number; low: number; change: number; volume: number }
>;
export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
export type Level = { price: number; size: number };
export const units = (n?: number) => (n ? amount(n.toFixed(8)) : 0n);
export function useFeed<T>(query: string, delay = 6000) {
  const [state, set] = useState<{
    query: string;
    value?: T;
    failed?: boolean;
    at?: number;
  }>({ query: "" });
  useEffect(() => {
    if (!query) return;
    let active = true,
      timer: number,
      controller: AbortController;
    async function poll() {
      controller = new AbortController();
      try {
        const res = await fetch((process.env.NEXT_PUBLIC_EXCHANGE_BASE_PATH||"")+"/api/market?kind=" + query, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!res.ok) throw Error();
        const value = await res.json();
        if (active) set({ query, value, at: Date.now() });
      } catch {
        if (active) set({ query, failed: true });
      }
      if (active) timer = window.setTimeout(poll, delay);
    }
    poll();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, delay]);
  return state.query === query ? state : { query };
}
