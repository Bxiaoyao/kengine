export async function mapConcurrent<T, U>(
  values: readonly T[], concurrency: number, operation: (input: T) => Promise<U>,
): Promise<U[]> {
  const results: U[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < values.length) {
      const index = cursor++;
      results[index] = await operation(values[index]);
    }
  };
  const workers = await Promise.allSettled(Array.from({ length: Math.min(values.length, concurrency) }, worker));
  const failed = workers.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return results;
}
