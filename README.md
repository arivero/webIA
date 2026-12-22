## Project Description

This is a iframe twin of the project [panelCopilot](https://github.com/arivero/panelCopilot).
If you are looking for a solution closer to Google Deepmind's __Project Mariner__, start there.
If you are going for a solution to navigate CORS-compatible websites, usually all of them
under your control, and you can not afford to depend on chrome extensions, this could be the
way... if I finish it.

## Viewport exposure

`chatdoc.html` estimates which section of the framed page has been on screen, from the rectangles of its text, with exponential forgetting; ask it "what is visible?". Serve the folder over HTTP (for example `python3 -m http.server`) and open `chatdoc.html`. Definition, derivation and limits: [docs/exposure.md](docs/exposure.md).

Status: the mathematics (rectangle union, first-order filter, Lipschitz error bound) is standard; the observable, the observation policy and the small experiment are specific to this repository; all of it is unreviewed. The experiment uses a rule-based reader and shows no improvement from recency weighting. `vuechatdoc.html` still uses the older full-containment list.

Tests: `node --test test/*.test.js`. Experiment: `node experiment/run.js`.

## License

This project is licensed under the MIT License.