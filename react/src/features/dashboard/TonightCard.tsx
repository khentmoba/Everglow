// Evening planner card for the Alive Today zone.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius, AppSpacing } from '../../core/theme/layout';
import { AppTypography } from '../../core/theme/typography';
import { useAuth } from '../../core/services/auth';
import { useInstantSource } from '../../core/utils/liveSource';
import { EverglowButton } from '../../shared/widgets/EverglowButton';
import { Icon } from '../../shared/widgets/Icon';
import {
  isMatch,
  isTied,
  tonightService,
  winningOption,
  type TonightDecision,
  type TonightOption,
} from '../tonight/tonightService';
import { FeatureSection, SectionPillLink } from './FeatureSection';

export function TonightCard() {
  const navigate = useNavigate();
  const me = useAuth().currentUser ?? 'none';
  const [retryKey, setRetryKey] = useState(0);
  const [streamFailed, setStreamFailed] = useState(false);
  // Fixed snapshot key: keying by doc id orphaned one localStorage + memory entry per decision.
  // onError + retryKey: a dead stream must not silently read as "no decision yet" —
  // the ready state would look exactly like a healthy empty evening (finding 3).
  const decision = useInstantSource(`dash:tonight:current:${me}`, () => tonightService.watchActiveDecision(), [retryKey], null, () => setStreamFailed(true));
  // Clear the failure flag when a fresh decision lands; until then the
  // stale banner below keeps the saved decision from reading as live.
  useEffect(() => {
    if (decision != null) setStreamFailed(false);
  }, [decision]);

  return (
    <FeatureSection
      icon="bedtime"
      hue={AppColors.roseQuartz}
      title="Tonight"
      subtitle={streamFailed && decision != null ? 'showing saved picks · could not refresh' : 'a little time for us'}
      onTap={() => navigate('/tonight')}
      trailing={<SectionPillLink label="Plan" hue={AppColors.roseQuartz} onTap={() => navigate('/tonight')} />}
    >
      {streamFailed && decision != null && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 10 }}>
          <span style={{ ...AppTypography.bodyMedium, lineHeight: 1.45, flex: '1 1 200px', color: withAlpha(AppColors.petalWhite, 0.8) }}>
            Showing saved picks — couldn’t refresh.
          </span>
          <span onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
            <EverglowButton
              label="Retry"
              icon="refresh"
              backgroundColor={AppColors.roseQuartz}
              foregroundColor={AppColors.inkDeep}
              onPressed={() => {
                setStreamFailed(false);
                setRetryKey((k) => k + 1);
              }}
            />
          </span>
        </div>
      )}
      {streamFailed && decision == null ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
          <span style={{ ...AppTypography.bodyMedium, lineHeight: 1.45, flex: '1 1 200px', color: withAlpha(AppColors.petalWhite, 0.8) }}>
            Couldn’t check tonight’s picks — check your connection.
          </span>
          {/* Stopper: the card navigates on tap (FeatureSection onTap) and
              EverglowButton doesn't stopPropagation — without this wrapper a
              Retry tap would leave the card instead of retrying in place. */}
          <span
            onClick={(e) => e.stopPropagation()}
            style={{ display: 'inline-flex' }}
          >
            <EverglowButton
              label="Retry"
              icon="refresh"
              backgroundColor={AppColors.roseQuartz}
              foregroundColor={AppColors.inkDeep}
              onPressed={() => {
                setStreamFailed(false);
                setRetryKey((k) => k + 1);
              }}
            />
          </span>
        </div>
      ) : !decision || decision.options.length === 0 ? (
        <ReadyState onStart={() => navigate('/tonight')} />
      ) : decision.status !== 'voting' && winningOption(decision) ? (
        <WinnerState decision={decision} onGo={(r) => navigate(r)} />
      ) : (
        <VotingState decision={decision} />
      )}
    </FeatureSection>
  );
}

function ReadyState({ onStart }: { onStart: () => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
      <span style={{ ...AppTypography.bodyMedium, lineHeight: 1.45, flex: '1 1 200px', color: withAlpha(AppColors.petalWhite, 0.8) }}>
        A movie, a date, or a little friendly competition. Let&rsquo;s pick our evening.
      </span>
      <EverglowButton
        label="Find our tonight"
        icon="auto_awesome"
        backgroundColor={AppColors.roseQuartz}
        foregroundColor={AppColors.inkDeep}
        onPressed={onStart}
      />
    </div>
  );
}

function VotingState({ decision }: { decision: TonightDecision }) {
  const voteCount = Object.keys(decision.votes).length;
  const status =
    voteCount === 0
      ? 'Three ideas. Which one feels like us?'
      : isTied(decision)
        ? 'Two different picks · Choose together'
        : voteCount === 1
          ? 'One wish is in · Waiting for the other'
          : 'Both wishes are in';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <span style={{ ...AppTypography.outfitBold, fontSize: 12, color: AppColors.blushGold }}>{status}</span>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        {decision.options.map((opt) => (
          <OptionSummary key={opt.id} option={opt} decision={decision} />
        ))}
      </div>
    </div>
  );
}

function WinnerState({ decision, onGo }: { decision: TonightDecision; onGo: (route: string) => void }) {
  const winner = winningOption(decision)!;
  const planned = decision.status === 'planned';
  const hue = planned ? AppColors.auroraTeal : AppColors.blushGold;
  const time = decision.planTime
    ? decision.planTime.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : 'Tonight';
  const label = !planned
    ? 'Save our plan'
    : winner.type === 'movie'
      ? 'Open Cinema'
      : winner.type === 'game'
        ? 'Play together'
        : 'View Calendar';

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: '1 1 180px' }}>
        <span style={{ ...AppTypography.outfitBold, fontSize: 11.5, color: hue }}>
          {planned ? `Our evening · ${time}` : isMatch(decision) ? 'It’s a match.' : 'Our pick for tonight'}
        </span>
        <span style={{ ...AppTypography.cormorantBoldWhite, fontSize: 24, lineHeight: 1.1 }}>{winner.title}</span>
      </div>
      <EverglowButton
        label={label}
        icon={planned ? 'arrow_forward' : 'calendar_month'}
        backgroundColor={hue}
        foregroundColor={AppColors.inkDeep}
        onPressed={() => onGo(planned ? (winner.targetRoute ?? '/calendar') : '/tonight')}
      />
    </div>
  );
}

function OptionSummary({ option, decision }: { option: TonightOption; decision: TonightDecision }) {
  const votes = Object.values(decision.votes).filter((v) => v === option.id).length;
  const hue =
    option.type === 'movie'
      ? AppColors.auroraLilac
      : option.type === 'date'
        ? AppColors.roseQuartz
        : AppColors.blushGold;
  const icon =
    option.type === 'movie' ? 'movie' : option.type === 'date' ? 'favorite_border' : 'sports_esports';

  return (
    <div
      style={{
        padding: '10px 12px',
        background: withAlpha(hue, votes > 0 ? 0.12 : 0.06),
        borderRadius: AppRadius.md,
        border: `1px solid ${votes > 0 ? withAlpha(hue, 0.45) : withAlpha(AppColors.moonlight, 0.1)}`,
        display: 'flex',
        alignItems: 'center',
        gap: AppSpacing.sm,
      }}
    >
      <Icon name={icon} variant="outlined" size={18} color={hue} />
      <span
        className="clamp-2"
        style={{
          ...AppTypography.outfitWhite,
          fontSize: 13,
          color: Derived.textHigh,
          flex: 1,
        }}
      >
        {option.title}
      </span>
      {votes > 0 && (
        <span
          style={{
            padding: '2px 8px',
            borderRadius: 999,
            background: withAlpha(hue, 0.2),
            ...AppTypography.outfitBold,
            fontSize: 11,
            color: hue,
          }}
        >
          {votes}
        </span>
      )}
    </div>
  );
}
