/**
 * Unit tests for HLS/DASH manifest parsing.
 *
 * Tests cover:
 * - HLS master playlist parsing with multiple variants
 * - HLS media playlist parsing
 * - DASH MPD parsing with multiple representations
 * - URL resolution (relative and absolute)
 * - ISO 8601 duration parsing
 * - Edge cases: empty manifests, missing attributes
 *
 * Requirements: 1.3, 8.1
 */

import { describe, it, expect, vi } from 'vitest';
import {
  parseHLSManifest,
  parseDASHManifest,
  fetchAndParseManifest,
  resolveUrl,
  parseHLSAttributes,
  parseISO8601Duration,
  parseMPDDuration,
  extractAdaptationSets,
  isVideoAdaptationSet,
  extractRepresentations,
} from './manifest-parser';

describe('parseHLSManifest', () => {
  it('should parse a master playlist with multiple variants', () => {
    const manifestUrl = 'https://example.com/video/master.m3u8';
    const manifestContent = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"
360p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
1080p.m3u8`;

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(3);

    expect(result[0]).toEqual({
      id: 'hls_0_800000',
      resolution: '640x360',
      bitrate: 800000,
      streamUrl: 'https://example.com/video/360p.m3u8',
      codec: 'avc1.4d401e,mp4a.40.2',
    });

    expect(result[1]).toEqual({
      id: 'hls_1_1400000',
      resolution: '1280x720',
      bitrate: 1400000,
      streamUrl: 'https://example.com/video/720p.m3u8',
      codec: 'avc1.4d401f,mp4a.40.2',
    });

    expect(result[2]).toEqual({
      id: 'hls_2_5000000',
      resolution: '1920x1080',
      bitrate: 5000000,
      streamUrl: 'https://example.com/video/1080p.m3u8',
      codec: 'avc1.640028,mp4a.40.2',
    });
  });

  it('should handle absolute URIs in variant streams', () => {
    const manifestUrl = 'https://example.com/video/master.m3u8';
    const manifestContent = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720
https://cdn.example.com/video/720p/index.m3u8`;

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].streamUrl).toBe('https://cdn.example.com/video/720p/index.m3u8');
  });

  it('should handle variants without resolution', () => {
    const manifestUrl = 'https://example.com/master.m3u8';
    const manifestContent = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=500000
audio-only.m3u8`;

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].resolution).toBe('unknown');
    expect(result[0].bitrate).toBe(500000);
  });

  it('should handle variants without codecs', () => {
    const manifestUrl = 'https://example.com/master.m3u8';
    const manifestContent = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080
1080p.m3u8`;

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].codec).toBeUndefined();
  });

  it('should return a single quality for media playlists', () => {
    const manifestUrl = 'https://example.com/video/720p.m3u8';
    const manifestContent = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:10.0,
segment001.ts
#EXTINF:10.0,
segment002.ts
#EXTINF:8.5,
segment003.ts
#EXT-X-ENDLIST`;

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('hls_media_0');
    expect(result[0].streamUrl).toBe(manifestUrl);
  });

  it('should return empty array for invalid manifest (no #EXTM3U)', () => {
    const manifestUrl = 'https://example.com/video.m3u8';
    const manifestContent = 'This is not a valid manifest';

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(0);
  });

  it('should return empty array for empty manifest with header', () => {
    const manifestUrl = 'https://example.com/video.m3u8';
    const manifestContent = '#EXTM3U\n';

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(0);
  });

  it('should handle Windows-style line endings', () => {
    const manifestUrl = 'https://example.com/master.m3u8';
    const manifestContent = '#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\r\n720p.m3u8\r\n';

    const result = parseHLSManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].resolution).toBe('1280x720');
  });
});

describe('parseDASHManifest', () => {
  it('should parse a simple MPD with multiple representations', () => {
    const manifestUrl = 'https://example.com/video/manifest.mpd';
    const manifestContent = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT1H30M0S" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4" codecs="avc1.640028">
      <Representation id="1" bandwidth="800000" width="640" height="360">
        <BaseURL>360p/init.mp4</BaseURL>
      </Representation>
      <Representation id="2" bandwidth="1400000" width="1280" height="720">
        <BaseURL>720p/init.mp4</BaseURL>
      </Representation>
      <Representation id="3" bandwidth="5000000" width="1920" height="1080">
        <BaseURL>1080p/init.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const result = parseDASHManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(3);

    expect(result[0]).toEqual({
      id: 'dash_0_1',
      resolution: '640x360',
      bitrate: 800000,
      streamUrl: 'https://example.com/video/360p/init.mp4',
      estimatedSize: Math.ceil((800000 * 5400) / 8), // 1H30M = 5400s
      codec: 'avc1.640028',
    });

    expect(result[1]).toEqual({
      id: 'dash_1_2',
      resolution: '1280x720',
      bitrate: 1400000,
      streamUrl: 'https://example.com/video/720p/init.mp4',
      estimatedSize: Math.ceil((1400000 * 5400) / 8),
      codec: 'avc1.640028',
    });

    expect(result[2]).toEqual({
      id: 'dash_2_3',
      resolution: '1920x1080',
      bitrate: 5000000,
      streamUrl: 'https://example.com/video/1080p/init.mp4',
      estimatedSize: Math.ceil((5000000 * 5400) / 8),
      codec: 'avc1.640028',
    });
  });

  it('should skip audio-only adaptation sets', () => {
    const manifestUrl = 'https://example.com/manifest.mpd';
    const manifestContent = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT10M0S" type="static">
  <Period>
    <AdaptationSet mimeType="audio/mp4" codecs="mp4a.40.2">
      <Representation id="audio1" bandwidth="128000">
        <BaseURL>audio/128k.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="video/mp4" codecs="avc1.4d401f">
      <Representation id="video1" bandwidth="2000000" width="1280" height="720">
        <BaseURL>video/720p.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const result = parseDASHManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].resolution).toBe('1280x720');
    expect(result[0].codec).toBe('avc1.4d401f');
  });

  it('should handle representations with codecs at representation level', () => {
    const manifestUrl = 'https://example.com/manifest.mpd';
    const manifestContent = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT5M0S" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="1" bandwidth="1500000" width="1280" height="720" codecs="avc1.4d401f">
        <BaseURL>720p.mp4</BaseURL>
      </Representation>
      <Representation id="2" bandwidth="4000000" width="1920" height="1080" codecs="avc1.640028">
        <BaseURL>1080p.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const result = parseDASHManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(2);
    expect(result[0].codec).toBe('avc1.4d401f');
    expect(result[1].codec).toBe('avc1.640028');
  });

  it('should handle MPD without mediaPresentationDuration', () => {
    const manifestUrl = 'https://example.com/live.mpd';
    const manifestContent = `<?xml version="1.0"?>
<MPD type="dynamic">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="1" bandwidth="2000000" width="1280" height="720">
        <BaseURL>stream.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const result = parseDASHManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].estimatedSize).toBeUndefined();
  });

  it('should use manifest URL as streamUrl when no BaseURL', () => {
    const manifestUrl = 'https://example.com/manifest.mpd';
    const manifestContent = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT1M0S" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="1" bandwidth="1000000" width="854" height="480" />
    </AdaptationSet>
  </Period>
</MPD>`;

    const result = parseDASHManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].streamUrl).toBe(manifestUrl);
  });

  it('should handle contentType="video" for adaptation set detection', () => {
    const manifestUrl = 'https://example.com/manifest.mpd';
    const manifestContent = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT2M0S" type="static">
  <Period>
    <AdaptationSet contentType="video">
      <Representation id="1" bandwidth="3000000" width="1920" height="1080" codecs="avc1.640028">
        <BaseURL>video.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const result = parseDASHManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(1);
    expect(result[0].resolution).toBe('1920x1080');
  });

  it('should return empty array for MPD with no video adaptation sets', () => {
    const manifestUrl = 'https://example.com/manifest.mpd';
    const manifestContent = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT5M0S" type="static">
  <Period>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="1" bandwidth="128000">
        <BaseURL>audio.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const result = parseDASHManifest(manifestUrl, manifestContent);

    expect(result).toHaveLength(0);
  });
});

describe('resolveUrl', () => {
  it('should return absolute URLs unchanged', () => {
    const result = resolveUrl(
      'https://example.com/video/master.m3u8',
      'https://cdn.other.com/stream.m3u8'
    );
    expect(result).toBe('https://cdn.other.com/stream.m3u8');
  });

  it('should resolve relative URLs against base', () => {
    const result = resolveUrl(
      'https://example.com/video/master.m3u8',
      '720p.m3u8'
    );
    expect(result).toBe('https://example.com/video/720p.m3u8');
  });

  it('should resolve path-relative URLs', () => {
    const result = resolveUrl(
      'https://example.com/video/hls/master.m3u8',
      '../720p/index.m3u8'
    );
    expect(result).toBe('https://example.com/video/720p/index.m3u8');
  });

  it('should handle http:// absolute URLs', () => {
    const result = resolveUrl(
      'https://example.com/video.m3u8',
      'http://other.com/stream.m3u8'
    );
    expect(result).toBe('http://other.com/stream.m3u8');
  });
});

describe('parseHLSAttributes', () => {
  it('should parse bandwidth and resolution', () => {
    const attrs = parseHLSAttributes('BANDWIDTH=1400000,RESOLUTION=1280x720');
    expect(attrs['BANDWIDTH']).toBe('1400000');
    expect(attrs['RESOLUTION']).toBe('1280x720');
  });

  it('should parse quoted codecs', () => {
    const attrs = parseHLSAttributes('BANDWIDTH=5000000,CODECS="avc1.640028,mp4a.40.2"');
    expect(attrs['BANDWIDTH']).toBe('5000000');
    expect(attrs['CODECS']).toBe('avc1.640028,mp4a.40.2');
  });

  it('should handle complex attribute strings', () => {
    const attrs = parseHLSAttributes(
      'BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30'
    );
    expect(attrs['BANDWIDTH']).toBe('3000000');
    expect(attrs['RESOLUTION']).toBe('1920x1080');
    expect(attrs['CODECS']).toBe('avc1.640028,mp4a.40.2');
    expect(attrs['FRAME-RATE']).toBe('30');
  });

  it('should handle empty string', () => {
    const attrs = parseHLSAttributes('');
    expect(Object.keys(attrs)).toHaveLength(0);
  });
});

describe('parseISO8601Duration', () => {
  it('should parse hours, minutes, and seconds', () => {
    expect(parseISO8601Duration('PT1H30M10S')).toBe(5410);
  });

  it('should parse seconds only', () => {
    expect(parseISO8601Duration('PT120S')).toBe(120);
  });

  it('should parse minutes and seconds', () => {
    expect(parseISO8601Duration('PT5M30S')).toBe(330);
  });

  it('should parse fractional seconds', () => {
    expect(parseISO8601Duration('PT10.5S')).toBe(10.5);
  });

  it('should parse hours only', () => {
    expect(parseISO8601Duration('PT2H')).toBe(7200);
  });

  it('should return undefined for invalid format', () => {
    expect(parseISO8601Duration('invalid')).toBeUndefined();
  });
});

describe('parseMPDDuration', () => {
  it('should extract and parse duration from MPD', () => {
    const mpd = '<MPD mediaPresentationDuration="PT1H0M0S" type="static"></MPD>';
    expect(parseMPDDuration(mpd)).toBe(3600);
  });

  it('should return undefined if no duration present', () => {
    const mpd = '<MPD type="dynamic"></MPD>';
    expect(parseMPDDuration(mpd)).toBeUndefined();
  });
});

describe('extractAdaptationSets', () => {
  it('should extract multiple adaptation sets', () => {
    const mpd = `<Period>
      <AdaptationSet mimeType="video/mp4">
        <Representation id="1" bandwidth="1000000"/>
      </AdaptationSet>
      <AdaptationSet mimeType="audio/mp4">
        <Representation id="2" bandwidth="128000"/>
      </AdaptationSet>
    </Period>`;

    const result = extractAdaptationSets(mpd);
    expect(result).toHaveLength(2);
  });
});

describe('isVideoAdaptationSet', () => {
  it('should identify video by mimeType', () => {
    expect(isVideoAdaptationSet('<AdaptationSet mimeType="video/mp4"></AdaptationSet>')).toBe(true);
  });

  it('should identify video by contentType', () => {
    expect(isVideoAdaptationSet('<AdaptationSet contentType="video"></AdaptationSet>')).toBe(true);
  });

  it('should reject audio by mimeType', () => {
    expect(isVideoAdaptationSet('<AdaptationSet mimeType="audio/mp4"></AdaptationSet>')).toBe(false);
  });

  it('should identify video by width/height heuristic', () => {
    expect(isVideoAdaptationSet('<AdaptationSet><Representation width="1920" height="1080"/></AdaptationSet>')).toBe(true);
  });
});

describe('fetchAndParseManifest', () => {
  it('should fetch and parse HLS manifest', async () => {
    const mockManifest = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720
720p.m3u8`;

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(mockManifest),
    });

    const result = await fetchAndParseManifest('https://example.com/master.m3u8', 'hls');

    expect(result).toHaveLength(1);
    expect(result[0].resolution).toBe('1280x720');
    expect(result[0].bitrate).toBe(2000000);
  });

  it('should fetch and parse DASH manifest', async () => {
    const mockManifest = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT2M0S" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="1" bandwidth="3000000" width="1920" height="1080" codecs="avc1.640028">
        <BaseURL>video.mp4</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(mockManifest),
    });

    const result = await fetchAndParseManifest('https://example.com/manifest.mpd', 'dash');

    expect(result).toHaveLength(1);
    expect(result[0].resolution).toBe('1920x1080');
    expect(result[0].bitrate).toBe(3000000);
  });

  it('should throw error on HTTP failure', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
    });

    await expect(
      fetchAndParseManifest('https://example.com/missing.m3u8', 'hls')
    ).rejects.toThrow('Failed to fetch manifest: HTTP 404 Not Found');
  });
});
