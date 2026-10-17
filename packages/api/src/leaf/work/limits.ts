export const maxWorkResponseBytes = 8 * 1024 * 1024;
export const maxWorkCapturePayloadBytes = 1024 * 1024;
export const maxWorkTaskDetailPages = 20;
export const maxWorkTaskDetailDurationMs = 15_000;

export const maxWorkPayloadDepth = 64;
export const maxWorkPayloadProperties = 10_000;

// The deepest Work Order reference path adds five levels around a captured payload.
export const maxWorkResponseDepth = maxWorkPayloadDepth + 5;
export const maxWorkResponseProperties = 100_000;
