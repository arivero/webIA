# Viewport exposure: definition, update rule, error bound

This text is unreviewed. Rectangle union, the response of a first-order linear filter and the Lipschitz sampling estimate are standard. Specific to this repository: the choice of observable, the section convention, the observation policy and the experiment.

## Observable

For a section $i$ let $A_i(t)$ be the union of the layout rectangles of its text nodes (`Range.getClientRects` on each node), clipped to what can show, and $V(t)$ the frame's layout viewport. Then

$$
f_i(t)=\frac{\mathrm{area}(A_i(t)\cap V(t))}{\mathrm{area}(V(t))}\in[0,1].
$$

Ranges are taken on single text nodes: a range that contains a whole element also returns the element's own box.

The union area is computed by a sweep: between consecutive vertical edges the set of rectangles that cross the slab is constant, so the covered area is the slab width times the total length of the union of their vertical intervals.

$f_i$ depends on the rectangles only through their union. Hence it is unchanged by any DOM edit that leaves the rendered union unchanged, such as inserting a wrapper that does not affect layout or cutting a rectangle into pieces. A wrapper can affect layout (a block box inside a line, or a style rule such as `p > span`), and then $f_i$ changes with it. Splitting a text node can move glyphs by a fraction of a pixel.

The rectangles of text are one font height tall, so line spacing is not counted and a screen full of text has $f$ well below 1. A section with more or denser text on screen has a larger $f$, whatever the reader is looking at. Screen exposure says nothing about attention or understanding.

## Sections, anchors, revision

A section starts at a heading (`h1` to `h6`) and runs to the next heading in document order; text before the first heading is the section `(start)`. Every text node belongs to one section, so sections share no text. Their rectangles can still overlap on screen, and the fractions are not a probability partition.

The anchor is the heading's `id`; failing that, the `id` of a `section` or `article` whose first heading it is; failing that, a slug of the heading text. Supporting spans are character offsets into the section's concatenated text, found word by word for partly visible nodes and merged across white space.

The revision is a 32-bit FNV-1a hash of the anchors and section texts. Scores are kept for one (load number, URL without fragment, revision). Loading a document, or any change of its text, starts a new context. A fragment change keeps it. A page whose text changes by itself (a clock, a counter) therefore resets the scores at every change.

## Recency weighting

For $\tau>0$ define

$$
E_i(t)=\int_{-\infty}^{t}e^{-(t-s)/\tau}f_i(s)\,ds ,
$$

with $f_i=0$ before the context starts. Splitting the integral at $t$ gives, for $f_i$ constant on $(t,t+\Delta)$,

$$
E_i(t+\Delta)=e^{-\Delta/\tau}E_i(t)+\tau\left(1-e^{-\Delta/\tau}\right)f_i .
$$

Writing $a_k=e^{-\Delta_k/\tau}$, two steps with the same $f$ give $a_1a_2E+\tau f\,(1-a_1a_2)$, which is one step of length $\Delta_1+\Delta_2$. So subdividing an unchanged interval changes nothing in exact arithmetic. In floating point the repeated update agrees to rounding only; the tracker therefore keeps the start of the current segment and evaluates from there, so identical observations give bit-identical scores.

This concerns one trace of changes. A sampler sees a change at its next sample, so different sampling instants can give different traces and different scores. The page samples on scroll, resize and load, and once per second; the last covers animations and other silent changes, which are recorded up to one second late. A cooperating cross-origin document is only polled once per second. A hidden browser tab is recorded as $f=0$.

The current section is the one with the largest $E_i$; ties go to the larger $f_i$, then to document order. It can be off screen, and the chat says so and quotes the text last seen.

## Sampling error

Let $f$ be $K$-Lipschitz and replace it on a step of length $\Delta$ by its left value. Since $\lvert f(t+u)-f(t)\rvert\le Ku$, the error of that step is at most

$$
\int_0^{\Delta}Ku\,e^{-(\Delta-u)/\tau}\,du=K\tau\left(\Delta-\tau\left(1-e^{-\Delta/\tau}\right)\right)\le\frac{K\Delta^2}{2},
$$

with equality on the left for $f(t+u)=f(t)+Ku$. Errors of earlier steps decay by the exponential weight. On a span $T$ with gaps at most $h$, adding the steps gives at most $KTh/2$. Keeping the weight and using $\lvert f(s)-f(t_k)\rvert\le Kh$, where $t_k$ is the left end of the step containing $s$, gives in addition

$$
\lvert\text{error}\rvert\le Kh\tau\left(1-e^{-T/\tau}\right)\le Kh\tau ,
$$

which stays bounded as $T$ grows. `errorBound` in `exposure.js` sums the one-step expression.

For one rectangle of width $w$ and height $h_r$ moving with velocity $(v_x,v_y)$ in a viewport of size $W\times H$, the overlap area changes at most at the rate $\lvert v_x\rvert\min(h_r,H)+\lvert v_y\rvert\min(w,W)$, so $K$ is this rate divided by $WH$.

An instant jump (a fragment link, a scroll by script) makes $f$ discontinuous. No $K$ exists across it. If $f$ is $K$-Lipschitz between at most $J$ jumps, each jump adds at most $h$ to the error, because $0\le f\le1$. A live document supplies neither $J$ nor $K$, and without them the only bound is the trivial one, error at most $\tau$, which does not shrink with $h$. The page therefore reports no error certificate for live documents.

## Observation policy

Each section of an observed document is `onscreen` ($f>0$) or `offscreen` ($f=0$). A frame that cannot be read is `unobservable`: no scores, and the chat says that it cannot see the screen.

Removed: text with no layout box, `visibility` other than `visible`, `opacity` 0, `content-visibility: hidden`, the content of a closed `details` outside its summary, and parts cut off by ancestors with `overflow` other than `visible` (an approximation of the containing block rules). Not handled: occlusion by other elements, `clip-path`, transparent colours, transformed boxes (their bounding boxes are used), text drawn in images or canvas, form values, generated CSS content, nested frames, shadow trees, and clipping of the frame by the host page. Each observation carries its policy as a string.

Browsers commonly treat `file://` frames as cross-origin, so serve the folder over HTTP.

### Cooperating cross-origin documents

A document that loads `exposure.js` and `exposure-dom.js` can call `ExposureDOM.serve(window, [allowedParentOrigin])`, as `test/agent.html` does. The host sends `{protocol: 'webia-exposure', version: 1, type: 'request'}` and receives the same fields with `type: 'observation'` and `observation`. It accepts replies from its own frame only and treats a silence of 3 seconds as unobservable. The content of a reply is as trustworthy as the document that sends it.

The anchor extraction fallback that fetches HTML reads a snapshot of the source. It gives no information on the displayed scroll, dynamic content or geometry.

## Experiment

`node experiment/run.js` renders `experiment/page.html` (invented text) at 800 by 600, replays the scroll traces of `experiment/questions.json` with $\tau=10$ s and compares three contexts:

* containment: text inside elements whose box lies between the top and bottom of the viewport (the old predicate);
* instantaneous: visible text of the section with the largest $f$;
* recency: last seen text of the section with the largest $E$.

The reader is a rule: the first match of a pattern in the context. No language model was run. Result with headless Google Chrome on Linux (fonts change the numbers):

| method | answer correct | evidence in context | mean context characters |
|---|---|---|---|
| containment | 3 of 7 | 4 of 7 | 99 |
| instantaneous | 4 of 7 | 4 of 7 | 388 |
| recency | 3 of 7 | 3 of 7 | 468 |

The seven questions were written by hand, so the counts describe these cases only. They give no support to a claim that recency weighting improves assistance. Containment returns nothing inside the tall paragraph. Recency loses the fresh jump (the old section still has the larger score), and in the long-stay case it picks a long neighbouring section that shared the screen, because area favours long text.

To run a model: `--contexts file.json` writes questions and contexts, and `--answers file.json` scores answers given as `{method: {questionId: text}}`.

## Tests

`node --test test/*.test.js` (node 22 or later, no packages). `test/exposure.test.js` checks union areas against unit-cell counts, the update against numerical quadrature, subdivision, the tracker, and the error bounds on a moving rectangle. `test/browser.test.js` checks the geometry and the page in headless Chrome, and is skipped when none is found.
