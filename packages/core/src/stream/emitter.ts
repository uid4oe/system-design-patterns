import type { SimulationEmitter } from "./types.js";

/**
 * Wrap an emitter to record traversed destination nodes from `request_flow`
 * events into `path` while forwarding every event unchanged.
 */
export function createPathTrackingEmitter(
  emitter: SimulationEmitter,
  path: string[],
  requestId?: string,
): SimulationEmitter {
  return {
    emit(event) {
      if (
        event.type === "request_flow" &&
        event.from !== "client" &&
        (requestId === undefined || event.requestId === requestId) &&
        path[path.length - 1] !== event.to
      ) {
        path.push(event.to);
      }
      emitter.emit(event);
    },
  };
}
