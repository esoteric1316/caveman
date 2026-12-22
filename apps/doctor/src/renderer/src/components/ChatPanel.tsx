import { useEffect, useRef } from 'react';
import type { ChatMessage } from '../ai/types';
import { MOD_LABEL } from '../lib/keys';
import { useApp } from '../state/store';
import { CloseIcon } from './Icons';

const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function metaLabel(m: ChatMessage): string {
  const who = m.role === 'assistant' ? 'DOCTOR' : m.role === 'user' ? 'you' : 'system';
  const parts = [who];
  if (m.origin === 'voice') parts.push('voice');
  if (m.origin === 'push') parts.push('unprompted');
  if (m.role === 'assistant' && m.emotion)
    parts.push(`${m.emotion} ${Math.round((m.intensity ?? 0) * 100)}%`);
  return parts.join(' · ');
}

function Conversation(): React.JSX.Element {
  const messages = useApp((s) => s.messages);
  const endRef = useRef<HTMLDivElement>(null);
  const last = messages[messages.length - 1];

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, last?.content]);

  if (messages.length === 0) {
    return <p className="empty mono">No messages yet. Type below or hold the mic.</p>;
  }
  return (
    <>
      <ol className="messages">
        {messages.map((m) => (
          <li
            key={m.id}
            className={`msg role-${m.role} origin-${m.origin}${m.error ? ' is-error' : ''}`}
          >
            <div className="msg-meta mono">
              <span className="msg-who">{metaLabel(m)}</span>
              <span className="msg-time">{time(m.createdAt)}</span>
            </div>
            {m.content && <div className="msg-body">{m.content}</div>}
            {m.attachments?.map((a) => (
              <div key={a.id} className="msg-attachment mono">
                ◦ {a.name}
              </div>
            ))}
          </li>
        ))}
      </ol>
      <div ref={endRef} />
    </>
  );
}

function Activity(): React.JSX.Element {
  const activity = useApp((s) => s.activity);
  if (activity.length === 0) return <p className="empty mono">No activity yet.</p>;
  return (
    <ol className="activity">
      {activity.map((a) => (
        <li key={a.id} className={`act act-${a.kind}`}>
          <div className="mono act-head">
            <span>{time(a.at)}</span>
            <span className="act-kind">{a.kind}</span>
            <span>{a.tool}</span>
            <span>· {a.source}</span>
          </div>
          <div className="act-detail">{a.detail}</div>
        </li>
      ))}
    </ol>
  );
}

export function ChatPanel(): React.JSX.Element {
  const open = useApp((s) => s.chatOpen);
  const tab = useApp((s) => s.chatTab);
  return (
    <aside className={`chat-panel${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <div className="chat-head">
        <div className="tabs" role="tablist">
          {(['chat', 'activity'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={`tab mono${tab === t ? ' is-active' : ''}`}
              onClick={() => useApp.setState({ chatTab: t })}
            >
              {t === 'chat' ? 'conversation' : 'activity'}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={`Close panel (${MOD_LABEL}+J)`}
          data-tip={`Close (${MOD_LABEL}+J)`}
          onClick={() => useApp.setState({ chatOpen: false })}
        >
          <CloseIcon size={14} />
        </button>
      </div>
      <div className="chat-body">{tab === 'chat' ? <Conversation /> : <Activity />}</div>
    </aside>
  );
}
