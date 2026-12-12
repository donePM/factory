const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * DNS rebinding: a foreign page whose name resolves to 127.0.0.1 reaches the UI as same-origin,
 * but under its own Host. Only loopback names and the host of ORIGIN are the UI.
 */
export function allowedHost(host: string | null, origin: string | undefined): boolean {
  if (!host) return false;
  if (origin && host === new URL(origin).host) return true;
  return LOOPBACK.has(host.replace(/:\d+$/, ''));
}
