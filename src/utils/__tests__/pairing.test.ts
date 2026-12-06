import { applyPairing, normalizeServerUrl, parsePairingCode } from '../pairing';
import { useSettings } from '../../store/settings';

describe('parsePairingCode', () => {
  it('reads the deep link printed by npm run pair', () => {
    const link = `komfy://setup?u=${encodeURIComponent('http://100.64.0.1:8188')}&s=${encodeURIComponent('http://100.64.0.1:8189')}&t=abc123`;
    expect(parsePairingCode(link)).toEqual({ serverUrl: 'http://100.64.0.1:8188', supervisorUrl: 'http://100.64.0.1:8189', token: 'abc123' });
  });

  it('accepts a bare query and partial codes', () => {
    expect(parsePairingCode('  u=http%3A%2F%2Fmy-mac%3A8188&t=tok ')).toEqual({ serverUrl: 'http://my-mac:8188', supervisorUrl: '', token: 'tok' });
    // A key that only ends another one is not that key.
    expect(parsePairingCode('?xt=no&s=http%3A%2F%2Fa%3A8189')).toEqual({ serverUrl: '', supervisorUrl: 'http://a:8189', token: '' });
    expect(parsePairingCode('?t=%E0%A4%A')).toEqual({ serverUrl: '', supervisorUrl: '', token: '%E0%A4%A' });
  });

  it('refuses another scheme, empty input and unrelated text', () => {
    expect(parsePairingCode('https://evil.example/?u=x&t=y')).toBeNull();
    expect(parsePairingCode('')).toBeNull();
    expect(parsePairingCode('hello')).toBeNull();
  });
});

describe('applyPairing', () => {
  it('writes only the fields the code carries', () => {
    useSettings.setState({ serverUrl: 'http://old:8188', supervisorUrl: 'http://old:8189', supervisorToken: 'old' });
    applyPairing({ serverUrl: '', supervisorUrl: '', token: 'new' });
    expect(useSettings.getState()).toMatchObject({ serverUrl: 'http://old:8188', supervisorToken: 'new' });
    applyPairing({ serverUrl: 'http://a:8188', supervisorUrl: 'http://a:8189', token: '' });
    expect(useSettings.getState()).toMatchObject({ serverUrl: 'http://a:8188', supervisorUrl: 'http://a:8189', supervisorToken: 'new' });
  });
});

describe('normalizeServerUrl', () => {
  it('adds the scheme and the default port', () => {
    expect(normalizeServerUrl('100.64.0.1')).toBe('http://100.64.0.1:8188');
    expect(normalizeServerUrl(' my-mac/ ')).toBe('http://my-mac:8188');
    expect(normalizeServerUrl('https://host:9000/')).toBe('https://host:9000');
    expect(normalizeServerUrl('')).toBe('');
  });
});
