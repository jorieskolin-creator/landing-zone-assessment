import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  logLevel: 'silent',
  server: { middlewareMode: true, ws: false },
});

try {
  const { default: App } = await server.ssrLoadModule('/src/App.tsx');
  const workspace = renderToStaticMarkup(createElement(App));
  assert.match(workspace, /<nav aria-label="Assessment workspace"[^>]*>.*aria-current="page">Assessment<\/button>.*>Criteria<\/button>.*>Golden Sample<\/button>/);
  assert.doesNotMatch(workspace, /id="golden-sample-title"/, 'The intake stays the default view');
  assert.match(workspace, /<button[^>]*disabled=""[^>]*>Add files<\/button>/, 'Evidence intake requires a locked scope');
  assert.match(workspace, /Example Summary Report<\/a>.*Example Master Data<\/a>.*>Run Azure demo<\/button>/, 'Example reports and the runnable demo are distinguishable');
  assert.doesNotMatch(workspace, /System Online|Reset Session/, 'The shell does not imply service health or conflate sign-in with assessment state');

  const { GoldenSampleView } = await server.ssrLoadModule('/src/components/GoldenSampleView.tsx');
  const preview = renderToStaticMarkup(createElement(GoldenSampleView));
  assert.match(preview, /<h1 id="golden-sample-title"[^>]*>Golden Sample<\/h1>/);
  assert.match(preview, /Monitoring not active/);
  assert.match(preview, /Sparse evidence/);
  assert.match(preview, /Evidence-rich assessment/);
  assert.match(preview, /No run history yet/);
  assert.doesNotMatch(preview, /<(?:button|form|input|a)\b/, 'The preview offers no run, upload, or monitoring actions');
} finally {
  await server.close();
}

console.log('Landing Zone workspace and Golden Sample preview checks passed');
