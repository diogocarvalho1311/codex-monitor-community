import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRecord, createState, publicSession } from './parser.js';

const start = Date.parse('2026-01-01T12:00:00Z');
/** Synthetic records only; positions and timestamps remain chronological. */
function fixture() {
  const state = createState('synthetic');
  let position = 0;
  const send = (payload: object, type = 'response_item', offset = position) => {
    applyRecord(
      state,
      {
        timestamp: new Date(start + offset * 1000).toISOString(),
        type,
        payload,
      },
      position++,
    );
  };
  send({ type: 'task_started', turn_id: 'turn-a' }, 'event_msg');
  send(
    { type: 'user_message', message: 'Synthetic readable task' },
    'event_msg',
  );
  state.session.historyComplete = true;
  return { state, send };
}

/** Build the exact structured reply envelope with fictional call IDs and answers. */
function reply(id: string, index: number) {
  return {
    type: 'message',
    role: 'user',
    content: [
      {
        type: 'input_text',
        text: `<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: JSON.stringify(['request_user_input_async', id, index]), answer: 'Synthetic answer' }])}\n</send_user_message_question_reply>`,
      },
    ],
  };
}

/** Read a fresh value after reducer mutation, without stale assertion narrowing. */
function pending(state: ReturnType<typeof createState>) {
  return state.session.pendingInput;
}

test('accepted async inputs are independent of running work and clear only matching answers', () => {
  const { state, send } = fixture();
  send({
    type: 'function_call',
    name: 'request_user_input_async',
    call_id: 'question-a',
    arguments: JSON.stringify({
      questions: [{ title: 'Synthetic one' }, { title: 'Synthetic two' }],
    }),
  });
  assert.equal(
    pending(state),
    undefined,
    'publication is not confirmed until accepted',
  );
  send({
    type: 'function_call_output',
    call_id: 'question-a',
    output: '{"accepted":true}',
  });
  assert.equal(pending(state)?.count, 2);
  assert.equal(state.session.status, 'running');
  assert.equal(
    state.tracker.current?.waitingSince,
    null,
    'async questions must not discount independent execution time',
  );
  send(reply('unrelated', 0));
  assert.equal(pending(state)?.count, 2);
  send(reply('question-a', 0));
  assert.equal(pending(state)?.count, 1);
  assert.equal(state.session.latestTurn?.prompt, 'Synthetic readable task');
  send(
    { type: 'agent_message', message: 'Synthetic work continues' },
    'event_msg',
  );
  assert.equal(pending(state)?.count, 1);
  const aged = publicSession(state, start + 600000, 120000);
  assert.equal(aged.status, 'unknown');
  assert.equal(
    aged.pendingInput?.count,
    1,
    'known unanswered input survives execution freshness expiry',
  );
  send(reply('question-a', 1));
  assert.equal(pending(state), undefined);
  send({
    type: 'function_call',
    name: 'request_user_input_async',
    call_id: 'question-a',
    arguments: '{"questions":[{}]}',
  });
  send({
    type: 'function_call_output',
    call_id: 'question-a',
    output: '{"accepted":true}',
  });
  assert.equal(
    pending(state),
    undefined,
    'replayed calls must not resurrect answered questions',
  );
});

test('failed publication, incomplete history and superseded tasks do not claim current pending input', () => {
  const { state, send } = fixture();
  send({
    type: 'function_call',
    name: 'request_user_input_async',
    call_id: 'failed-question',
    arguments: '{"questions":[{}]}',
  });
  send({
    type: 'function_call_output',
    call_id: 'failed-question',
    output: '{"error":"Synthetic failure"}',
  });
  assert.equal(pending(state), undefined);
  send({
    type: 'function_call',
    name: 'request_user_input_async',
    call_id: 'question-b',
    arguments: '{"questions":[{}]}',
  });
  send({
    type: 'function_call_output',
    call_id: 'question-b',
    output: '{"accepted":true}',
  });
  state.session.historyComplete = false;
  assert.equal(
    publicSession(state, start + 10000, 120000).pendingInput,
    undefined,
  );
  state.session.historyComplete = true;
  send({ type: 'task_complete', turn_id: 'turn-a' }, 'event_msg');
  assert.equal(
    pending(state)?.count,
    1,
    'async UI questions may still await an answer after the agent returns',
  );
  send({ type: 'task_started', turn_id: 'turn-b' }, 'event_msg');
  assert.equal(pending(state), undefined);
  send(reply('question-b', 0));
  assert.equal(state.session.latestTurn?.prompt, 'Synthetic readable task');
  send(
    { type: 'request_user_input', turn_id: 'turn-a', call_id: 'old-question' },
    'event_msg',
  );
  assert.equal(pending(state), undefined);
});

test('explicit approvals remain distinct from tool errors and are removed by matched decisions', () => {
  const { state, send } = fixture();
  send({ type: 'exec_approval_request', call_id: 'approval-a' }, 'event_msg');
  assert.equal(pending(state)?.kind, 'approval');
  assert.equal(state.session.status, 'waiting');
  send({
    type: 'function_call_output',
    call_id: 'unrelated',
    output: 'Synthetic output',
  });
  assert.equal(pending(state)?.count, 1);
  send({
    type: 'function_call_output',
    call_id: 'approval-a',
    output: 'Synthetic approval',
  });
  assert.equal(pending(state), undefined);
  send({
    type: 'function_call',
    name: 'exec',
    call_id: 'tool-a',
    arguments: 'Synthetic script',
  });
  send({
    type: 'function_call_output',
    call_id: 'tool-a',
    output: '{"exit_code":1}',
  });
  assert.equal(
    state.session.status,
    'running',
    'a tool failure is not a task error',
  );
});

test('observed activity uses bounded categories and matching completions, without commands or outputs', () => {
  const { state, send } = fixture();
  send({
    type: 'function_call',
    name: 'exec_command',
    call_id: 'read-a',
    arguments: '{"cmd":"cat /synthetic/example.txt"}',
  });
  assert.equal(state.session.observedActivity?.kind, 'reading');
  assert.equal(state.session.observedActivity?.phase, 'started');
  send({
    type: 'function_call_output',
    call_id: 'unrelated',
    output: 'Synthetic output',
  });
  assert.equal(state.session.observedActivity?.phase, 'started');
  send({
    type: 'function_call_output',
    call_id: 'read-a',
    output: 'Synthetic private output',
  });
  assert.equal(state.session.observedActivity?.phase, 'finished');
  assert(
    !JSON.stringify(state.session.observedActivity).includes('example.txt'),
  );
  assert(
    !JSON.stringify(state.session.observedActivity).includes('private output'),
  );
  send({
    type: 'function_call',
    name: 'exec_command',
    call_id: 'test-a',
    arguments: '{"cmd":"pnpm test"}',
  });
  assert.equal(state.session.observedActivity?.kind, 'testing');
  send({
    type: 'function_call',
    name: 'functions.apply_patch',
    call_id: 'edit-a',
  });
  assert.equal(state.session.observedActivity?.kind, 'editing');
  send({ type: 'task_complete', turn_id: 'turn-a' }, 'event_msg');
  send({ type: 'task_started', turn_id: 'turn-b' }, 'event_msg');
  assert.equal(
    state.session.observedActivity?.kind,
    'editing',
    'earlier activity remains available with its original timestamp',
  );
  assert(
    state.session.observedActivity!.at < state.session.latestTurn!.startedAt!,
  );
  send({
    type: 'function_call',
    name: 'exec',
    call_id: 'script-a',
    input: 'Synthetic script',
  });
  assert.equal(state.session.observedActivity?.kind, 'command');
});
