// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { videoPlayerHtml, videoSource } from '../../js/core/workout/form-video.js';

const embed = (src, more = {}) => expect.objectContaining({ kind: 'embed', src, tall: false, ...more });

describe('videoSource: how the app can play a link', () => {
    it.each([
        'https://www.youtube.com/watch?v=n8TOta_pfr4',
        'https://m.youtube.com/watch?app=desktop&v=n8TOta_pfr4',
        'https://youtu.be/n8TOta_pfr4?si=abc',
        'https://www.youtube.com/embed/n8TOta_pfr4',
        'https://www.youtube-nocookie.com/embed/n8TOta_pfr4',
        'youtube.com/watch?v=n8TOta_pfr4',
    ])('plays a YouTube link inside the app: %s', (url) => {
        expect(videoSource(url)).toEqual(embed('https://www.youtube.com/embed/n8TOta_pfr4', { site: 'YouTube' }));
    });

    it.each([
        ['https://www.youtube.com/watch?v=Pf1nDoqx_1Ao', 'https://www.youtube.com/embed/Pf1nDoqx_1A'],
        ['https://www.youtube.com/shorts/6K_N9AGhItQo', 'https://www.youtube.com/embed/6K_N9AGhItQ'],
    ])('still plays a YouTube link saved with one letter too many: %s', (url, src) => {
        expect(videoSource(url)).toMatchObject({ kind: 'embed', src });
    });

    it('gives a YouTube short a tall player', () => {
        expect(videoSource('https://www.youtube.com/shorts/Q3bO1Fh4734'))
            .toEqual(embed('https://www.youtube.com/embed/Q3bO1Fh4734', { tall: true }));
    });

    it.each([
        ['https://vimeo.com/1069043385', 'https://player.vimeo.com/video/1069043385'],
        ['https://vimeo.com/1069043385/ab12cd34ef', 'https://player.vimeo.com/video/1069043385?h=ab12cd34ef'],
        ['https://player.vimeo.com/video/1069043385?h=ab12cd34ef', 'https://player.vimeo.com/video/1069043385?h=ab12cd34ef'],
        ['https://vimeo.com/channels/staffpicks/1069043385', 'https://player.vimeo.com/video/1069043385'],
    ])('plays a Vimeo link inside the app: %s', (url, src) => {
        expect(videoSource(url)).toEqual(embed(src, { site: 'Vimeo' }));
    });

    it.each([
        ['https://www.instagram.com/reel/DMoqaG4gIFO/', 'https://www.instagram.com/reel/DMoqaG4gIFO/embed/'],
        ['https://www.instagram.com/reel/DMoqaG4gIFO/?igsh=MW1sd2==', 'https://www.instagram.com/reel/DMoqaG4gIFO/embed/'],
        ['https://www.instagram.com/some.gym/reel/DMoqaG4gIFO/', 'https://www.instagram.com/reel/DMoqaG4gIFO/embed/'],
        ['https://www.instagram.com/p/DMoqaG4gIFO/', 'https://www.instagram.com/p/DMoqaG4gIFO/embed/'],
    ])('plays an Instagram link in a tall player: %s', (url, src) => {
        expect(videoSource(url)).toEqual(embed(src, { site: 'Instagram', tall: true }));
    });

    it('plays a TikTok link in a tall player', () => {
        expect(videoSource('https://www.tiktok.com/@some.gym/video/7301234567890123456?lang=en'))
            .toEqual(embed('https://www.tiktok.com/player/v1/7301234567890123456', { site: 'TikTok', tall: true }));
    });

    it("plays Precor's own videos, which are on Wistia", () => {
        expect(videoSource('https://fast.wistia.net/embed/iframe/t9ebgr40qu'))
            .toEqual(embed('https://fast.wistia.net/embed/iframe/t9ebgr40qu', { site: 'Wistia' }));
        expect(videoSource('https://fast.wistia.net/embed/channel/5zh9mmna5r')).toMatchObject({ kind: 'link' });
    });

    it('plays a video file, and shows an animation as a picture', () => {
        expect(videoSource('https://cdn.example.com/row.SD-480p.MP4?v=1')).toMatchObject({ kind: 'file' });
        expect(videoSource('https://firebasestorage.googleapis.com/v0/b/x/o/animations%2Frow.gif?alt=media&token=t'))
            .toMatchObject({ kind: 'image', src: 'https://firebasestorage.googleapis.com/v0/b/x/o/animations%2Frow.gif?alt=media&token=t' });
    });

    it.each([
        ['https://www.youtube.com/results?search_query=cable+row', 'YouTube'],
        ['https://www.youtube.com/watch?v=panatta-cable-knee-tuck', 'YouTube'], // not a real video id
        ['https://www.instagram.com/share/reel/BAexample1', 'Instagram'], // a share code, not the reel's own
        ['https://vm.tiktok.com/ZMexample/', 'TikTok'],
        ['https://www.somegym.com/machines/row', 'somegym.com'],
    ])('only opens a page it cannot play: %s', (url, site) => {
        expect(videoSource(url)).toMatchObject({ kind: 'link', site, link: url });
    });

    it('is not fooled by another site that mentions YouTube in its address', () => {
        expect(videoSource('https://example.com/?next=youtube.com/watch?v=n8TOta_pfr4')).toMatchObject({ kind: 'link', site: 'example.com' });
    });

    it('asks for a file over https, since the app is on https', () => {
        expect(videoSource('http://example.com/row.mp4').src).toBe('https://example.com/row.mp4');
    });

    it.each([null, '', '   ', 'none', 'javascript:alert(1)', 'data:text/html,hi'])('is nothing for %j', (url) => {
        expect(videoSource(url)).toBeNull();
    });
});

describe('videoPlayerHtml: the player any video slot can use', () => {
    const draw = (url, title = 'Row') => {
        const el = document.createElement('div');
        el.innerHTML = videoPlayerHtml(url, title);
        return el;
    };

    it('embeds the site and always offers the original link', () => {
        const el = draw('https://www.instagram.com/reel/DMoqaG4gIFO/');
        expect(el.querySelector('iframe').getAttribute('src')).toBe('https://www.instagram.com/reel/DMoqaG4gIFO/embed/');
        const open = el.querySelector('a');
        expect(open.getAttribute('href')).toBe('https://www.instagram.com/reel/DMoqaG4gIFO/');
        expect(open.textContent).toContain('Open on Instagram');
        expect(open.getAttribute('rel')).toContain('noopener');
    });

    it('uses the phone\'s own player for a file, without going fullscreen', () => {
        const video = draw('https://cdn.example.com/row.mp4').querySelector('video');
        expect(video.getAttribute('src')).toBe('https://cdn.example.com/row.mp4');
        expect(video.hasAttribute('controls')).toBe(true);
        expect(video.hasAttribute('playsinline')).toBe(true);
    });

    it('shows an animation with its exercise as the description', () => {
        expect(draw('https://cdn.example.com/row.gif', 'Seated row').querySelector('img').alt).toBe('Seated row');
    });

    it('says so when a page cannot play here, instead of a blank box', () => {
        const el = draw('https://www.somegym.com/machines/row');
        expect(el.querySelector('iframe, video, img')).toBeNull();
        expect(el.textContent).toContain("can't play inside the app");
        expect(el.querySelector('a').textContent).toContain('Open on somegym.com');
    });

    it('keeps a quote in a link or title from breaking out of the page', () => {
        const el = draw('https://example.com/a.gif?x="onerror="alert(1)', 'Row" onerror="alert(1)');
        expect(el.querySelector('img').alt).toBe('Row" onerror="alert(1)');
        expect(el.querySelector('img').hasAttribute('onerror')).toBe(false);
    });

    it('draws nothing without a link', () => {
        expect(videoPlayerHtml('', 'Row')).toBe('');
    });
});
