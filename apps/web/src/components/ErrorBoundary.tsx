import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { reportError } from '../lib/sentry';

// Without this, any render error blanks the whole app. Show what happened and
// a way back instead.
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // A tab still on the previous build asks for page files the new deploy replaced: reload once to get the new build.
    if (/dynamically imported module|Importing a module script failed|error loading dynamically imported/i.test(error.message)) {
      try {
        if (!sessionStorage.getItem('chabuka:reloaded-for-build')) {
          sessionStorage.setItem('chabuka:reloaded-for-build', '1');
          window.location.reload();
          return;
        }
      } catch {
        // storage blocked: fall through to the message
      }
    }
    reportError(error);
    console.error('UI crashed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page page-narrow">
        <h1>Something broke</h1>
        <div className="card">
          <p>This screen hit an error. Your data is safe.</p>
          <p className="muted">{this.state.error.message}</p>
          <a className="btn btn-primary" href="/today">Back to Home</a>
        </div>
      </div>
    );
  }
}
