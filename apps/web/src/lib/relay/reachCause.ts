/** What reconnecting found so far while no carrier is up, as RelayTransport.unreached tells it. */
export class ReachCause {
  private found: "pc" | "relay" | undefined;

  constructor(private readonly routeChanged: () => void) {}

  get unreached(): "pc" | "relay" | undefined { return this.found; }

  /** A carrier is up: no cause, told with the route. */
  up(): void { this.found = undefined; }

  unreachedNow(found: "pc" | "relay" | undefined): void {
    if (this.found === found) return;
    this.found = found;
    this.routeChanged();
  }
}
