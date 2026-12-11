import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRecord, createState } from './parser.js';

/** Synthetic user-message schemas sharing the same request extraction boundary. */
function variants(text: string) {
  return [
    { type: 'event_msg', payload: { type: 'user_message', message: text } },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text }],
      },
    },
    ...['UserMessage', 'user_message'].map((type) => ({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type, content: [{ type: 'text', text }] },
      },
    })),
  ];
}

for (const [index, record] of variants(
  '# Context from my IDE setup:\n\n## Active file: demo.ts\n\n## Open tabs:\n- demo.ts: src/demo.ts\n\n## My request:\nAjuste o filtro de exemplo.',
).entries()) {
  test(`IDE wrapper is removed in user-message schema ${index + 1}`, () => {
    const state = createState('synthetic');
    applyRecord(state, { ...record, timestamp: '2026-11-17T12:00:00Z' }, 0);
    assert.equal(
      state.session.latestTurn?.prompt,
      'Ajuste o filtro de exemplo.',
    );
  });
}

test('long tabs and split content are removed before the request is bounded and redacted', () => {
  const state = createState('synthetic');
  const privatePath = ['', 'home', 'synthetic-person', 'example'].join('/');
  const request = `Verifique ${privatePath}.\r\n\r\n## My request:\r\nPreserve este título no pedido real.`;
  applyRecord(
    state,
    {
      type: 'response_item',
      timestamp: '2026-11-17T12:00:00Z',
      payload: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: '<environment_context>synthetic</environment_context>',
          },
          {
            type: 'input_text',
            text:
              '# Context from my IDE setup:\r\n\r\n## Open tabs:\r\n' +
              '- example.ts: src/example.ts\r\n'.repeat(200),
          },
          { type: 'input_text', text: '## My request:\r\n' + request },
        ],
      },
    },
    0,
  );
  assert.equal(
    state.session.latestTurn?.prompt,
    'Verifique [caminho local]\r\n\r\n## My request:\r\nPreserve este título no pedido real.',
  );
});

test('context-only or empty requests preserve the previous task and lifecycle', () => {
  const state = createState('synthetic');
  const timestamp = '2026-11-17T12:00:00Z';
  applyRecord(
    state,
    {
      type: 'event_msg',
      timestamp,
      payload: { type: 'task_started', turn_id: 'current' },
    },
    0,
  );
  applyRecord(
    state,
    { ...variants('Pedido sintético anterior.')[0], timestamp },
    1,
  );
  for (const [i, text] of [
    '# Context from my IDE setup:\n\n## Open tabs:\n- example.ts',
    '# Context from my IDE setup:\n\n## My request:\n  ',
  ].entries())
    applyRecord(state, { ...variants(text)[0], timestamp }, i + 2);
  assert.equal(state.session.latestTurn?.prompt, 'Pedido sintético anterior.');
  assert.equal(state.session.latestTurn?.id, 'current');
  assert.equal(state.session.status, 'running');
});

test('normal Markdown, quoted IDE headings and request headings stay intact', () => {
  for (const text of [
    '## My request:\nPreserve este pedido completo.',
    'Explique o texto:\n# Context from my IDE setup:\n## My request:\nExemplo citado.',
    '```text\n# Context from my IDE setup:\n## My request:\n```',
  ]) {
    const state = createState('synthetic');
    applyRecord(
      state,
      { ...variants(text)[0], timestamp: '2026-11-17T12:00:00Z' },
      0,
    );
    assert.equal(state.session.latestTurn?.prompt, text);
  }
});
