// Shared boundary for tab/drawer lazy chunks.
//
// A failed chunk (deploy window: a stale tab asks for a chunk the server no
// longer serves) used to bubble to the root RouteErrorBoundary and replace
// the whole Cinema/Anime/Manga page with "could not open this page", even
// though only the tapped tab's chunk was missing. Containing it here keeps
// the rest of the page usable; the retry reloads so React.lazy (which caches
// a rejected chunk for the session) picks up the fresh build.

import { Component, type ReactNode } from 'react';
import { AppColors, withAlpha } from '../theme/colors';
import { Logger } from '../system/logger';

export class LazyTabBoundary extends Component<
  { children: ReactNode; label?: string; accent?: string },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    Logger.e('[LazyTab] chunk failed to load', error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    const accent = this.props.accent ?? AppColors.deepRose;
    return (
      <div
        role="alert"
        style={{
          minHeight: 220,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          padding: 24,
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 700, color: AppColors.petalWhite }}>
          {this.props.label ?? "This section didn't load"}
        </div>
        <div style={{ fontSize: 13.5, color: withAlpha(AppColors.petalWhite, 0.78), maxWidth: 320 }}>
          The rest of this page is fine — a refresh usually fixes it.
        </div>
        <button
          type="button"
          className="bare-button"
          onClick={() => window.location.reload()}
          style={{
            padding: '9px 16px',
            borderRadius: 12,
            background: accent,
            color: AppColors.petalWhite,
            fontWeight: 600,
          }}
        >
          Try again
        </button>
      </div>
    );
  }
}
