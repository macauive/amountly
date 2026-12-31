export function contentSecurityPolicy(nonce: string, development: boolean) {
  if (!/^[A-Za-z0-9+/=_-]+$/.test(nonce)) throw new Error('Invalid CSP nonce')
  const connections = ["'self'"]
  if (development) connections.push('ws://localhost:*', 'ws://127.0.0.1:*')
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    // Radix positioning, charts and theme transitions require inline styles.
    "style-src 'self' 'unsafe-inline'",
    `connect-src ${connections.join(' ')}`,
    "img-src 'self' blob: data:", "font-src 'self'", "worker-src 'self' blob:",
    "object-src 'none'", "frame-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ')
}
