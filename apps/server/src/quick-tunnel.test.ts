import assert from 'node:assert/strict';
import test from 'node:test';
import { quickTunnelOrigin } from './quick-tunnel.js';

test('connector parsing ignores an earlier API diagnostic and accepts only the generated tunnel origin', () => {
  assert.equal(
    quickTunnelOrigin(
      'retry https://api.trycloudflare.com/tunnel\n| https://synthetic-example.trycloudflare.com |',
    ),
    'https://synthetic-example.trycloudflare.com',
  );
  assert.equal(quickTunnelOrigin('| https://synthetic-example.trycloud'), null);
});

test('connector parsing rejects URL credentials, other domains, API endpoints, ports and private URL parameters', () => {
  const syntheticCredential = new URL('https://synthetic.trycloudflare.com');
  syntheticCredential.username = 'synthetic';
  syntheticCredential.password = 'invalid';
  assert.equal(quickTunnelOrigin(syntheticCredential.href), null);
  for (const value of [
    'http://synthetic.trycloudflare.com',
    'https://api.trycloudflare.com',
    'https://synthetic.trycloudflare.com.evil.invalid',
    'https://synthetic.trycloudflare.com:444',
    'https://synthetic.trycloudflare.com?password=synthetic',
    'https://synthetic.trycloudflare.com/path',
  ])
    assert.equal(quickTunnelOrigin(value), null);
});
