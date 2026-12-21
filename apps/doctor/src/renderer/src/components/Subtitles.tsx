import { useApp } from '../state/store';

/** Serif subtitles that appear word by word in sync with speech. */
export function Subtitles(): React.JSX.Element | null {
  const subtitle = useApp((s) => s.subtitle);
  const chatOpen = useApp((s) => s.chatOpen);
  const devOpen = useApp((s) => s.devOpen);
  if (!subtitle) return null;
  return (
    <div
      className={`subtitles${subtitle.fading ? ' is-fading' : ''}${chatOpen ? ' with-chat' : ''}${devOpen ? ' with-dev' : ''}`}
      aria-live="polite"
    >
      <p key={subtitle.id}>
        {subtitle.words.slice(0, subtitle.visible).map((word, i) => (
          <span key={i} className="word">
            {word}{' '}
          </span>
        ))}
      </p>
    </div>
  );
}
