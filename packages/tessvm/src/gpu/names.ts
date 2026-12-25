/** @fileoverview How a work's names ask for the graphics card. */
export const GPU_PREFIX = '$GPU';

export function isGpuName(name: string): boolean {
  return name.trim().startsWith(GPU_PREFIX);
}
