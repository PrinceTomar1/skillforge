import { Component, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { RefreshCw } from "lucide-react";

interface Props {
  children: ReactNode;
  // Changing this (the current path) clears the error, so moving to another
  // page works again.
  resetKey: string;
}

interface State {
  error: Error | null;
}

// Without this, a page that throws while rendering, or whose code couldn't be
// downloaded (see lazyPage), unmounts the whole app and leaves a blank screen.
export class PageErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("Page failed to load:", error);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
        <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
          <RefreshCw className="h-8 w-8" />
        </div>
        <h1 className="text-2xl font-bold text-slate-900">This page didn't load</h1>
        <p className="mt-2 max-w-sm text-slate-500">
          Usually that's a dropped connection or the site being updated. Reloading normally fixes it.
        </p>
        <div className="mt-6 flex gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-brand-700 focus-ring"
          >
            Reload page
          </button>
          <Link
            to="/"
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 focus-ring"
          >
            Back to home
          </Link>
        </div>
      </div>
    );
  }
}
