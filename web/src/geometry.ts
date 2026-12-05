// Maps a recorded target box onto a screenshot shown with object-fit: contain.
export interface Rect { x: number; y: number; width: number; height: number }
export interface NormalizedBox { x: number; y: number; w: number; h: number }

export function containRect(containerWidth: number, containerHeight: number, imageWidth: number, imageHeight: number): Rect {
  if (containerWidth <= 0 || containerHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) return { x: 0, y: 0, width: 0, height: 0 };
  const scale = Math.min(containerWidth / imageWidth, containerHeight / imageHeight);
  const width = imageWidth * scale, height = imageHeight * scale;
  return { x: (containerWidth - width) / 2, y: (containerHeight - height) / 2, width, height };
}

export function boxInContainer(box: NormalizedBox, content: Rect): Rect {
  return { x: content.x + box.x * content.width, y: content.y + box.y * content.height, width: box.w * content.width, height: box.h * content.height };
}

/** Where Mon's feet go: below the target, else above it, else beside it, always inside the viewport. */
export function monAnchor(target: Rect, containerWidth: number, containerHeight: number, monWidth: number, headroom = 0): { x: number; y: number } {
  const monHeight = monWidth * (534 / 495), gap = 8;
  const below = target.y + target.height + gap + headroom + monHeight; // headroom keeps the speech bubble off the target
  const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
  const centerX = clamp(target.x + target.width / 2, monWidth / 2, containerWidth - monWidth / 2);
  if (below <= containerHeight) return { x: centerX, y: below };
  if (target.y - gap - monHeight >= 0) return { x: centerX, y: target.y - gap };
  const right = target.x + target.width + gap + monWidth / 2;
  const x = right + monWidth / 2 <= containerWidth ? right : target.x - gap - monWidth / 2;
  return { x: clamp(x, monWidth / 2, containerWidth - monWidth / 2), y: clamp(target.y + target.height, monHeight, containerHeight) };
}
