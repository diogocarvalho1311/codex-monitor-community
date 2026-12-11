import type { ObservedActivity } from '@codex-monitor/shared';
import { digest, object, timestamp } from './record-utils.js';

/** Single bounded operation identity; command contents and outputs are discarded. */
export interface ActivityTracker {
  /** Hash of the latest operation, only for matching its completion. */
  call: string | null;
  /** Safe fixed category and timestamp; may describe an earlier task. */
  current: ObservedActivity | null;
}

/** Initialize without manufacturing a current action. */
export function createActivityTracker(): ActivityTracker {
  return { call: null, current: null };
}

/** Categorize a known tool; shell text is inspected locally and never returned. */
function category(name: string, args: unknown): ObservedActivity['kind'] {
  if (/(?:apply_patch|edit_file|write_file)$/.test(name)) return 'editing';
  if (/(?:read_file|view_file|open_file|view_image)$/.test(name))
    return 'reading';
  if (/(?:search|search_query|web_search|web__run|web\.run|find)$/.test(name))
    return 'searching';
  if (/(?:^|\.)(?:exec|exec_command)$/.test(name)) {
    let value: unknown = args;
    if (typeof value === 'string' && value.length <= 16384) {
      try {
        value = JSON.parse(value);
      } catch {
        value = null;
      }
    }
    const command = object(value).cmd;
    if (
      typeof command === 'string' &&
      command.length <= 16384 &&
      !/[;\n|]|&&/.test(command)
    ) {
      if (
        /^\s*(?:cat|sed|head|tail|ls|stat|wc)\s|^\s*git\s+(?:status|diff|show)\b/.test(
          command,
        )
      )
        return 'reading';
      if (/^\s*(?:rg|grep|find)\s/.test(command)) return 'searching';
      if (
        /^\s*(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(?:test|check)\b|^\s*(?:pytest|vitest|jest)\b/.test(
          command,
        )
      )
        return 'testing';
    }
    return 'command';
  }
  return 'tool';
}

/** Track structured call starts/completions without interpreting prose as execution evidence. */
export function trackActivity(tracker: ActivityTracker, raw: unknown): void {
  const record = object(raw),
    data = object(record.payload),
    at = timestamp(record.timestamp);
  if (!at || (tracker.current && at < tracker.current.at)) return;
  const kind = record.type === 'event_msg' ? data.type : null;
  const call =
    record.type === 'response_item' &&
    ['function_call', 'custom_tool_call'].includes(String(data.type));
  const output =
    record.type === 'response_item' &&
    ['function_call_output', 'custom_tool_call_output'].includes(
      String(data.type),
    );
  if (call && typeof data.name === 'string' && data.name.length <= 256) {
    if (/(?:^|\.)request_user_input(?:_async)?$/.test(data.name)) return;
    tracker.call =
      typeof data.call_id === 'string' && data.call_id.length <= 256
        ? digest(data.call_id)
        : null;
    tracker.current = {
      kind: category(data.name, data.arguments ?? data.input),
      at,
      phase: 'started',
    };
  } else if (
    output &&
    tracker.call &&
    typeof data.call_id === 'string' &&
    data.call_id.length <= 256 &&
    digest(data.call_id) === tracker.call &&
    tracker.current
  ) {
    tracker.current = { ...tracker.current, at, phase: 'finished' };
    tracker.call = null;
  } else if (kind === 'item_started' || kind === 'item_completed') {
    const item = object(data.item);
    const type = String(item.type).toLowerCase();
    const category =
      type === 'commandexecution'
        ? 'command'
        : type === 'filechange'
          ? 'editing'
          : type === 'websearch'
            ? 'searching'
            : null;
    if (!category) return;
    tracker.call =
      typeof item.id === 'string' && item.id.length <= 256
        ? digest(item.id)
        : null;
    tracker.current = {
      kind: category,
      at,
      phase: kind === 'item_started' ? 'started' : 'finished',
    };
  }
}
