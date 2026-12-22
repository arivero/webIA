// Reads one observation from a rendered document. Needs exposure.js loaded first.
// Also the version 1 message protocol for cooperating cross-origin documents.
(function (root) {
    'use strict';
    const E = root.Exposure;
    const PROTOCOL = 'webia-exposure';
    const VERSION = 1;
    const POLICY = 'text-node layout rectangles; hidden text and overflow clipping removed; occlusion not tested';
    const SKIPPED = 'script, style, noscript, template';

    // FNV-1a, 32 bit
    function hash(text) {
        let h = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
        return h.toString(16).padStart(8, '0');
    }

    const slug = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

    // A section starts at each heading and runs to the next one, in document order.
    function anchorFor(heading) {
        if (heading.id) return heading.id;
        const box = heading.closest('section[id], article[id]');
        if (box && box.querySelector('h1, h2, h3, h4, h5, h6') === heading) return box.id;
        return slug(heading.textContent) || 'heading';
    }

    function collectSections(doc) {
        const sections = [];
        const used = new Set();
        let current = null;
        let heading = null;
        function open(wanted, title) {
            let id = wanted;
            for (let n = 2; used.has(id); n++) id = `${wanted}~${n}`;
            used.add(id);
            current = { id, title, text: '', nodes: [] };
            sections.push(current);
        }
        if (!doc.body) return sections;
        const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.parentElement.closest(SKIPPED)) continue;
            const h = node.parentElement.closest('h1, h2, h3, h4, h5, h6');
            if (h && h !== heading) {
                heading = h;
                open(anchorFor(h), h.textContent.trim());
            }
            if (!current) {
                if (!node.data.trim()) continue;
                open('(start)', '(before the first heading)');
            }
            current.nodes.push({ node, offset: current.text.length });
            current.text += node.data;
        }
        return sections;
    }

    // A closed <details> skips everything but its summary; layout rectangles may still exist.
    function inClosedDetails(el) {
        const box = el.parentElement;
        return !!box && box.tagName === 'DETAILS' && !box.open &&
            el !== box.querySelector(':scope > summary');
    }

    // The part of the viewport in which text of `element` can show: null if none.
    function clipFor(element, viewport, win) {
        let clip = viewport;
        let skipStatic = false;
        for (let el = element; el && clip; el = el.parentElement) {
            const style = win.getComputedStyle(el);
            if (Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return null;
            if (inClosedDetails(el)) return null;
            const positioned = style.position !== 'static';
            const applies = !skipStatic || positioned;
            if (applies && el !== win.document.body && el !== win.document.documentElement &&
                style.display !== 'inline' && style.display !== 'contents') {
                const r = el.getBoundingClientRect();
                const left = r.left + el.clientLeft;
                const top = r.top + el.clientTop;
                const x = style.overflowX !== 'visible';
                const y = style.overflowY !== 'visible';
                if (x || y) {
                    clip = E.intersect(clip, {
                        left: x ? left : -Infinity,
                        right: x ? left + el.clientWidth : Infinity,
                        top: y ? top : -Infinity,
                        bottom: y ? top + el.clientHeight : Infinity
                    });
                }
            }
            if (style.position === 'fixed') break;
            if (style.position === 'absolute') skipStatic = true;
            else if (positioned) skipStatic = false;
        }
        return clip;
    }

    // Offsets (within the node) of the words that intersect the clip rectangle.
    function visibleWords(node, clip, range) {
        const spans = [];
        for (const word of node.data.matchAll(/\S+/g)) {
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            if (Array.from(range.getClientRects()).some(r => E.intersect(r, clip))) {
                spans.push([word.index, word.index + word[0].length]);
            }
        }
        return spans;
    }

    // The previous criterion, kept as a baseline: the element box lies between top and bottom.
    function containedElements(doc, height) {
        return Array.from(doc.querySelectorAll('*')).filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= height;
        });
    }

    function observe(win) {
        const doc = win.document;
        const scroller = doc.compatMode === 'BackCompat' && doc.body ? doc.body : doc.documentElement;
        const viewport = { left: 0, top: 0, right: scroller.clientWidth, bottom: scroller.clientHeight };
        const range = doc.createRange();
        const contained = new Set(containedElements(doc, win.innerHeight));
        const clips = new Map();
        const sections = collectSections(doc).map(section => {
            const rects = [];
            const spans = [];
            const containedSpans = [];
            for (const { node, offset } of section.nodes) {
                const parent = node.parentElement;
                for (let el = parent; el; el = el.parentElement) {
                    if (contained.has(el)) {
                        containedSpans.push([offset, offset + node.data.length]);
                        break;
                    }
                }
                if (!clips.has(parent)) {
                    const shown = win.getComputedStyle(parent).visibility === 'visible';
                    clips.set(parent, shown ? clipFor(parent, viewport, win) : null);
                }
                const clip = clips.get(parent);
                // Text placed directly in a closed <details> has no element of its own to test.
                if (!clip || (parent.tagName === 'DETAILS' && !parent.open)) continue;
                range.selectNodeContents(node);
                const boxes = Array.from(range.getClientRects());
                const visible = boxes.map(r => E.intersect(r, clip)).filter(Boolean);
                if (!visible.length) continue;
                rects.push(...visible);
                const whole = boxes.every(r => r.left >= clip.left && r.right <= clip.right &&
                    r.top >= clip.top && r.bottom <= clip.bottom);
                const local = whole ? [[0, node.data.length]] : visibleWords(node, clip, range);
                spans.push(...local.map(([a, b]) => [offset + a, offset + b]));
            }
            const fraction = E.exposureFraction(rects, viewport);
            return {
                id: section.id,
                title: section.title,
                text: section.text,
                fraction,
                state: fraction > 0 ? 'onscreen' : 'offscreen',
                spans: fraction > 0 ? E.mergeSpans(spans, section.text) : [],
                containedSpans: E.mergeSpans(containedSpans, section.text)
            };
        });
        return {
            state: 'observed',
            policy: POLICY,
            url: win.location.href.split('#')[0],
            revision: hash(JSON.stringify(sections.map(s => [s.id, s.text]))),
            viewport: { width: viewport.right, height: viewport.bottom },
            sections
        };
    }

    const isSpans = spans => Array.isArray(spans) &&
        spans.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isInteger));

    function isObservation(o) {
        return !!o && o.state === 'observed' && typeof o.url === 'string' &&
            typeof o.revision === 'string' && typeof o.policy === 'string' && Array.isArray(o.sections) &&
            o.sections.every(s => s && typeof s.id === 'string' && typeof s.title === 'string' &&
                typeof s.text === 'string' && s.fraction >= 0 && s.fraction <= 1 &&
                isSpans(s.spans) && isSpans(s.containedSpans));
    }

    const request = () => ({ protocol: PROTOCOL, version: VERSION, type: 'request' });

    // The observation inside a reply, or null if the message is not a valid version 1 reply.
    function readReply(message) {
        return message && message.protocol === PROTOCOL && message.version === VERSION &&
            message.type === 'observation' && isObservation(message.observation)
            ? message.observation : null;
    }

    // Called by a cooperating document: answer requests from its parent, for listed origins only.
    function serve(win, allowedOrigins) {
        win.addEventListener('message', event => {
            const m = event.data;
            if (event.source !== win.parent || !allowedOrigins.includes(event.origin)) return;
            if (!m || m.protocol !== PROTOCOL || m.version !== VERSION || m.type !== 'request') return;
            event.source.postMessage(
                { protocol: PROTOCOL, version: VERSION, type: 'observation', observation: observe(win) },
                event.origin);
        });
    }

    root.ExposureDOM = { observe, collectSections, containedElements, request, readReply, serve, POLICY };
})(globalThis);
