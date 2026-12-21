import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  name: string;
  children: ReactNode;
  /** Rendered instead of the children after a crash. Defaults to a quiet notice. */
  fallback?: ReactNode;
}

interface State {
  error: Error | null;
}

/** Keeps a crash in one part of the UI from taking down the rest. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[doctor] ${this.props.name} crashed`, error, info.componentStack);
  }

  private readonly reset = (): void => this.setState({ error: null });

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <div className="boundary" role="alert">
        <span className="mono">{this.props.name} stopped working.</span>
        <button type="button" className="text-button" onClick={this.reset}>
          Retry
        </button>
      </div>
    );
  }
}
