import { Component, type ComponentChildren } from 'preact';
import { Banner, Button } from './ui';

interface Props {
  children: ComponentChildren;
  resetKey?: string;
  fallback?: (error: Error, reset: () => void) => ComponentChildren;
}

interface State {
  error: Error | null;
}

const CHUNK_ERR = /chunk|dynamically imported module|module script/i;

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  reset = (): void => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset);
    const chunk = CHUNK_ERR.test(error.message);
    return (
      <div class="p-6">
        <Banner
          tone="bad"
          role="alert"
          actions={
            <>
              <Button onClick={this.reset}>Try Again</Button>
              <Button variant="primary" onClick={() => location.reload()}>
                Reload
              </Button>
            </>
          }
        >
          {chunk
            ? 'A newer version of netui may be available. Reload the page to continue.'
            : `Something went wrong: ${error.message}`}
        </Banner>
      </div>
    );
  }
}
