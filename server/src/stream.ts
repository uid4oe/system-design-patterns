import type { Response } from "express";
import type { SimulationEmitter, SimulationEvent } from "@system-design-patterns/core";

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_MAX_BUFFER_BYTES = 1_048_576;

export interface SSESimulationEmitterOptions {
  maxBufferBytes?: number;
  onBackpressure?: () => void;
}

/**
 * SSE emitter that bridges SimulationEvents to an HTTP response stream.
 * Each event is written as `data: ${JSON.stringify(event)}\n\n`.
 */
export class SSESimulationEmitter implements SimulationEmitter {
  private closed = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly handleResponseClose: () => void;
  private readonly maxBufferBytes: number;
  private readonly onBackpressure: (() => void) | undefined;

  constructor(
    private readonly res: Response,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
    options: SSESimulationEmitterOptions = {},
  ) {
    this.maxBufferBytes =
      options.maxBufferBytes !== undefined &&
      Number.isFinite(options.maxBufferBytes) &&
      options.maxBufferBytes >= 0
        ? options.maxBufferBytes
        : DEFAULT_MAX_BUFFER_BYTES;
    this.onBackpressure = options.onBackpressure;

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });

    this.handleResponseClose = () => {
      this.closed = true;
      this.clearHeartbeat();
    };

    if (heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        if (!this.canWrite()) {
          this.handleResponseClose();
          return;
        }
        if (this.hasBackpressure()) {
          this.close();
          this.onBackpressure?.();
          return;
        }
        try {
          this.res.write(":heartbeat\n\n");
        } catch {
          this.handleResponseClose();
        }
      }, heartbeatIntervalMs);
      if (typeof this.heartbeatTimer.unref === "function") {
        this.heartbeatTimer.unref();
      }
    }

    res.on("close", this.handleResponseClose);
    res.on("finish", this.handleResponseClose);
  }

  private canWrite(): boolean {
    return !this.closed && !this.res.writableEnded && !this.res.destroyed;
  }

  private hasBackpressure(): boolean {
    return (
      typeof this.res.writableLength === "number" &&
      this.res.writableLength > this.maxBufferBytes
    );
  }

  emit(event: SimulationEvent): void {
    if (!this.canWrite()) {
      this.handleResponseClose();
      return;
    }

    if (this.hasBackpressure()) {
      this.close();
      this.onBackpressure?.();
      return;
    }

    try {
      this.res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      this.handleResponseClose();
      return;
    }

    if (event.type === "done") {
      this.close();
    }
  }

  /**
   * Release heartbeat timers and end the underlying response stream if still open.
   * Safe to invoke multiple times from routes, disconnect handlers, or error paths.
   */
  close(): void {
    this.clearHeartbeat();
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.res.off?.("close", this.handleResponseClose);
    this.res.off?.("finish", this.handleResponseClose);

    if (!this.res.writableEnded && !this.res.destroyed) {
      try {
        this.res.end();
      } catch {
        // Ignore errors when peer has already closed the socket
      }
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
