/**
 * HLS and DASH manifest parser for extracting quality variants and segment information.
 *
 * Parses HLS m3u8 manifests and DASH MPD manifests to extract available quality
 * options including resolution, bitrate, stream URL, estimated size, and codec.
 *
 * Requirements: 1.3, 8.1
 */

import type { QualityOption } from '@shared/types';

/**
 * Represents a variant stream from an HLS master playlist.
 */
export interface HLSVariant {
  bandwidth: number;
  resolution?: { width: number; height: number };
  codecs?: string;
  uri: string;
}

/**
 * Represents a segment from an HLS media playlist.
 */
export interface HLSSegment {
  duration: number;
  uri: string;
}

/**
 * Represents a representation (quality level) from a DASH MPD.
 */
export interface DASHRepresentation {
  id: string;
  bandwidth: number;
  width?: number;
  height?: number;
  codecs?: string;
  baseUrl?: string;
  segmentTemplate?: {
    media?: string;
    initialization?: string;
    timescale?: number;
    duration?: number;
    startNumber?: number;
  };
  segmentTimeline?: Array<{ start?: number; duration: number; repeat?: number }>;
}

/**
 * Resolves a potentially relative URI against a base URL.
 *
 * @param baseUrl - The base URL to resolve against
 * @param relativeUri - The URI to resolve (may be absolute or relative)
 * @returns The resolved absolute URL
 */
export function resolveUrl(baseUrl: string, relativeUri: string): string {
  // If the URI is already absolute, return as-is
  if (relativeUri.startsWith('http://') || relativeUri.startsWith('https://')) {
    return relativeUri;
  }

  try {
    return new URL(relativeUri, baseUrl).href;
  } catch {
    // Fallback: simple path resolution
    const baseDir = baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1);
    return baseDir + relativeUri;
  }
}

/**
 * Parses an HLS (m3u8) manifest and extracts quality variants.
 *
 * Handles both master playlists (containing #EXT-X-STREAM-INF with variant streams)
 * and media playlists (containing segments). For master playlists, extracts all
 * quality variants with their resolution, bitrate, and stream URL. For media
 * playlists, returns a single quality option based on available info.
 *
 * @param manifestUrl - The URL of the manifest (used to resolve relative URIs)
 * @param manifestContent - The raw m3u8 manifest text content
 * @returns Array of QualityOption objects representing available quality variants
 */
export function parseHLSManifest(manifestUrl: string, manifestContent: string): QualityOption[] {
  const lines = manifestContent.split(/\r?\n/).map(line => line.trim());

  // Verify this is an HLS manifest
  if (!lines.some(line => line.startsWith('#EXTM3U'))) {
    return [];
  }

  // Check if this is a master playlist (contains #EXT-X-STREAM-INF)
  const isMasterPlaylist = lines.some(line => line.startsWith('#EXT-X-STREAM-INF'));

  if (isMasterPlaylist) {
    return parseMasterPlaylist(manifestUrl, lines);
  }

  // This is a media playlist - return a single quality based on available info
  return parseMediaPlaylist(manifestUrl, lines);
}

/**
 * Parses a master HLS playlist to extract variant streams.
 *
 * @param manifestUrl - The base URL for resolving relative URIs
 * @param lines - The manifest lines
 * @returns Array of QualityOption objects
 */
function parseMasterPlaylist(manifestUrl: string, lines: string[]): QualityOption[] {
  const variants: HLSVariant[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attributes = parseHLSAttributes(line.substring('#EXT-X-STREAM-INF:'.length));
      const uri = findNextNonCommentLine(lines, i + 1);

      if (uri) {
        const variant: HLSVariant = {
          bandwidth: parseInt(attributes['BANDWIDTH'] ?? '0', 10),
          codecs: attributes['CODECS']?.replace(/"/g, ''),
          uri,
        };

        // Parse RESOLUTION attribute (e.g., "1920x1080")
        const resStr = attributes['RESOLUTION'];
        if (resStr) {
          const [width, height] = resStr.split('x').map(Number);
          if (width && height) {
            variant.resolution = { width, height };
          }
        }

        variants.push(variant);
      }
    }
  }

  return variants.map((variant, index) => {
    const resolution = variant.resolution
      ? `${variant.resolution.width}x${variant.resolution.height}`
      : 'unknown';

    return {
      id: `hls_${index}_${variant.bandwidth}`,
      resolution,
      bitrate: variant.bandwidth,
      streamUrl: resolveUrl(manifestUrl, variant.uri),
      codec: variant.codecs,
    };
  });
}

/**
 * Parses a media HLS playlist (non-master) to extract basic info.
 * Returns a single QualityOption since a media playlist represents one quality level.
 *
 * @param manifestUrl - The base URL for resolving relative URIs
 * @param lines - The manifest lines
 * @returns Array with a single QualityOption, or empty if no segments found
 */
function parseMediaPlaylist(manifestUrl: string, lines: string[]): QualityOption[] {
  let totalDuration = 0;
  let segmentCount = 0;

  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const durationStr = line.substring('#EXTINF:'.length).split(',')[0];
      const duration = parseFloat(durationStr);
      if (!isNaN(duration)) {
        totalDuration += duration;
        segmentCount++;
      }
    }
  }

  if (segmentCount === 0) {
    return [];
  }

  return [{
    id: `hls_media_0`,
    resolution: 'unknown',
    bitrate: 0,
    streamUrl: manifestUrl,
  }];
}

/**
 * Parses HLS attribute string (KEY=VALUE pairs separated by commas).
 * Handles quoted values and numeric values.
 *
 * @param attrString - The attribute string from #EXT-X-STREAM-INF or similar tags
 * @returns Object mapping attribute names to their string values
 */
export function parseHLSAttributes(attrString: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  let remaining = attrString.trim();

  while (remaining.length > 0) {
    // Find the key
    const equalsIdx = remaining.indexOf('=');
    if (equalsIdx === -1) break;

    const key = remaining.substring(0, equalsIdx).trim();
    remaining = remaining.substring(equalsIdx + 1);

    let value: string;
    if (remaining.startsWith('"')) {
      // Quoted value - find closing quote
      const closeQuoteIdx = remaining.indexOf('"', 1);
      if (closeQuoteIdx === -1) {
        value = remaining.substring(1);
        remaining = '';
      } else {
        value = remaining.substring(1, closeQuoteIdx);
        remaining = remaining.substring(closeQuoteIdx + 1);
      }
    } else {
      // Unquoted value - find next comma
      const commaIdx = remaining.indexOf(',');
      if (commaIdx === -1) {
        value = remaining.trim();
        remaining = '';
      } else {
        value = remaining.substring(0, commaIdx).trim();
        remaining = remaining.substring(commaIdx);
      }
    }

    attributes[key] = value;

    // Skip comma separator
    if (remaining.startsWith(',')) {
      remaining = remaining.substring(1).trim();
    }
  }

  return attributes;
}

/**
 * Finds the next non-empty, non-comment line after a given index.
 *
 * @param lines - The array of manifest lines
 * @param startIndex - The index to start searching from
 * @returns The next content line, or null if not found
 */
function findNextNonCommentLine(lines: string[], startIndex: number): string | null {
  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i];
    if (line && !line.startsWith('#')) {
      return line;
    }
  }
  return null;
}

/**
 * Parses a DASH MPD manifest and extracts quality variants.
 *
 * Handles multi-period and multi-adaptation-set MPDs. Extracts representations
 * from video adaptation sets with their resolution, bitrate, codec, and segment info.
 *
 * @param manifestUrl - The URL of the MPD manifest (used to resolve relative URIs)
 * @param manifestContent - The raw MPD XML text content
 * @returns Array of QualityOption objects representing available quality variants
 */
export function parseDASHManifest(manifestUrl: string, manifestContent: string): QualityOption[] {
  const qualityOptions: QualityOption[] = [];

  // Extract mediaPresentationDuration for size estimation
  const durationSeconds = parseMPDDuration(manifestContent);

  // Extract all Representation elements from video AdaptationSets
  const adaptationSets = extractAdaptationSets(manifestContent);

  let index = 0;
  for (const adaptationSet of adaptationSets) {
    // Only process video adaptation sets
    if (!isVideoAdaptationSet(adaptationSet)) {
      continue;
    }

    const representations = extractRepresentations(adaptationSet, manifestUrl);

    for (const rep of representations) {
      const resolution = (rep.width && rep.height)
        ? `${rep.width}x${rep.height}`
        : 'unknown';

      const estimatedSize = durationSeconds && rep.bandwidth
        ? Math.ceil((rep.bandwidth * durationSeconds) / 8)
        : undefined;

      const streamUrl = rep.baseUrl
        ? resolveUrl(manifestUrl, rep.baseUrl)
        : manifestUrl;

      qualityOptions.push({
        id: `dash_${index}_${rep.id ?? rep.bandwidth}`,
        resolution,
        bitrate: rep.bandwidth,
        streamUrl,
        estimatedSize,
        codec: rep.codecs,
      });

      index++;
    }
  }

  return qualityOptions;
}

/**
 * Parses the mediaPresentationDuration from the MPD root element.
 * Duration is in ISO 8601 format (e.g., "PT1H30M10.5S").
 *
 * @param mpdContent - The full MPD XML content
 * @returns Duration in seconds, or undefined if not found
 */
export function parseMPDDuration(mpdContent: string): number | undefined {
  const durationMatch = mpdContent.match(/mediaPresentationDuration="([^"]+)"/);
  if (!durationMatch) return undefined;

  return parseISO8601Duration(durationMatch[1]);
}

/**
 * Parses an ISO 8601 duration string (e.g., "PT1H30M10.5S") to seconds.
 *
 * @param durationStr - The ISO 8601 duration string
 * @returns Duration in seconds, or undefined if parsing fails
 */
export function parseISO8601Duration(durationStr: string): number | undefined {
  const match = durationStr.match(
    /^PT?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/
  );

  if (!match) return undefined;

  const hours = parseFloat(match[1] ?? '0');
  const minutes = parseFloat(match[2] ?? '0');
  const seconds = parseFloat(match[3] ?? '0');

  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Extracts AdaptationSet XML blocks from the MPD content.
 * Uses regex-based extraction since DOMParser is not available in service workers.
 *
 * @param mpdContent - The full MPD XML content
 * @returns Array of AdaptationSet XML strings
 */
export function extractAdaptationSets(mpdContent: string): string[] {
  const sets: string[] = [];
  const regex = /<AdaptationSet[^>]*>[\s\S]*?<\/AdaptationSet>/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(mpdContent)) !== null) {
    sets.push(match[0]);
  }

  return sets;
}

/**
 * Determines if an AdaptationSet is a video adaptation set.
 * Checks for mimeType="video/*" or contentType="video" attributes.
 *
 * @param adaptationSetXml - The AdaptationSet XML string
 * @returns true if this is a video adaptation set
 */
export function isVideoAdaptationSet(adaptationSetXml: string): boolean {
  // Check mimeType attribute
  const mimeTypeMatch = adaptationSetXml.match(/mimeType="([^"]+)"/);
  if (mimeTypeMatch && mimeTypeMatch[1].startsWith('video')) {
    return true;
  }

  // Check contentType attribute
  const contentTypeMatch = adaptationSetXml.match(/contentType="([^"]+)"/);
  if (contentTypeMatch && contentTypeMatch[1].toLowerCase() === 'video') {
    return true;
  }

  // If no explicit type, check if representations have width/height (heuristic for video)
  if (adaptationSetXml.match(/width="\d+"/) && adaptationSetXml.match(/height="\d+"/)) {
    return true;
  }

  return false;
}

/**
 * Extracts Representation elements from an AdaptationSet XML block.
 *
 * @param adaptationSetXml - The AdaptationSet XML string
 * @param manifestUrl - The base URL for resolving relative URIs
 * @returns Array of DASHRepresentation objects
 */
export function extractRepresentations(adaptationSetXml: string, manifestUrl: string): DASHRepresentation[] {
  const representations: DASHRepresentation[] = [];

  // Extract adaptation-set level attributes that may be inherited
  const asCodecs = extractAttribute(adaptationSetXml.split('>')[0], 'codecs');

  // Extract SegmentTemplate at AdaptationSet level
  const asSegmentTemplate = extractSegmentTemplate(adaptationSetXml);

  // Match individual Representation elements (self-closing or with content)
  const repRegex = /<Representation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Representation>)/g;
  let match: RegExpExecArray | null;

  while ((match = repRegex.exec(adaptationSetXml)) !== null) {
    const attrs = match[1];
    const innerContent = match[2] ?? '';

    const id = extractAttribute(attrs, 'id') ?? '';
    const bandwidth = parseInt(extractAttribute(attrs, 'bandwidth') ?? '0', 10);
    const width = parseInt(extractAttribute(attrs, 'width') ?? '0', 10) || undefined;
    const height = parseInt(extractAttribute(attrs, 'height') ?? '0', 10) || undefined;
    const codecs = extractAttribute(attrs, 'codecs') ?? asCodecs;

    // Extract BaseURL from the Representation content
    const baseUrlMatch = innerContent.match(/<BaseURL>([^<]+)<\/BaseURL>/);
    const baseUrl = baseUrlMatch ? baseUrlMatch[1] : undefined;

    // Extract SegmentTemplate at Representation level, fallback to AdaptationSet level
    const repSegmentTemplate = extractSegmentTemplate(innerContent) ?? asSegmentTemplate;

    representations.push({
      id,
      bandwidth,
      width,
      height,
      codecs,
      baseUrl,
      segmentTemplate: repSegmentTemplate,
    });
  }

  return representations;
}

/**
 * Extracts an attribute value from an XML tag's attributes string.
 *
 * @param attrString - The attributes portion of an XML tag
 * @param attrName - The attribute name to extract
 * @returns The attribute value, or undefined if not found
 */
function extractAttribute(attrString: string, attrName: string): string | undefined {
  const regex = new RegExp(`${attrName}="([^"]*)"`, 'i');
  const match = attrString.match(regex);
  return match ? match[1] : undefined;
}

/**
 * Extracts a SegmentTemplate from an XML block.
 *
 * @param xmlBlock - The XML content to search for a SegmentTemplate
 * @returns SegmentTemplate object, or undefined if not found
 */
function extractSegmentTemplate(xmlBlock: string): DASHRepresentation['segmentTemplate'] | undefined {
  const templateMatch = xmlBlock.match(/<SegmentTemplate\b([^>]*?)(?:\/>|>[\s\S]*?<\/SegmentTemplate>)/);
  if (!templateMatch) return undefined;

  const attrs = templateMatch[1];

  return {
    media: extractAttribute(attrs, 'media'),
    initialization: extractAttribute(attrs, 'initialization'),
    timescale: parseInt(extractAttribute(attrs, 'timescale') ?? '0', 10) || undefined,
    duration: parseInt(extractAttribute(attrs, 'duration') ?? '0', 10) || undefined,
    startNumber: parseInt(extractAttribute(attrs, 'startNumber') ?? '1', 10),
  };
}

/**
 * Fetches a manifest from the given URL and parses it based on type.
 *
 * Uses the Fetch API to retrieve the manifest content, then delegates
 * to the appropriate parser based on the manifest type.
 *
 * @param url - The URL of the manifest to fetch
 * @param type - The type of manifest ('hls' or 'dash')
 * @returns Promise resolving to an array of QualityOption objects
 * @throws Error if fetch fails or manifest is unparseable
 */
export async function fetchAndParseManifest(url: string, type: 'hls' | 'dash'): Promise<QualityOption[]> {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Failed to fetch manifest: HTTP ${response.status} ${response.statusText}`);
  }

  const manifestContent = await response.text();

  if (type === 'hls') {
    return parseHLSManifest(url, manifestContent);
  } else {
    return parseDASHManifest(url, manifestContent);
  }
}
