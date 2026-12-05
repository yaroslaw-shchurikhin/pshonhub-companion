import { describe, expect, it } from 'vitest';
import { documentPatterns, linkPatterns, parseAnyPage, parseMedia } from '../../src/providers/registry';
import { parsePlaylistData, parseVideoDetails, youtubePlaylistId, youtubeVideoId } from '../../src/providers/youtube';
import { twitchCanonical } from '../../src/providers/twitch';
import { isMediaFile } from '../../src/providers/web';
import { extractJsonAfter } from '../../src/providers/json';

const u = (s: string) => new URL(s);

describe('youtube', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?t=10', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ?feature=share', 'dQw4w9WgXcQ'],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
  ])('reads the video id from %s', (url, id) => {
    expect(youtubeVideoId(u(url))).toBe(id);
  });

  it.each(['https://www.youtube.com/', 'https://www.youtube.com/watch?v=bad', 'https://example.org/watch?v=dQw4w9WgXcQ'])(
    'finds no video in %s',
    (url) => {
      expect(youtubeVideoId(u(url))).toBeNull();
    },
  );

  it('reads playlists', () => {
    expect(youtubePlaylistId(u('https://www.youtube.com/playlist?list=PLabc_-123'))).toBe('PLabc_-123');
    expect(youtubePlaylistId(u('https://www.youtube.com/playlist?list=bad%20id'))).toBeNull();
  });

  it('builds a canonical item and a playlist reference', () => {
    const parsed = parseMedia('https://youtu.be/dQw4w9WgXcQ?list=PLx');
    expect(parsed?.provider).toBe('youtube');
    expect(parsed?.item).toMatchObject({
      source: 'youtube',
      locator: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
    });
    expect(parsed?.playlist).toEqual({ id: 'PLx', url: 'https://www.youtube.com/playlist?list=PLx' });
  });

  it('parses a playlist page without a video', () => {
    const parsed = parseMedia('https://www.youtube.com/playlist?list=PLabc');
    expect(parsed?.item).toBeUndefined();
    expect(parsed?.playlist?.id).toBe('PLabc');
  });

  it('reads video details from the watch page', () => {
    const html = `<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"dQw4w9WgXcQ","title":"Song \\"x\\"","author":"Artist","lengthSeconds":"213","isLiveContent":false}};var other = {};</script>`;
    expect(parseVideoDetails(html)).toMatchObject({ title: 'Song "x"', author: 'Artist', duration: 213, live: false });
  });

  it('reads playlist entries and the continuation token', () => {
    const data = {
      contents: [
        { playlistVideoRenderer: { videoId: 'aaaaaaaaaaa', title: { runs: [{ text: 'One' }] }, lengthSeconds: '60' } },
        { playlistVideoRenderer: { videoId: 'bbbbbbbbbbb', title: { simpleText: 'Two' }, lengthSeconds: '120' } },
        { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'NEXT' } } } },
      ],
    };
    const page = parsePlaylistData(data);
    expect(page.items.map((i) => i.locator)).toEqual([
      'https://www.youtube.com/watch?v=aaaaaaaaaaa',
      'https://www.youtube.com/watch?v=bbbbbbbbbbb',
    ]);
    expect(page.items[1]?.title).toBe('Two');
    expect(page.continuation).toBe('NEXT');
  });
});

describe('youtube lockup playlists', () => {
  it('reads lockup view models used by current playlist pages', () => {
    const lockup = (id: string, title: string, badge: string) => ({
      lockupViewModel: {
        contentId: id,
        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
        contentImage: {
          thumbnailViewModel: {
            overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: badge } }] } }],
          },
        },
        metadata: {
          lockupMetadataViewModel: {
            title: { content: title },
            metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Author' } }] }] } },
          },
        },
      },
    });
    const data = {
      contents: [
        lockup('ccccccccccc', 'First', '1:02:03'),
        lockup('ddddddddddd', 'Second', 'LIVE'),
        { lockupViewModel: { contentId: 'PLxyz', contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST' } },
        { continuationItemViewModel: { continuationCommand: { token: 'MORE' } } },
      ],
    };
    const page = parsePlaylistData(data);
    expect(page.items.map((i) => [i.locator, i.title, i.author, i.duration])).toEqual([
      ['https://www.youtube.com/watch?v=ccccccccccc', 'First', 'Author', 3723],
      ['https://www.youtube.com/watch?v=ddddddddddd', 'Second', 'Author', 0],
    ]);
    expect(page.continuation).toBe('MORE');
  });
});

describe('twitch', () => {
  it.each([
    ['https://www.twitch.tv/somechannel', 'https://www.twitch.tv/somechannel', 'live'],
    ['https://m.twitch.tv/somechannel', 'https://www.twitch.tv/somechannel', 'live'],
    ['https://www.twitch.tv/videos/123456789', 'https://www.twitch.tv/videos/123456789', 'video'],
    ['https://www.twitch.tv/somechannel/clip/FunnyClipSlug-abc', 'https://clips.twitch.tv/FunnyClipSlug-abc', 'clip'],
    ['https://clips.twitch.tv/FunnyClipSlug-abc', 'https://clips.twitch.tv/FunnyClipSlug-abc', 'clip'],
  ])('reads %s', (url, locator, kind) => {
    expect(twitchCanonical(u(url))).toMatchObject({ locator, kind });
  });

  it.each(['https://www.twitch.tv/', 'https://www.twitch.tv/directory', 'https://www.twitch.tv/settings/profile'])(
    'ignores %s',
    (url) => {
      expect(twitchCanonical(u(url))).toBeNull();
    },
  );

  it('marks channels as live', () => {
    expect(parseMedia('https://www.twitch.tv/somechannel')?.item).toMatchObject({ source: 'twitch', live: true });
  });
});

describe('web', () => {
  it('detects direct media files', () => {
    expect(isMediaFile(u('https://cdn.example.org/a/b/movie.MP4'))).toBe(true);
    expect(isMediaFile(u('https://cdn.example.org/stream.m3u8?token=1'))).toBe(true);
    expect(isMediaFile(u('https://example.org/page.html'))).toBe(false);
    expect(parseMedia('https://cdn.example.org/a/My%20Movie.mkv#t=3')?.item).toMatchObject({
      source: 'direct',
      locator: 'https://cdn.example.org/a/My%20Movie.mkv',
      title: 'My Movie.mkv',
    });
  });

  it('accepts known yt-dlp sites and rejects unknown pages', () => {
    expect(parseMedia('https://vimeo.com/123456')?.item?.source).toBe('web');
    expect(parseMedia('https://vimeo.com/')).toBeNull();
    expect(parseMedia('https://example.org/article')).toBeNull();
    expect(parseMedia('https://user:pw@vimeo.com/1')).toBeNull();
    expect(parseMedia('file:///etc/passwd')).toBeNull();
  });

  it('allows any page only when requested', () => {
    expect(parseAnyPage('https://example.org/article')?.item).toMatchObject({ source: 'web', locator: 'https://example.org/article' });
    expect(parseAnyPage('chrome://settings')).toBeNull();
  });
});

describe('registry', () => {
  it('respects enabled providers', () => {
    expect(parseMedia('https://www.twitch.tv/somechannel', ['youtube'])).toBeNull();
    expect(parseMedia('https://www.twitch.tv/somechannel', ['twitch'])?.provider).toBe('twitch');
    expect(documentPatterns(['twitch'])).toContain('*://www.twitch.tv/*');
    expect(documentPatterns(['twitch'])).not.toContain('*://www.youtube.com/*');
    expect(linkPatterns(['web'])).toContain('*://*/*.mp4');
  });

  it('rejects oversized URLs', () => {
    expect(parseMedia(`https://www.youtube.com/watch?v=dQw4w9WgXcQ&x=${'a'.repeat(5000)}`)).toBeNull();
  });
});

describe('json helpers', () => {
  it('extracts balanced JSON with strings that contain braces', () => {
    const text = 'x = {"a":"}{","b":{"c":[1,2]}}; tail';
    expect(extractJsonAfter(text, 'x = ')).toEqual({ a: '}{', b: { c: [1, 2] } });
    expect(extractJsonAfter(text, 'missing')).toBeUndefined();
  });
});
