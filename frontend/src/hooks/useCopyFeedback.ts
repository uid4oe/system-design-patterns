import { useCallback, useEffect, useRef, useState } from "react";
import { copyTextToClipboard } from "../engine/clipboard.ts";

export type CopyFeedback = "idle" | "copied" | "failed";

export interface UseCopyFeedbackResult {
  feedback: CopyFeedback;
  triggerCopy: (source: string | (() => Promise<boolean>)) => Promise<boolean>;
  resetFeedback: () => void;
}

export function useCopyFeedback(
  resetKey?: string | null,
  durationMs = 2000,
): UseCopyFeedbackResult {
  const [feedback, setFeedback] = useState<CopyFeedback>("idle");
  const seqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const resetFeedback = useCallback(() => {
    seqRef.current += 1;
    clearTimer();
    setFeedback("idle");
  }, [clearTimer]);

  useEffect(() => {
    resetFeedback();
  }, [resetKey, resetFeedback]);

  useEffect(() => {
    return () => {
      seqRef.current += 1;
      clearTimer();
    };
  }, [clearTimer]);

  const triggerCopy = useCallback(
    async (source: string | (() => Promise<boolean>)): Promise<boolean> => {
      const seq = ++seqRef.current;
      let copied = false;
      try {
        copied =
          typeof source === "function"
            ? await source()
            : await copyTextToClipboard(source);
      } catch {
        copied = false;
      }

      if (seqRef.current !== seq) return false;

      clearTimer();
      setFeedback(copied ? "copied" : "failed");
      timerRef.current = setTimeout(() => {
        if (seqRef.current !== seq) return;
        timerRef.current = null;
        setFeedback("idle");
      }, durationMs);

      return copied;
    },
    [clearTimer, durationMs],
  );

  return { feedback, triggerCopy, resetFeedback };
}
