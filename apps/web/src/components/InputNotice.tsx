import type { CodexSession } from '@codex-monitor/shared';
import { Icon } from './Icon';

import { needsInput } from '../session-attention';

/** Explicit text and icon accompany the yellow treatment; never infer a question from prose. */
export function InputNotice({
  session,
}: {
  /** Live, sanitized monitor evidence. */ session: CodexSession;
}) {
  if (!needsInput(session)) return null;
  return (
    <span
      className="needs-input-notice"
      title={
        !session.pendingInput &&
        session.statusReason === 'live-user-action-request'
          ? 'A extensão informa que há uma resposta ou aprovação pendente.'
          : session.pendingInput?.kind === 'approval'
            ? 'Uma aprovação sua está pendente.'
            : 'Há uma pergunta registrada ainda sem resposta identificada.'
      }
    >
      <Icon name="help" size={15} />
      Precisa da sua resposta
      {session.pendingInput && session.pendingInput.count > 1
        ? ` · ${session.pendingInput.count}`
        : ''}
    </span>
  );
}
