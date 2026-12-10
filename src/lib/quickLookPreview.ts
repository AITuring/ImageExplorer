export function snapThumbnailSize(value: number, steps: readonly number[]): number {
  if (steps.length === 0) return value;
  return steps.find((step) => value <= step) ?? steps[steps.length - 1];
}

export function getPreviewZoomFactor(value: number): number {
  return Math.min(4, Math.max(1, value));
}

export function shouldUpgradeNativePreview(currentSize: number, requestedSize: number): boolean {
  if (currentSize <= 0) return true;
  if (requestedSize <= currentSize) return false;
  return requestedSize / currentSize >= 1.2;
}
