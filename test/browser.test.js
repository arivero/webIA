// Geometry in a real engine. Skipped when no Chrome is installed (set CHROME to choose one).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { findChrome, serveFiles, launch, sleep } = require('./browser.js');

test('rendered documents', { skip: !findChrome() && 'no Chrome found', timeout: 60000 }, async t => {
    const site = await serveFiles();
    const other = await serveFiles();          // a second origin
    const page = await launch(800, 600);
    t.after(async () => { await page.close(); site.close(); other.close(); });

    const look = () => page.evaluate('ExposureDOM.observe(window)');
    const section = (o, id) => o.sections.find(s => s.id === id);
    async function fixture(setup = '') {
        await page.goto('about:blank');
        await page.goto(`${site.origin}/test/fixture.html`);
        await page.inject();
        if (setup) await page.evaluate(setup);
        return look();
    }

    await t.test('a paragraph taller than the viewport is exposed', async () => {
        const o = await fixture('scrollTo(0, 200)');
        const tall = section(o, 'tall');
        assert.ok(tall.fraction > 0.4, `fraction ${tall.fraction}`);
        assert.deepStrictEqual(tall.containedSpans, []);       // the old predicate misses it
        assert.strictEqual(tall.state, 'onscreen');
        assert.strictEqual(section(o, 'after').state, 'offscreen');
        const [[from, to]] = tall.spans;
        const seen = tall.text.slice(from, to);
        assert.ok(!seen.includes('word0 ') && !seen.includes('word899'), 'only the visible part');
    });

    await t.test('partial intersection removes exactly the part above the viewport', async () => {
        const setup = `document.body.innerHTML =
            '<p style="position:absolute;top:100px;left:0">abcdefghij</p><div style="height:2000px"></div>';`;
        const first = await fixture(setup);
        const r = await page.evaluate(`(() => { const range = document.createRange();
            range.selectNodeContents(document.querySelector('p').firstChild);
            const b = range.getBoundingClientRect();
            return { width: b.width, top: b.top, bottom: b.bottom }; })()`);
        const full = r.width * (r.bottom - r.top) / (800 * 600);
        assert.ok(Math.abs(first.sections[0].fraction - full) < 1e-9);
        const d = Math.round(r.top) + 7;
        await page.evaluate(`scrollTo(0, ${d})`);
        const cut = (await look()).sections[0].fraction;
        assert.ok(Math.abs(cut - r.width * (r.bottom - d) / (800 * 600)) < 1e-9, `${cut}`);
    });

    await t.test('wrappers leave fractions, revision and spans unchanged', async () => {
        const before = await fixture('scrollTo(0, 200)');
        await page.evaluate(`for (const el of document.querySelectorAll('h2, p')) {
            const outer = document.createElement('div'); outer.className = 'w';
            const inner = document.createElement('div'); inner.className = 'w';
            el.replaceWith(outer); outer.append(inner); inner.append(el);
            const span = document.createElement('span'); span.append(...el.childNodes); el.append(span);
        }`);
        const after = await look();
        const geometry = o => o.sections.map(({ containedSpans, ...rest }) => rest);
        assert.deepStrictEqual(geometry(after), geometry(before));
        assert.strictEqual(after.revision, before.revision);
        // The old predicate is changed by the same wrappers: a box of size zero counts as contained.
        assert.notDeepStrictEqual(section(after, 'tall').containedSpans, section(before, 'tall').containedSpans);
    });

    await t.test('split and merged text nodes with unchanged geometry', async () => {
        const before = await fixture('scrollTo(0, 200)');
        await page.evaluate(`{ const p = document.getElementById('long');
            p.replaceChildren(...p.textContent.split(/( )/).map(x => {
                const s = document.createElement('span'); s.textContent = x; return s; })); }`);
        const split = await look();
        assert.strictEqual(split.revision, before.revision);
        for (const s of split.sections) {
            const b = section(before, s.id);
            assert.ok(Math.abs(s.fraction - b.fraction) < 1e-3, `${s.id}: ${s.fraction} / ${b.fraction}`);
            assert.deepStrictEqual(s.spans, b.spans);
        }
        await page.evaluate(`{ const p = document.getElementById('long'); p.textContent = p.textContent; }`);
        assert.deepStrictEqual(await look(), before);
    });

    await t.test('text on top of itself counts once', async () => {
        const one = `<p style="position:absolute;top:0;left:0">abcdefghij</p>`;
        const single = await fixture(`document.body.innerHTML = '${one}'`);
        const double = await fixture(`document.body.innerHTML = '${one}${one}'`);
        assert.strictEqual(double.sections[0].fraction, single.sections[0].fraction);
    });

    await t.test('hidden and clipped text is not exposed', async () => {
        for (const style of ['visibility:hidden', 'display:none', 'opacity:0', 'height:0;overflow:hidden',
            'margin-left:-500px;width:100px']) {
            const o = await fixture(`document.body.innerHTML = '<div style="${style}"><p>secret text</p></div>'`);
            assert.strictEqual(o.sections[0].fraction, 0, style);
        }
        for (const html of ['<details><summary></summary><p>secret text</p></details>',
            '<details><summary></summary>secret text</details>',
            '<div style="content-visibility:hidden"><p>secret text</p></div>',
            '<div hidden="until-found"><p>secret text</p></div>']) {
            const o = await fixture(`document.body.innerHTML = '${html}'`);
            assert.strictEqual(o.sections[0].fraction, 0, html);
        }
        const open = await fixture(`document.body.innerHTML =
            '<details open><summary>title</summary><p>shown text</p></details>'`);
        assert.ok(open.sections[0].spans.length && open.sections[0].fraction > 0);
        const half = await fixture(`document.body.innerHTML =
            '<div style="height:24px;overflow:auto"><p>first<br>second<br>third</p></div>'`);
        assert.strictEqual(half.sections[0].text.slice(...half.sections[0].spans[0]), 'first');
    });

    const state = () => page.evaluate(`document.getElementById('frame-state').textContent`);
    const current = () => page.evaluate(`document.getElementById('current-section').textContent`);
    const ask = q => page.evaluate(`{ document.getElementById('input-field').value = ${JSON.stringify(q)};
        document.getElementById('send-button').click();
        document.getElementById('messages').lastElementChild.textContent }`);
    const load = url => page.evaluate(`{ document.getElementById('iframe-url-input').value = ${JSON.stringify(url)};
        document.getElementById('load-iframe').click() }`);

    await t.test('chatdoc.html reports exposure; a navigation starts a new context', async () => {
        await page.goto(`${site.origin}/chatdoc.html`);
        await page.waitFor(`document.getElementById('current-section').textContent !== 'N/A'`);
        assert.match(await state(), /^observed, revision [0-9a-f]{8}/);
        assert.match(await ask('what is visible?'), /Current section: ".*" \[.*on screen now/);
        const revision = await state();
        assert.match(await ask('section 2'), /hash/);
        await sleep(1200);
        assert.strictEqual(await state(), revision);      // a fragment change keeps the document
        await load('test/fixture.html');
        await page.waitFor(`document.getElementById('current-section').textContent === 'tall'`);
        assert.notStrictEqual(await state(), revision);
        const scores = await page.evaluate(`document.getElementById('exposure-scores').textContent`);
        assert.ok(!scores.includes('section1'), scores);
    });

    await t.test('a cross-origin frame is unobservable, unless it serves observations', async () => {
        await load(`${other.origin}/test/fixture.html`);
        await page.waitFor(`/^unobservable/.test(document.getElementById('frame-state').textContent)`);
        assert.strictEqual(await current(), 'N/A');
        assert.match(await ask('current section'), /cannot observe this frame/);
        await load(`${other.origin}/test/agent.html?parent=${encodeURIComponent(site.origin)}`);
        await page.waitFor(`/^observed/.test(document.getElementById('frame-state').textContent)`);
        await page.waitFor(`document.getElementById('current-section').textContent === 'agent'`);
        // Requests follow the host's timer, one per second; a reply must not trigger the next one.
        const count = () => page.evaluate(`new Promise(resolve => {
            let n = 0;
            const listen = event => { if (event.data?.protocol === 'webia-exposure') n++; };
            addEventListener('message', listen);
            setTimeout(() => { removeEventListener('message', listen); resolve(n); }, 2500);
        })`);
        const replies = await count();
        assert.ok(replies >= 1 && replies <= 4, `${replies} replies in 2.5 s`);
        await load(`${other.origin}/test/agent.html?parent=${encodeURIComponent('http://elsewhere.invalid')}`);
        await page.waitFor(`/^unobservable/.test(document.getElementById('frame-state').textContent)`);
        await sleep(1500);
        assert.match(await state(), /^unobservable/);
    });
});
