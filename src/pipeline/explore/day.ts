const dayMs = 86_400_000;

export function shanghaiDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function parseShanghaiDay(day: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) throw new Error(`无效日期：${day}`);
  return new Date(`${day}T12:00:00+08:00`);
}

export function addShanghaiDays(day: string, days: number): string {
  return shanghaiDay(new Date(parseShanghaiDay(day).getTime() + days * dayMs));
}

export function shanghaiDayIndex(day: string): number {
  return Math.floor(parseShanghaiDay(day).getTime() / dayMs);
}

export function daysBetween(from: string, to: string): number {
  return shanghaiDayIndex(to) - shanghaiDayIndex(from);
}

export function shanghaiDayStartIso(day: string): string {
  return new Date(`${day}T00:00:00+08:00`).toISOString();
}
