export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function clamp255(n: number): number {
  return Math.max(0, Math.min(255, n));
}

export function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}
