import { describe, expect, it } from 'vitest';
import { parseStreamUrl, streamUrlField } from './streams.js';

describe('stream links', () => {
  it('embeds YouTube in every common shape, without cookies', () => {
    for (const u of ['https://www.youtube.com/watch?v=abc123XYZ_-', 'https://youtu.be/abc123XYZ_-', 'youtube.com/live/abc123XYZ_-?si=1', 'https://m.youtube.com/embed/abc123XYZ_-']) {
      expect(parseStreamUrl(u)?.embedUrl).toBe('https://www.youtube-nocookie.com/embed/abc123XYZ_-?rel=0');
    }
    expect(parseStreamUrl('https://www.youtube.com/@club')?.embedUrl).toBeNull();
  });
  it('embeds Twitch with this site as parent and Facebook video, but only links TikTok and others', () => {
    expect(parseStreamUrl('https://www.twitch.tv/chabuka_live', 'example.com')?.embedUrl).toBe('https://player.twitch.tv/?channel=chabuka_live&parent=example.com&muted=false');
    expect(parseStreamUrl('https://www.facebook.com/club/videos/123')?.embedUrl).toContain('facebook.com/plugins/video.php?href=');
    expect(parseStreamUrl('https://www.tiktok.com/@club/live')).toMatchObject({ provider: 'tiktok', embedUrl: null });
    expect(parseStreamUrl('https://example.org/live')).toMatchObject({ provider: 'other', embedUrl: null });
  });
  it('refuses junk and non-web links, and upgrades http', () => {
    expect(parseStreamUrl('javascript:alert(1)')).toBeNull();
    expect(parseStreamUrl('')).toBeNull();
    expect(parseStreamUrl('http://youtu.be/abc123XYZ_-')?.watchUrl).toBe('https://youtu.be/abc123XYZ_-');
  });
  it('validates the form field', () => {
    expect(streamUrlField.parse('')).toBeNull();
    expect(streamUrlField.parse(undefined)).toBeUndefined();
    expect(() => streamUrlField.parse('not a link at all')).toThrow(/live stream/);
  });
});
