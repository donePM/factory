import { describe, expect, it } from 'vitest';
import { allowedHost } from './host.ts';

describe('allowedHost', () => {
  it('lets loopback and the ORIGIN host in, a rebound name not', () => {
    expect(allowedHost('127.0.0.1:8080', undefined)).toBe(true);
    expect(allowedHost('localhost:5173', undefined)).toBe(true);
    expect(allowedHost('[::1]:8080', undefined)).toBe(true);
    expect(allowedHost('factory.example.com', 'https://factory.example.com')).toBe(true);
    expect(allowedHost('evil.example:8080', 'http://127.0.0.1:8080')).toBe(false);
    expect(allowedHost('127.0.0.1.evil.example', undefined)).toBe(false);
    expect(allowedHost(null, undefined)).toBe(false);
  });
});
