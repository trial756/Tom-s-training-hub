// A controllable clock: `new Date()` and `Date.now()` read the simulated time,
// every other use of Date is untouched. Run with TZ=America/Chicago so local
// dates match Tom's.
const RealDate = Date;
let current = RealDate.now();

class SimDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(current);
    // @ts-expect-error — forwarding Date's overloads
    else super(...args);
  }
  static now() {
    return current;
  }
}

export function installClock() {
  (globalThis as { Date: DateConstructor }).Date = SimDate as unknown as DateConstructor;
}

/** Sets the clock to a local date and hour. */
export function setClock(dateKey: string, hour = 7, minute = 0) {
  current = new RealDate(`${dateKey}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`).getTime();
}

export function addDays(key: string, n: number) {
  const d = new RealDate(`${key}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const dowOf = (key: string) => new RealDate(`${key}T12:00:00`).getDay();
