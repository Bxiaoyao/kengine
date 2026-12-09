export function minimumBodyLength(sourceAdapter?: string | null): number {
  return sourceAdapter === "manual" ? 200 : 300;
}
