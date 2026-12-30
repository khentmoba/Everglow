import { useState, type RefObject } from 'react';
import { withAlpha } from '../../core/theme/colors';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { MediaSectionMenuButton } from '../../shared/widgets/shelf/MediaSectionMenuButton';
import { NovelColors } from './novelTypes';

export type NovelTabKey = 'home' | 'search' | 'reading' | 'shelf';

export function NovelHeader({
  activeTab,
  isTablet,
  query,
  shelfCount,
  readingCount,
  searchInputRef,
  backLabel = 'Back to Dashboard',
  onBack,
  onSelectTab,
  onQueryChange,
  onSearchSubmit,
}: {
  activeTab: NovelTabKey;
  isTablet: boolean;
  query: string;
  shelfCount: number;
  readingCount: number;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  backLabel?: string;
  onBack?: () => void;
  onSelectTab: (tab: NovelTabKey) => void;
  onQueryChange: (value: string) => void;
  onSearchSubmit: (value?: string) => void;
}) {
  const [focused, setFocused] = useState(false);

  const backButton = onBack ? (
    <button
      type="button"
      className="bare-button eg-press"
      aria-label={backLabel}
      onClick={onBack}
      style={{
        width: 38,
        height: 38,
        borderRadius: 3,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: NovelColors.surface,
        border: `1px solid ${NovelColors.hairlineStrong}`,
        flexShrink: 0,
      }}
    >
      <Icon name="arrow_back_ios_new" size={15} color={NovelColors.ink} />
    </button>
  ) : null;

  const logo = (
    <button
      type="button"
      className="bare-button"
      aria-label="Novels home"
      onClick={() => onSelectTab('home')}
      style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}
    >
      <Icon name="local_library" size={isTablet ? 21 : 19} color={NovelColors.persimmon} />
      <span
        style={{
          fontFamily: Fonts.display,
          fontWeight: 700,
          fontSize: isTablet ? 27 : 24,
          letterSpacing: 0.9,
          color: NovelColors.ink,
          lineHeight: 1,
          whiteSpace: 'nowrap',
        }}
      >
        NOVELS
      </span>
    </button>
  );

  const navItems: Array<{ key: NovelTabKey; label: string; ariaLabel: string; icon: string; badge?: number }> = [
    { key: 'home', label: 'Home', ariaLabel: 'Home', icon: 'home' },
    { key: 'search', label: 'Search', ariaLabel: 'Search', icon: 'search' },
    { key: 'reading', label: 'Reading', ariaLabel: 'Reading', icon: 'auto_stories', badge: readingCount },
    { key: 'shelf', label: 'Shelf', ariaLabel: 'Shelf', icon: 'bookmarks', badge: shelfCount },
  ];

  return (
    <header
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 20,
        background: NovelColors.ground,
        borderBottom: `1px solid ${NovelColors.hairline}`,
      }}
    >
      {isTablet ? (
        <>
          <div
            style={{
              maxWidth: 1120,
              margin: '0 auto',
              padding: '10px 18px',
              paddingTop: 'calc(10px + env(safe-area-inset-top, 0px))',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            {backButton}
            {logo}
            <div style={{ flex: 1, display: 'flex', justifyContent: 'flex-end' }}>
              <div
                style={{
                  height: 40,
                  width: '100%',
                  maxWidth: 460,
                  borderRadius: 3,
                  background: NovelColors.surface,
                  border: `1px solid ${focused || query.trim() ? NovelColors.persimmon : NovelColors.hairlineStrong}`,
                  display: 'flex',
                  alignItems: 'center',
                  padding: '0 10px',
                  gap: 8,
                  transition: 'border-color 150ms ease',
                }}
              >
                <Icon name="search" size={17} color={focused || query.trim() ? NovelColors.persimmon : NovelColors.muted} />
                <input
                  ref={activeTab !== 'search' ? searchInputRef : undefined}
                  value={query}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onChange={(e) => {
                    onQueryChange(e.target.value);
                    if (activeTab !== 'search' && e.target.value.trim().length > 0) {
                      onSelectTab('search');
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') onSearchSubmit();
                  }}
                  placeholder="Search novels by title or genre…"
                  aria-label="Quick search novels"
                  enterKeyHint="search"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    background: 'transparent',
                    border: 'none',
                    color: NovelColors.ink,
                    fontFamily: Fonts.body,
                    fontSize: 13.5,
                  }}
                />
                {query.length > 0 && (
                  <button
                    type="button"
                    className="bare-button"
                    aria-label="Clear quick search"
                    onClick={() => onQueryChange('')}
                    style={{ display: 'flex', alignItems: 'center' }}
                  >
                    <Icon name="close" size={16} color={NovelColors.muted} />
                  </button>
                )}
              </div>
            </div>
            <MediaSectionMenuButton currentRoute="/novels" />
            <button
              type="button"
              className="bare-button eg-press"
              onClick={() => onSelectTab('shelf')}
              style={{
                height: 38,
                padding: '0 12px',
                borderRadius: 3,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: activeTab === 'shelf' ? withAlpha(NovelColors.persimmon, 0.16) : NovelColors.surface,
                border: `1px solid ${activeTab === 'shelf' ? NovelColors.persimmon : NovelColors.hairlineStrong}`,
                color: activeTab === 'shelf' ? NovelColors.persimmon : NovelColors.ink,
                fontFamily: Fonts.body,
                fontWeight: 700,
                fontSize: 12.5,
                flexShrink: 0,
              }}
            >
              <Icon name="bookmarks" size={16} color={activeTab === 'shelf' ? NovelColors.persimmon : NovelColors.muted} />
              <span>Shelf</span>
              {shelfCount > 0 && (
                <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: NovelColors.muted }}>
                  {shelfCount}
                </span>
              )}
            </button>
          </div>
          <nav
            aria-label="Novels sections"
            style={{
              background: NovelColors.surface,
              borderTop: `1px solid ${NovelColors.hairline}`,
            }}
          >
            <div
              style={{
                maxWidth: 1120,
                margin: '0 auto',
                padding: '4px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              {navItems.map((item) => {
                const active = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="bare-button eg-press"
                    aria-label={item.ariaLabel}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onSelectTab(item.key)}
                    style={{
                      minHeight: 34,
                      padding: '0 12px',
                      borderRadius: 3,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      background: active ? withAlpha(NovelColors.persimmon, 0.16) : 'transparent',
                      color: active ? NovelColors.persimmon : NovelColors.muted,
                      fontFamily: Fonts.body,
                      fontWeight: active ? 700 : 600,
                      fontSize: 12.5,
                    }}
                  >
                    <Icon name={item.icon} size={16} color={active ? NovelColors.persimmon : NovelColors.dim} />
                    <span>{item.label}</span>
                    {item.badge != null && item.badge > 0 && (
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 99,
                          background: active ? NovelColors.persimmon : NovelColors.surfaceAlt,
                          color: active ? NovelColors.persimmonInk : NovelColors.muted,
                          fontSize: 10.5,
                          fontWeight: 700,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </nav>
        </>
      ) : (
        <div
          style={{
            padding: '10px 14px',
            paddingTop: 'calc(10px + env(safe-area-inset-top, 0px))',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          {backButton}
          <div style={{ minWidth: 0, flexShrink: 1 }}>{logo}</div>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className="bare-button eg-press"
            aria-label="Open search"
            onClick={() => onSelectTab('search')}
            style={{
              height: 38,
              minWidth: 38,
              padding: '0 10px',
              borderRadius: 3,
              background: activeTab === 'search' ? withAlpha(NovelColors.persimmon, 0.16) : 'transparent',
              border: `1px solid ${activeTab === 'search' ? NovelColors.persimmon : 'transparent'}`,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              flexShrink: 0,
            }}
          >
            <Icon name="search" size={18} color={activeTab === 'search' ? NovelColors.persimmon : NovelColors.muted} />
            <span
              style={{
                fontFamily: Fonts.body,
                fontWeight: 600,
                fontSize: 12.5,
                color: activeTab === 'search' ? NovelColors.persimmon : NovelColors.muted,
              }}
            >
              Search
            </span>
          </button>
          <MediaSectionMenuButton currentRoute="/novels" />
        </div>
      )}
    </header>
  );
}

export function NovelBottomBar({
  activeTab,
  readingCount = 0,
  shelfCount = 0,
  onSelectTab,
}: {
  activeTab: NovelTabKey;
  readingCount?: number;
  shelfCount?: number;
  onSelectTab: (tab: NovelTabKey) => void;
}) {
  const tabs: Array<{ key: NovelTabKey; label: string; ariaLabel: string; icon: string; badge?: number }> = [
    { key: 'home', label: 'Home', ariaLabel: 'Home', icon: 'home' },
    { key: 'search', label: 'Search', ariaLabel: 'Search', icon: 'search' },
    { key: 'reading', label: 'Reading', ariaLabel: 'Reading', icon: 'auto_stories', badge: readingCount },
    { key: 'shelf', label: 'Shelf', ariaLabel: 'Shelf', icon: 'bookmarks', badge: shelfCount },
  ];

  return (
    <nav
      aria-label="Novels navigation"
      style={{
        flexShrink: 0,
        background: NovelColors.surface,
        borderTop: `1px solid ${NovelColors.hairline}`,
        paddingBottom: 'var(--safe-bottom, env(safe-area-inset-bottom, 0px))',
        display: 'grid',
        gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))`,
        zIndex: 25,
      }}
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            className="bare-button eg-press"
            aria-label={tab.ariaLabel}
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onSelectTab(tab.key)}
            style={{
              padding: '8px 4px 7px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              position: 'relative',
            }}
          >
            <div key={isActive ? 'on' : 'off'} className={isActive ? 'eg-nav-pop' : undefined} style={{ position: 'relative', padding: '2px 10px', display: 'grid', placeItems: 'center' }}>
              <Icon name={tab.icon} size={20} color={isActive ? NovelColors.persimmon : NovelColors.dim} />
              {tab.badge != null && tab.badge > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: -2,
                    right: 0,
                    minWidth: 16,
                    height: 16,
                    padding: '0 4px',
                    borderRadius: 99,
                    background: NovelColors.persimmon,
                    color: NovelColors.persimmonInk,
                    fontFamily: Fonts.body,
                    fontSize: 10,
                    fontWeight: 800,
                    fontVariantNumeric: 'tabular-nums',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  {tab.badge > 99 ? '99+' : tab.badge}
                </span>
              )}
            </div>
            <span
              style={{
                fontFamily: Fonts.body,
                fontSize: 11,
                fontWeight: isActive ? 700 : 500,
                color: isActive ? NovelColors.persimmon : NovelColors.dim,
                lineHeight: 1.15,
              }}
            >
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
