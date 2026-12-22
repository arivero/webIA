// Compares three context selections on fixed viewport-dependent questions.
//   node experiment/run.js                        table with a rule-based reader
//   node experiment/run.js --contexts out.json    write the contexts, to be answered by a model
//   node experiment/run.js --answers file.json    score answers {method: {questionId: "text"}}
'use strict';
const fs = require('fs');
const path = require('path');
const E = require('../exposure.js');
const { findChrome, serveFiles, launch } = require('../test/browser.js');
const questions = require('./questions.json');

const TAU = 10;
const METHODS = ['containment', 'instantaneous', 'recency'];
const flat = text => text.replace(/\s+/g, ' ').trim();

function contexts(observation, tracker, time) {
    const ids = observation.sections.map(s => s.id);
    const byId = id => observation.sections.find(s => s.id === id);
    const scores = tracker.scores(time);
    const now = E.chooseSection(ids, id => tracker.fraction(id), id => tracker.fraction(id));
    const recent = E.chooseSection(ids, id => scores[id], id => tracker.fraction(id));
    return {
        containment: flat(observation.sections.map(s => E.spanText(s.containedSpans, s.text)).join(' ')),
        instantaneous: now ? E.spanText(byId(now.id).spans, byId(now.id).text) : '',
        recency: recent ? E.spanText(tracker.spans(recent.id), byId(recent.id).text) : ''
    };
}

async function collect() {
    const site = await serveFiles();
    const page = await launch(800, 600);
    try {
        await page.goto(`${site.origin}/experiment/page.html`);
        await page.inject();
        const out = {};
        for (const q of questions) {
            const tracker = E.createTracker(TAU);
            let time = 0;
            let observation = null;
            // Each step: [heading id, extra pixels below it, seconds spent there]
            for (const [id, offset, seconds] of q.trace) {
                await page.evaluate(`scrollTo(0, 0);
                    scrollTo(0, document.getElementById('${id}').getBoundingClientRect().top - 20 + ${offset})`);
                observation = await page.evaluate('ExposureDOM.observe(window)');
                const pick = key => Object.fromEntries(observation.sections.map(s => [s.id, s[key]]));
                tracker.observe(time, observation.revision, pick('fraction'), pick('spans'));
                time += seconds;
            }
            out[q.id] = contexts(observation, tracker, time);
        }
        return out;
    } finally {
        await page.close();
        site.close();
    }
}

function score(found, answers) {
    const totals = Object.fromEntries(METHODS.map(m => [m, { correct: 0, covered: 0, characters: 0 }]));
    const rows = questions.map(q => {
        const row = { id: q.id, situation: q.situation };
        for (const method of METHODS) {
            const context = found[q.id][method];
            const covered = context.includes(q.evidence);
            const answer = answers ? String(answers[method]?.[q.id] ?? '')
                : (context.match(new RegExp(q.pattern)) || [])[1] || '';
            const correct = new RegExp(`(?<!\\d)${q.answer}(?!\\d)`).test(answer);
            totals[method].correct += correct;
            totals[method].covered += covered;
            totals[method].characters += context.length;
            row[method] = { correct, covered, characters: context.length };
        }
        return row;
    });
    return { rows, totals, count: questions.length };
}

async function main(args) {
    if (!findChrome()) throw new Error('no Chrome found; set CHROME');
    const found = await collect();
    if (args[0] === '--contexts') {
        const items = questions.map(q => ({ id: q.id, question: q.question, contexts: found[q.id] }));
        fs.writeFileSync(path.resolve(args[1]), JSON.stringify(items, null, 2));
        return;
    }
    const answers = args[0] === '--answers' ? JSON.parse(fs.readFileSync(path.resolve(args[1]), 'utf8')) : null;
    const { rows, totals, count } = score(found, answers);
    console.log(`reader: ${answers ? 'supplied answers' : 'first pattern match (rule-based, no language model)'}; tau = ${TAU} s`);
    console.log('cell: answer correct / evidence in context / context characters');
    const cell = r => `${r.correct ? 'yes' : 'no'}/${r.covered ? 'yes' : 'no'}/${r.characters}`.padEnd(16);
    console.log('id  ' + METHODS.map(m => m.padEnd(16)).join(''));
    for (const row of rows) console.log(row.id.padEnd(4) + METHODS.map(m => cell(row[m])).join(''));
    for (const m of METHODS) {
        const t = totals[m];
        console.log(`${m}: correct ${t.correct}/${count}, covered ${t.covered}/${count}, ` +
            `mean characters ${Math.round(t.characters / count)}`);
    }
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
