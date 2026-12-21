"use client";

import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiClient } from "@/lib/api/client";
import { BRANCH_POLL_MS, FIRST_POLL, POLL_TIMEOUT_MS, pollStep, type PollState } from "@/lib/restaurant/kitchen-poll";

/**
 * Follows a branch's restaurant change counter (D6, UI spec S5): asks `GET /api/restaurant/changes` every
 * `BRANCH_POLL_MS` while the page is shown, calls `onChange` when the counter moved (and once after the first answer, so
 * the screen's first read starts from a known counter), and says whether the server is being reached. A hidden tab
 * stops asking and asks at once when it is shown again. A caller the server stops answering for (401, 403: a screen
 * that was revoked, a person signed out) is told through `onRefused` and the polling ends.
 *
 * An ask that gets no answer in `POLL_TIMEOUT_MS` is abandoned and counts as a failed poll, so a connection that hangs
 * (a tablet on a dead Wi-Fi) says "not live" as one that refuses does. Only the latest ask counts: a new one (the tab
 * shown again) abandons the one before it, and an answer that comes late from an abandoned ask is dropped, so it cannot
 * set the counter back. Leaving the page abandons the ask in flight, and nothing it brings is acted on.
 *
 * `onChange` and `onRefused` are held in refs, so passing an inline function does not restart the polling.
 */
export function useBranchChanges(branchId: string | null, onChange: () => void, onRefused?: (error: ApiClientError) => void): { live: boolean } {
  const [live, setLive] = useState(true);
  const change = useRef(onChange);
  const refused = useRef(onRefused);
  useEffect(() => {
    change.current = onChange;
    refused.current = onRefused;
  }, [onChange, onRefused]);

  useEffect(() => {
    if (!branchId) return;
    let stopped = false;
    let timer: number | undefined;
    let state: PollState = FIRST_POLL;
    let latest = 0;
    let inFlight: AbortController | null = null;

    const schedule = () => {
      if (stopped) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void poll(), BRANCH_POLL_MS);
    };

    const poll = async () => {
      if (stopped) return;
      if (document.visibilityState === "hidden") return;
      const mine = (latest += 1);
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      let timedOut = false;
      const giveUp = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, POLL_TIMEOUT_MS);
      let answer: { seq: number } | null = null;
      try {
        answer = await apiClient.get<{ seq: number }>("/api/restaurant/changes", { query: { locationId: branchId }, signal: controller.signal });
      } catch (error) {
        // Left the page, or a newer ask took over: nothing here is the screen's to act on any more.
        if (stopped || mine !== latest) return;
        if (!timedOut && error instanceof ApiClientError && (error.status === 401 || error.status === 403)) {
          stopped = true;
          setLive(false);
          refused.current?.(error);
          return;
        }
      } finally {
        window.clearTimeout(giveUp);
        if (inFlight === controller) inFlight = null;
      }
      if (stopped || mine !== latest) return;
      const step = pollStep(state, answer);
      state = step.state;
      setLive(step.live);
      if (step.changed) change.current();
      schedule();
    };

    const shown = () => {
      if (document.visibilityState === "visible" && !stopped) {
        window.clearTimeout(timer);
        void poll();
      }
    };
    document.addEventListener("visibilitychange", shown);
    void poll();
    return () => {
      stopped = true;
      inFlight?.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [branchId]);

  return { live };
}
