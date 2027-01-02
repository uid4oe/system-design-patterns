import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ErrorBoundaryProps {
  children?: ReactNode;
  resetKeys?: readonly unknown[];
  sectionName?: string;
  compact?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

function resetKeysChanged(
  prevKeys?: readonly unknown[],
  nextKeys?: readonly unknown[],
): boolean {
  if (prevKeys === nextKeys) return false;
  if (!prevKeys || !nextKeys) return true;
  if (prevKeys.length !== nextKeys.length) return true;
  for (let i = 0; i < prevKeys.length; i++) {
    if (!Object.is(prevKeys[i], nextKeys[i])) return true;
  }
  return false;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const scope = this.props.sectionName ?? "Application";
    console.error(`[${scope}] Render error:`, error, info.componentStack);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.setState({ hasError: false });
    }
  }

  private handleTryAgain = (): void => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  private handleReloadPage = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { sectionName, compact = false } = this.props;
    const heading = sectionName
      ? `${sectionName} failed to render`
      : "Something went wrong";

    return (
      <div
        role="alert"
        className={
          compact
            ? "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/60 px-3 py-2.5 text-[12px] text-red-900 dark:text-red-100"
            : "flex flex-1 min-h-[180px] flex-col items-center justify-center gap-3 rounded-2xl border border-red-200 dark:border-red-500/35 bg-red-50/90 dark:bg-red-950/60 p-5 text-center text-red-900 dark:text-red-100"
        }
      >
        <div className={compact ? "min-w-0 flex-1 space-y-0.5" : "max-w-sm space-y-1"}>
          <p className="m-0 text-[13px] font-semibold text-red-950 dark:text-red-100">{heading}</p>
          <p className="m-0 text-[11.5px] text-red-800 dark:text-red-200">
            Recover this section or reload the page to continue.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-center">
          <button
            type="button"
            onClick={this.handleTryAgain}
            className="min-h-11 lg:min-h-8 rounded-xl bg-red-700 px-3.5 py-2 lg:py-1.5 text-[12px] lg:text-[11.5px] font-semibold text-white hover:bg-red-800 transition motion-safe:active:scale-[0.98]"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={this.handleReloadPage}
            className="min-h-11 lg:min-h-8 rounded-xl border border-red-300 dark:border-red-500/40 bg-[var(--color-surface-elevated)] px-3.5 py-2 lg:py-1.5 text-[12px] lg:text-[11.5px] font-semibold text-red-900 dark:text-red-200 hover:bg-red-100/70 dark:hover:bg-red-900/50 transition motion-safe:active:scale-[0.98]"
          >
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
