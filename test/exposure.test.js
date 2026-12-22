'use strict';
const test = require('node:test');
const assert = require('node:assert');
const E = require('../exposure.js');

const close = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} differs from ${b}`);
const box = (left, top, right, bottom) => ({ left, top, right, bottom });

// Seeded generator (mulberry32)
function random(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Independent check of an exposure integral: composite Simpson on each given interval.
function integral(f, t0, t1, tau, n = 2000) {
    const g = s => Math.exp(-(t1 - s) / tau) * f(s);
    const h = (t1 - t0) / n;
    let sum = g(t0) + g(t1);
    for (let k = 1; k < n; k++) sum += (k % 2 ? 4 : 2) * g(t0 + k * h);
    return sum * h / 3;
}

test('union area equals a count of unit cells', () => {
    const rnd = random(1);
    const N = 20;
    for (let trial = 0; trial < 500; trial++) {
        const rects = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => {
            const x = Math.floor(rnd() * (N + 8)) - 4;
            const y = Math.floor(rnd() * (N + 8)) - 4;
            return box(x, y, x + Math.floor(rnd() * 12), y + Math.floor(rnd() * 12));
        });
        const view = box(0, 0, N, N);
        let cells = 0;
        for (let x = 0; x < N; x++) {
            for (let y = 0; y < N; y++) {
                if (rects.some(r => r.left <= x && x + 1 <= r.right && r.top <= y && y + 1 <= r.bottom)) cells++;
            }
        }
        assert.strictEqual(E.exposureFraction(rects, view), cells / (N * N));
    }
});

test('splitting a rectangle keeps the measure; overlaps count once', () => {
    const view = box(0, 0, 100, 100);
    const whole = [box(10, 20, 90, 180)];
    const pieces = [box(10, 20, 50, 60), box(50, 20, 90, 60), box(10, 60, 90, 180), box(30, 30, 40, 40)];
    assert.strictEqual(E.exposureFraction(whole, view), 0.64);
    assert.strictEqual(E.exposureFraction(pieces, view), 0.64);
    assert.strictEqual(E.exposureFraction([box(0, 0, 100, 1000)], view), 1);
    assert.strictEqual(E.exposureFraction([box(100, 0, 200, 100)], view), 0);
    assert.strictEqual(E.exposureFraction(whole, box(0, 0, 0, 100)), 0);
});

test('the update equals the integral definition', () => {
    for (const [f, dt, tau, E0] of [[0.3, 2, 5, 0], [1, 40, 3, 2.5], [0.7, 1e-3, 10, 4], [0, 7, 2, 1.5]]) {
        close(E.advance(E0, f, dt, tau), E0 * Math.exp(-dt / tau) + integral(() => f, 0, dt, tau), 1e-10);
    }
    assert.throws(() => E.advance(0, 1, 1, 0), RangeError);
    assert.throws(() => E.advance(0, 1, -1, 1), RangeError);
});

test('subdividing a constant interval: update agrees to rounding', () => {
    const rnd = random(2);
    for (let trial = 0; trial < 200; trial++) {
        const tau = 0.1 + 20 * rnd();
        const f = rnd();
        const E0 = 3 * rnd();
        const cuts = [0, 30, ...Array.from({ length: 50 }, () => 30 * rnd())].sort((a, b) => a - b);
        let value = E0;
        for (let k = 1; k < cuts.length; k++) value = E.advance(value, f, cuts[k] - cuts[k - 1], tau);
        close(value, E.advance(E0, f, 30, tau));
    }
});

test('tracker replay of one trace gives identical scores at every subdivision', () => {
    // [change time in ms, fractions]
    const trace = [[0, { a: 0.5, b: 0 }], [3000, { a: 0.1, b: 0.3 }], [7000, { a: 0, b: 0 }], [12000, { a: 0, b: 0.6 }]];
    const replay = step => {
        const tracker = E.createTracker(5000);
        for (let t = 0, k = 0; t <= 15000; t += step) {
            while (k + 1 < trace.length && trace[k + 1][0] <= t) k++;
            tracker.observe(t, 'doc', trace[k][1]);
        }
        return tracker.scores(15000);
    };
    const reference = replay(1000);
    for (const step of [1, 8, 40, 125, 500]) assert.deepStrictEqual(replay(step), reference);
    let a = 0;
    let b = 0;
    for (let k = 0; k < trace.length; k++) {
        const dt = (k + 1 < trace.length ? trace[k + 1][0] : 15000) - trace[k][0];
        a = E.advance(a, trace[k][1].a, dt, 5000);
        b = E.advance(b, trace[k][1].b, dt, 5000);
    }
    close(reference.a, a, 1e-9);
    close(reference.b, b, 1e-9);
});

test('a sampler that misses the change instant gives a different score', () => {
    const f = t => (t < 1500 ? 1 : 0);
    const run = step => {
        const tracker = E.createTracker(5000);
        for (let t = 0; t <= 3000; t += step) tracker.observe(t, 'doc', { a: f(t) });
        return tracker.scores(3000).a;
    };
    assert.ok(Math.abs(run(1000) - run(500)) > 100);
});

test('a new or unobservable context drops scores and spans', () => {
    const tracker = E.createTracker(10);
    tracker.observe(0, 'r1', { a: 1 }, { a: [[0, 5]] });
    tracker.observe(4, 'r1', { a: 0 }, { a: [] });
    assert.deepStrictEqual(tracker.spans('a'), [[0, 5]]);
    assert.ok(tracker.scores(4).a > 0);
    tracker.observe(5, 'r2', { a: 0 });
    assert.deepStrictEqual(tracker.scores(9), { a: 0 });
    assert.deepStrictEqual(tracker.spans('a'), []);
    tracker.observe(10, null, { a: 1 });
    assert.deepStrictEqual(tracker.scores(11), {});
    assert.throws(() => { tracker.observe(20, 'r3', { a: 1 }); tracker.observe(19, 'r3', { a: 1 }); }, RangeError);
});

test('section choice: largest E, then f, then document order', () => {
    const pick = (scores, fractions) =>
        E.chooseSection(['a', 'b', 'c'], id => scores[id], id => fractions[id])?.id ?? null;
    assert.strictEqual(pick({ a: 1, b: 3, c: 2 }, { c: 1 }), 'b');
    assert.strictEqual(pick({ a: 2, b: 2 }, { a: 0.1, b: 0.2 }), 'b');
    assert.strictEqual(pick({ a: 2, b: 2 }, {}), 'a');
    assert.strictEqual(pick({}, {}), null);
});

test('spans merge across white space only', () => {
    const text = 'one two  three';
    assert.deepStrictEqual(E.mergeSpans([[4, 7], [0, 3], [9, 14]], text), [[0, 14]]);
    assert.deepStrictEqual(E.mergeSpans([[0, 3], [9, 14]], text), [[0, 3], [9, 14]]);
    assert.strictEqual(E.spanText([[0, 3], [9, 14]], text), 'one … three');
});

test('one-step error bound is attained by a linear f and is below K dt^2 / 2', () => {
    for (const [K, dt, tau] of [[0.2, 2, 3], [1, 0.5, 10], [0.05, 8, 1]]) {
        const exact = integral(s => K * s, 0, dt, tau);   // left value is f(0) = 0
        close(E.stepErrorBound(K, dt, tau), exact, 1e-10);
        assert.ok(exact <= K * dt * dt / 2);
    }
});

test('error bounds hold for a smoothly moving rectangle', () => {
    const view = box(0, 0, 200, 100);
    const [a, b, w] = [30, 45, 2.2];
    // A 120 x 40 rectangle oscillating vertically, partly leaving the viewport.
    const f = t => {
        const y = a + b * Math.sin(w * t);
        return E.exposureFraction([box(40, y, 160, y + 40)], view);
    };
    const K = 120 * b * w / (200 * 100);
    for (let t = 0; t < 10; t += 0.001) assert.ok(Math.abs(f(t + 0.001) - f(t)) <= K * 0.001 + 1e-12);
    const tau = 4;
    const T = 12;
    let fine = 0;
    for (let k = 0; k < 4000; k++) {
        fine = E.advance(fine, 0, T / 4000, tau) + integral(f, k * T / 4000, (k + 1) * T / 4000, tau, 8);
    }
    const rnd = random(3);
    for (const h of [0.5, 0.1, 0.02]) {
        const times = [0];
        while (times[times.length - 1] < T) times.push(Math.min(T, times[times.length - 1] + h * (0.2 + 0.8 * rnd())));
        let sampled = 0;
        for (let k = 0; k + 1 < times.length; k++) {
            sampled = E.advance(sampled, f(times[k]), times[k + 1] - times[k], tau);
        }
        const error = Math.abs(sampled - fine);
        const sharp = E.errorBound(K, times, tau);
        assert.ok(error > 0 && error <= sharp + 1e-6, `${error} > ${sharp}`);
        assert.ok(sharp <= K * T * h / 2);
        assert.ok(sharp <= K * h * tau);
    }
});

test('section ids that name object properties, and a fraction bounded by 1', () => {
    for (const id of ['constructor', 'toString']) {
        const tracker = E.createTracker(10);
        tracker.observe(0, 'r', { [id]: 0 }, {});
        assert.deepStrictEqual(tracker.spans(id), []);
        tracker.observe(1, 'r', { [id]: 0.5 }, {});
        close(tracker.scores(2)[id], E.advance(0, 0.5, 1, 10));
    }
    // Adjacent slabs whose widths do not add up exactly in floating point.
    const rnd = random(4);
    for (let trial = 0; trial < 2000; trial++) {
        const cuts = [0, 800, ...Array.from({ length: 6 }, () => 800 * rnd())].sort((a, b) => a - b);
        const slabs = cuts.slice(1).map((right, i) => box(cuts[i], 0, right, 600));
        assert.ok(E.exposureFraction(slabs, box(0, 0, 800, 600)) <= 1);
    }
});

test('the step bound stays below K dt^2 / 2 for dt much shorter than tau', () => {
    for (const [dt, tau] of [[1e-9, 1e3], [1e-6, 10], [1, 1e12], [1e-3, 1e9]]) {
        const bound = E.stepErrorBound(1, dt, tau);
        assert.ok(bound <= dt * dt / 2 && bound > 0.4999 * dt * dt, `${dt} ${tau} ${bound}`);
    }
    assert.throws(() => E.createTracker(Infinity), RangeError);
});
