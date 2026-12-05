export function collectSecrets(value: unknown): Set<string>;
export function redact<T>(value: T, known?: Iterable<string>): T;
