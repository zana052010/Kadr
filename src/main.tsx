import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen bg-[#080808] text-[#F5F5F5] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-lg border border-[#303030] bg-[#0F0F0F] p-5 space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 bg-white text-black rounded flex items-center justify-center font-mono text-xs font-bold">
                K
              </div>
              <span className="font-mono text-xs uppercase tracking-widest text-white">
                Ошибка интерфейса KADR
              </span>
            </div>
            <p className="font-mono text-[11px] text-[#C8C8C8] break-words bg-[#151515] border border-[#262626] rounded p-2.5">
              {this.state.error.message || String(this.state.error)}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-8 px-4 rounded bg-white hover:bg-[#E4E4E4] text-black text-xs font-semibold"
            >
              Перезагрузить интерфейс
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
