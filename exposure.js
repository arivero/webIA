// Viewport exposure: pure geometry, recency update and section choice.
// Classic script: defines the global `Exposure` in a page and module.exports under node.
// Derivation: docs/exposure.md
(function (root) {
    'use strict';

    // A rectangle is {left, top, right, bottom} in viewport coordinates.
    function intersect(a, b) {
        const r = {
            left: Math.max(a.left, b.left),
            top: Math.max(a.top, b.top),
            right: Math.min(a.right, b.right),
            bottom: Math.min(a.bottom, b.bottom)
        };
        return r.right > r.left && r.bottom > r.top ? r : null;
    }

    // Area of the union of rectangles: sweep over x, merge the y intervals of each slab.
    function unionArea(rects) {
        const boxes = rects.filter(r => r.right > r.left && r.bottom > r.top)
            .sort((a, b) => a.top - b.top);
        const xs = [...new Set(boxes.flatMap(r => [r.left, r.right]))].sort((a, b) => a - b);
        let area = 0;
        for (let k = 0; k + 1 < xs.length; k++) {
            let covered = 0;
            let top = 0;
            let bottom = -Infinity;
            for (const r of boxes) {
                if (r.left > xs[k] || r.right < xs[k + 1]) continue;
                if (r.top > bottom) {
                    if (bottom > -Infinity) covered += bottom - top;
                    top = r.top;
                    bottom = r.bottom;
                } else if (r.bottom > bottom) {
                    bottom = r.bottom;
                }
            }
            if (bottom > -Infinity) covered += bottom - top;
            area += covered * (xs[k + 1] - xs[k]);
        }
        return area;
    }

    // f = area(union(rects) within the viewport) / area(viewport)
    function exposureFraction(rects, viewport) {
        const total = (viewport.right - viewport.left) * (viewport.bottom - viewport.top);
        if (!(total > 0)) return 0;
        const clipped = rects.map(r => intersect(r, viewport)).filter(Boolean);
        return Math.min(1, unionArea(clipped) / total);   // rounding can exceed 1 by one ulp
    }

    // E(t + dt) = exp(-dt/tau) E(t) + tau (1 - exp(-dt/tau)) f, for f constant on the interval.
    function advance(E, f, dt, tau) {
        if (!(tau > 0 && tau < Infinity)) throw new RangeError('tau must be positive and finite');
        if (!(dt >= 0)) throw new RangeError('dt must be non-negative');
        return Math.exp(-dt / tau) * E - tau * Math.expm1(-dt / tau) * f;
    }

    // Error of one left-endpoint step for a K-Lipschitz f: K tau (dt - tau (1 - exp(-dt/tau))).
    // It is at most K dt^2 / 2 and is attained by f(s) = f(0) + K s.
    function stepErrorBound(K, dt, tau) {
        const x = dt / tau;
        // x - (1 - exp(-x)) cancels for small x; use its series there.
        if (x < 1e-4) return K * dt * dt * (1 / 2 - x / 6 + x * x / 24);
        return K * tau * (dt + tau * Math.expm1(-x));
    }

    // Bound at the last time of `times` (increasing sample times, one step per gap).
    function errorBound(K, times, tau) {
        const end = times[times.length - 1];
        let bound = 0;
        for (let k = 0; k + 1 < times.length; k++) {
            bound += Math.exp(-(end - times[k + 1]) / tau) * stepErrorBound(K, times[k + 1] - times[k], tau);
        }
        return bound;
    }

    function sameFractions(a, b) {
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every(k => a[k] === b[k]);
    }

    // Section ids come from headings, so "constructor" or "toString" can occur.
    const own = (object, id) => Object.hasOwn(object, id) ? object[id] : undefined;

    // Scores bound to one document context. Times are in the unit of tau.
    // Repeated identical observations extend the current segment, so E is evaluated from the
    // start of the segment and the polling rate does not enter even through rounding.
    function createTracker(tau) {
        if (!(tau > 0 && tau < Infinity)) throw new RangeError('tau must be positive and finite');
        let key = null;
        let start = 0;
        let last = 0;
        let base = {};
        let fractions = {};
        let spans = {};

        function scores(t) {
            if (key === null) return {};
            if (t < last) throw new RangeError('time went backwards');
            const out = {};
            for (const id of new Set([...Object.keys(base), ...Object.keys(fractions)])) {
                out[id] = advance(own(base, id) || 0, own(fractions, id) || 0, t - start, tau);
            }
            return out;
        }

        return {
            tau,
            // contextKey === null means the frame cannot be observed: all scores are dropped.
            observe(t, contextKey, next, nextSpans) {
                if (contextKey === null || contextKey !== key) {
                    key = contextKey;
                    base = {};
                    spans = {};
                    start = t;
                    fractions = key === null ? {} : { ...next };
                } else if (!sameFractions(fractions, next)) {
                    base = scores(t);
                    start = t;
                    fractions = { ...next };
                } else if (t < last) {
                    throw new RangeError('time went backwards');
                }
                last = t;
                for (const id of Object.keys(fractions)) {
                    if (fractions[id] > 0 && nextSpans && nextSpans[id]) spans[id] = nextSpans[id];
                }
            },
            scores,
            key: () => key,
            fraction: id => own(fractions, id) || 0,
            // Spans seen at the latest observation in which the section was on screen.
            spans: id => own(spans, id) || []
        };
    }

    // Largest score; ties go to the larger instantaneous fraction, then to document order.
    function chooseSection(ids, score, fraction) {
        let best = null;
        for (const id of ids) {
            const s = score(id) || 0;
            const f = fraction(id) || 0;
            if (s <= 0 && f <= 0) continue;
            if (!best || s > best.score || (s === best.score && f > best.fraction)) {
                best = { id, score: s, fraction: f };
            }
        }
        return best;
    }

    // Merge [start, end) offsets; gaps that hold only white space in `text` are closed.
    function mergeSpans(spans, text) {
        const out = [];
        for (const [a, b] of [...spans].sort((p, q) => p[0] - q[0])) {
            const prev = out[out.length - 1];
            if (prev && (a <= prev[1] || !/\S/.test(text.slice(prev[1], a)))) {
                prev[1] = Math.max(prev[1], b);
            } else {
                out.push([a, b]);
            }
        }
        return out;
    }

    function spanText(spans, text) {
        return spans.map(([a, b]) => text.slice(a, b).replace(/\s+/g, ' ').trim())
            .filter(Boolean).join(' … ');
    }

    const api = {
        intersect, unionArea, exposureFraction, advance, stepErrorBound, errorBound,
        createTracker, chooseSection, mergeSpans, spanText
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Exposure = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
