/**
 * Unit tests for DOM-based video detection.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { inferVideoType, startDOMObservation, stopDOMObservation } from './video-detector-dom';

// Mock chrome.runtime.sendMessage
const mockSendMessage = vi.fn();
vi.stubGlobal('chrome', {
  runtime: {
    sendMessage: mockSendMessage,
  },
});

// Mock crypto.randomUUID
vi.stubGlobal('crypto', {
  randomUUID: () => 'test-uuid-1234',
});

describe('inferVideoType', () => {
  it('should detect mp4 from URL extension', () => {
    expect(inferVideoType('https://example.com/video.mp4')).toBe('mp4');
  });

  it('should detect mp4 from m4v URL extension', () => {
    expect(inferVideoType('https://example.com/video.m4v')).toBe('mp4');
  });

  it('should detect webm from URL extension', () => {
    expect(inferVideoType('https://example.com/video.webm')).toBe('webm');
  });

  it('should detect hls from m3u8 URL extension', () => {
    expect(inferVideoType('https://example.com/stream.m3u8')).toBe('hls');
  });

  it('should detect dash from mpd URL extension', () => {
    expect(inferVideoType('https://example.com/manifest.mpd')).toBe('dash');
  });

  it('should detect mp4 from MIME type', () => {
    expect(inferVideoType('https://cdn.example.com/v/12345', 'video/mp4')).toBe('mp4');
  });

  it('should detect webm from MIME type', () => {
    expect(inferVideoType('https://cdn.example.com/v/12345', 'video/webm')).toBe('webm');
  });

  it('should detect hls from MIME type', () => {
    expect(inferVideoType('https://cdn.example.com/v/stream', 'application/x-mpegURL')).toBe('hls');
  });

  it('should detect dash from MIME type', () => {
    expect(inferVideoType('https://cdn.example.com/v/manifest', 'application/dash+xml')).toBe('dash');
  });

  it('should return null for unrecognized URLs without MIME', () => {
    expect(inferVideoType('https://example.com/some-random-path')).toBeNull();
  });

  it('should prioritize MIME type over URL for HLS', () => {
    // URL looks like MP4 but MIME says HLS
    expect(inferVideoType('https://example.com/video.mp4', 'application/x-mpegURL')).toBe('hls');
  });

  it('should be case-insensitive for URL extensions', () => {
    expect(inferVideoType('https://example.com/VIDEO.MP4')).toBe('mp4');
  });

  it('should be case-insensitive for MIME types', () => {
    expect(inferVideoType('https://example.com/stream', 'VIDEO/MP4')).toBe('mp4');
  });
});

describe('startDOMObservation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSendMessage.mockClear();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    stopDOMObservation();
    vi.useRealTimers();
  });

  it('should detect existing video elements with src attribute', () => {
    const video = document.createElement('video');
    video.src = 'https://example.com/video.mp4';
    document.body.appendChild(video);

    startDOMObservation();

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'VIDEO_DETECTED',
        payload: expect.objectContaining({
          sourceUrl: 'https://example.com/video.mp4',
          type: 'mp4',
          status: 'available',
        }),
      })
    );
  });

  it('should detect video elements with child source elements', () => {
    const video = document.createElement('video');
    const source = document.createElement('source');
    source.setAttribute('src', 'https://example.com/stream.webm');
    source.setAttribute('type', 'video/webm');
    video.appendChild(source);
    document.body.appendChild(video);

    startDOMObservation();

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'VIDEO_DETECTED',
        payload: expect.objectContaining({
          sourceUrl: 'https://example.com/stream.webm',
          type: 'webm',
        }),
      })
    );
  });

  it('should not duplicate detection for same URL', () => {
    const video1 = document.createElement('video');
    video1.src = 'https://example.com/video.mp4';
    const video2 = document.createElement('video');
    video2.src = 'https://example.com/video.mp4';
    document.body.appendChild(video1);
    document.body.appendChild(video2);

    startDOMObservation();

    // Should only send once for the same URL
    const videoDetectedCalls = mockSendMessage.mock.calls.filter(
      (call) => call[0]?.type === 'VIDEO_DETECTED' && call[0]?.payload?.sourceUrl === 'https://example.com/video.mp4'
    );
    expect(videoDetectedCalls).toHaveLength(1);
  });

  it('should detect dynamically added video elements via MutationObserver', async () => {
    startDOMObservation();

    // Clear any initial calls
    mockSendMessage.mockClear();

    // Dynamically add a video element
    const video = document.createElement('video');
    video.src = 'https://example.com/dynamic-video.mp4';
    document.body.appendChild(video);

    // MutationObserver fires asynchronously
    await vi.advanceTimersByTimeAsync(0);

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'VIDEO_DETECTED',
        payload: expect.objectContaining({
          sourceUrl: 'https://example.com/dynamic-video.mp4',
          type: 'mp4',
        }),
      })
    );
  });

  it('should stop observing after 30 seconds', async () => {
    startDOMObservation();
    mockSendMessage.mockClear();

    // Advance past the 30-second window
    await vi.advanceTimersByTimeAsync(30_001);

    // Add a video after the window - should NOT be detected
    const video = document.createElement('video');
    video.src = 'https://example.com/late-video.mp4';
    document.body.appendChild(video);

    await vi.advanceTimersByTimeAsync(0);

    const lateDetections = mockSendMessage.mock.calls.filter(
      (call) => call[0]?.payload?.sourceUrl === 'https://example.com/late-video.mp4'
    );
    expect(lateDetections).toHaveLength(0);
  });

  it('should include page URL in detected video', () => {
    const video = document.createElement('video');
    video.src = 'https://example.com/video.mp4';
    document.body.appendChild(video);

    startDOMObservation();

    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'VIDEO_DETECTED',
        payload: expect.objectContaining({
          pageUrl: expect.any(String),
        }),
      })
    );
  });

  it('should include detection timestamp', () => {
    const video = document.createElement('video');
    video.src = 'https://example.com/video.mp4';
    document.body.appendChild(video);

    const before = Date.now();
    startDOMObservation();

    const payload = mockSendMessage.mock.calls[0]?.[0]?.payload;
    expect(payload?.detectedAt).toBeGreaterThanOrEqual(before);
    expect(payload?.detectedAt).toBeLessThanOrEqual(Date.now());
  });

  it('should generate unique IDs for detected videos', () => {
    const video = document.createElement('video');
    video.src = 'https://example.com/video.mp4';
    document.body.appendChild(video);

    startDOMObservation();

    const payload = mockSendMessage.mock.calls[0]?.[0]?.payload;
    expect(payload?.id).toBe('test-uuid-1234');
  });
});

describe('stopDOMObservation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSendMessage.mockClear();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should stop detecting new video elements after being called', async () => {
    startDOMObservation();
    mockSendMessage.mockClear();

    stopDOMObservation();

    const video = document.createElement('video');
    video.src = 'https://example.com/stopped-video.mp4';
    document.body.appendChild(video);

    await vi.advanceTimersByTimeAsync(0);

    const detections = mockSendMessage.mock.calls.filter(
      (call) => call[0]?.payload?.sourceUrl === 'https://example.com/stopped-video.mp4'
    );
    expect(detections).toHaveLength(0);
  });
});
