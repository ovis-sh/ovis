/** What a phone from before Safari 15.4 lacks and this client uses. It is imported before all else. */
function at<T>(this: ArrayLike<T>, index: number): T | undefined { return this[index < 0 ? this.length + index : index]; }
for (const type of [Array, String]) if (!("at" in type.prototype)) Object.defineProperty(type.prototype, "at", { value: at, configurable: true, writable: true });
// Mermaid needs both; what it copies is plain
(Object as { hasOwn?: typeof Object.hasOwn }).hasOwn ??= (of: object, name: PropertyKey) => Object.prototype.hasOwnProperty.call(of, name);
(globalThis as { structuredClone?: unknown }).structuredClone ??= (value: unknown): unknown => value === undefined ? value : JSON.parse(JSON.stringify(value));

export {};
