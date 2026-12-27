import { notifyDataChanged } from '../../lib/dataChanged';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, FormEvent, KeyboardEvent, ReactNode, SetStateAction } from 'react';
import { Link } from 'react-router-dom';
import type { LiveState } from '../../lib/liveVoice';

// Shared chat pieces for Gaffer: the main panel and the onboarding chat use
// exactly the same avatar, bubbles, composer and voice indicator.

export interface GafferStep {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface GafferMessage {
  from: 'user' | 'gaffer';
  text: string;
  actionsTaken?: GafferStep[];
  // A reply still being written: it grows as text arrives from the server.
  streaming?: boolean;
  // While Gaffer looks something up: the line it wrote first ("Let me check your week."), shown as a status.
  checking?: string;
  // Written in this session: the text is revealed at a steady reading pace instead of landing all at once.
  reveal?: boolean;
}

/**
 * Feeds a streamed reply into the message list. A `status` shows a "checking" line
 * while Gaffer looks things up; the first text replaces it (or opens a bubble), later
 * text extends it; `retract` removes it (the round became actions); `finish` replaces
 * it with the final turn; `abandon` keeps whatever was written; `discard` drops it.
 */
export function streamSink(setMessages: Dispatch<SetStateAction<GafferMessage[]>>) {
  const live = (m: GafferMessage | undefined) => m?.from === 'gaffer' && m.streaming === true;
  const dropLive = () => setMessages((prev) => (live(prev[prev.length - 1]) ? prev.slice(0, -1) : prev));
  return {
    onStatus(text: string) {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        const row: GafferMessage = { from: 'gaffer', text: '', streaming: true, checking: text, reveal: true };
        return live(last) ? [...prev.slice(0, -1), row] : [...prev, row];
      });
    },
    onDelta(text: string) {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (!live(last)) return [...prev, { from: 'gaffer', text, streaming: true, reveal: true }];
        // The checking line gives way to the answer.
        if (last?.checking) return [...prev.slice(0, -1), { from: 'gaffer', text, streaming: true, reveal: true }];
        return [...prev.slice(0, -1), { ...last!, text: last!.text + text }];
      });
    },
    onRetract: dropLive,
    discard: dropLive,
    finish(text: string, actionsTaken?: GafferStep[]) {
      const final: GafferMessage = { from: 'gaffer', text, reveal: true, ...(actionsTaken ? { actionsTaken } : {}) };
      // Gaffer changed something (made or joined a game, booked...): screens showing that data reload.
      if ((actionsTaken ?? []).some((a) => a.ok)) notifyDataChanged();
      setMessages((prev) => (live(prev[prev.length - 1]) ? [...prev.slice(0, -1), final] : [...prev, final]));
    },
    abandon() {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (!live(last)) return prev;
        if (!last!.text.trim()) return prev.slice(0, -1);
        return [...prev.slice(0, -1), { from: 'gaffer', text: last!.text, ...(last!.actionsTaken ? { actionsTaken: last!.actionsTaken } : {}) }];
      });
    },
  };
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The model thinks first and then sends a whole reply in well under a second, so it landed in one block. This lets
 * the text out at a reading pace: quick while a lot is waiting (a long reply still finishes in about a second and a
 * half), easing to a steady 45 characters a second at the end. Off for history and for reduced motion.
 */
function useReveal(text: string, on: boolean): string {
  const [shown, setShown] = useState(() => (on && !prefersReducedMotion() ? 0 : text.length));
  const shownRef = useRef(shown);
  useEffect(() => {
    if (!on || prefersReducedMotion()) {
      shownRef.current = text.length;
      setShown(text.length);
      return;
    }
    if (shownRef.current >= text.length) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const goal = text.length;
      const s = Math.min(shownRef.current, goal);
      const rate = Math.max(45, (goal - s) / 1.2);
      const next = Math.min(goal, s + Math.max(1, Math.round(rate * dt)));
      shownRef.current = next;
      setShown(next);
      if (next < goal) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, on]);
  return on ? text.slice(0, Math.min(shown, text.length)) : text;
}

// What Gaffer did, in the player's words. Only actions that change something
// are listed; lookups stay out of sight.
const STEP_LABELS: Record<string, string> = {
  create_match: 'Created it',
  join_match: 'Joined',
  withdraw_match: 'Left',
  request_booking: 'Requested venue booking',
  cancel_booking: 'Cancelled booking',
  create_team: 'Created team',
  post_challenge: 'Posted challenge',
  accept_challenge: 'Accepted challenge',
  decline_challenge: 'Declined challenge',
  propose_time: 'Proposed a time',
  create_poll: 'Started poll',
  answer_poll: 'Answered poll',
  post_result: 'Posted result',
  report_score: 'Reported score',
  post_announcement: 'Posted announcement',
  join_circle: 'Joined circle',
  leave_circle: 'Left circle',
  create_circle: 'Created circle',
  update_profile: 'Updated profile',
  set_sports: 'Updated sports',
  set_availability: 'Updated availability',
  set_my_week: 'Saved your week',
  set_position: 'Updated position',
  set_game_types: 'Updated game types',
  add_place: 'Added place',
  remove_place: 'Removed place',
  save_memory: 'Remembered that',
  forget_memory: 'Forgot that',
};

// Grouped tools report "area.action" (tournaments.create, pool.report_frames...).
const GROUPED_LABELS: Record<string, string> = {
  'circles.join_as_team': 'Brought team into circle',
  'circles.publish_game': 'Posted in circle',
  'cause_events.set_visibility': 'Changed who can see it',
  'cause_events.open_spectator_tickets': 'Opened ticket sales',
  'cause_events.open_donations': 'Opened donations',
  'cause_events.sponsor_package': 'Saved sponsor package',
  'cause_events.open_sponsor_sales': 'Put sponsorships on sale',
  'cause_events.set_impact_numbers': 'Saved impact numbers',
  'cause_events.book_venue': 'Booked the venue',
  'cause_events.draft_match_report': 'Drafted match report',
  'tournaments.post_update': 'Posted update',
  'tournaments.create': 'Created tournament',
  'tournaments.edit': 'Updated tournament',
  'tournaments.enter_team': 'Entered team',
  'tournaments.review_entry': 'Reviewed entry',
  'tournaments.close_registration': 'Closed entries',
  'tournaments.generate_fixtures': 'Made fixtures',
  'tournaments.start_knockout': 'Started knockout',
  'tournaments.schedule_fixture': 'Scheduled fixture',
  'tournaments.cancel': 'Cancelled tournament',
  'tournaments.set_team_fee': 'Set team entry fee',
  'tournaments.open_team_payments': 'Opened entry payments',
  'family.add_child': 'Added child',
  'family.update_child': 'Updated child',
  'family.make_pass': 'Made a pass',
  'family.invite_guardian': 'Invited guardian',
  'family.act_for_child': 'Done for your child',
  'school.create': 'Set up organisation',
  'school.invite_staff': 'Invited staff',
  'school.create_team': 'Created team',
  'school.set_squad': 'Updated squad',
  'school.new_parent_link': 'New parent link',
  'season.create': 'Created season',
  'season.register': 'Registered for season',
  'season.decide': 'Decided registration',
  'season.create_competition': 'Created competition',
  'season.set_rules': 'Set rules',
  'season.move_qualifiers': 'Moved qualifiers on',
  'season.open_payments': 'Opened season payments',
  'pool.create_tournament': 'Created pool tournament',
  'pool.enter': 'Entered pool tournament',
  'pool.draw': 'Made the draw',
  'pool.report_frames': 'Reported frames',
  'pool.confirm_result': 'Confirmed result',
  'pool.dispute_result': 'Disputed result',
  'pool.challenge': 'Sent pool challenge',
  'pool.answer_challenge': 'Answered challenge',
};

function stepLabel(name: string): string | null {
  const known = STEP_LABELS[name] ?? GROUPED_LABELS[name];
  if (known) return known;
  if (name.includes('.')) return name.split('.')[1]!.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  if (/^(get_|search_)/.test(name) || name === 'venue_slots' || name === 'poll_status') return null;
  const words = name.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function stepLink(detail: string | undefined): { href: string; label: string } | null {
  if (!detail) return null;
  if (detail.startsWith('match:')) {
    return { href: `/games/${encodeURIComponent(detail.slice('match:'.length))}`, label: 'View game' };
  }
  if (detail.startsWith('booking:')) return { href: '/venues/dashboard', label: 'Track booking' };
  return null;
}

export function GafferAvatar({ size = 32 }: { size?: number }) {
  return (
    <span
      className="gaffer-avatar"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }}
      aria-hidden="true"
    >
      G
    </span>
  );
}

export function TypingDots() {
  return (
    <span className="typing" role="status" aria-label="Gaffer is thinking">
      <span className="dot" />
      <span className="dot" />
      <span className="dot" />
    </span>
  );
}

const STATUS_TEXT: Record<'ready' | 'thinking' | LiveState, string> = {
  ready: 'Online',
  thinking: 'Thinking…',
  off: 'Online',
  listening: 'Listening…',
  speaking: 'Speaking…',
};

export function GafferHeader({
  status,
  onClear,
  onClose,
}: {
  status: 'ready' | 'thinking' | LiveState;
  onClear?: () => void;
  onClose?: () => void;
}) {
  return (
    <header className="gaffer-header">
      <GafferAvatar size={40} />
      <div className="gaffer-header-text">
        <strong>Gaffer</strong>
        <span className={status === 'ready' || status === 'off' ? 'gaffer-status' : 'gaffer-status gaffer-status-live'}>
          {STATUS_TEXT[status]}
        </span>
      </div>
      <div className="gaffer-header-actions">
        {onClear ? (
          <button className="btn btn-ghost gaffer-header-btn" type="button" onClick={onClear}>
            Clear
          </button>
        ) : null}
        {onClose ? (
          <button className="gaffer-close" type="button" onClick={onClose} aria-label="Close Gaffer">
            &times;
          </button>
        ) : null}
      </div>
    </header>
  );
}

function Bubble({ message }: { message: GafferMessage }) {
  const shown = useReveal(message.text, message.from === 'gaffer' && message.reveal === true);
  if (message.from === 'gaffer' && message.checking && !message.text) {
    return (
      <div className="msg-row">
        <GafferAvatar size={28} />
        <p className="bubble bubble-gaffer gaffer-checking">
          <TypingDots />
          <span>{message.checking}</span>
        </p>
      </div>
    );
  }
  if (message.from === 'user') {
    return (
      <div className="msg-row msg-row-user">
        <p className="bubble bubble-user">{message.text}</p>
      </div>
    );
  }
  const steps = (message.actionsTaken ?? []).flatMap((a) => {
    const label = stepLabel(a.name);
    return label ? [{ a, label }] : [];
  });
  return (
    <div className="msg-row">
      <GafferAvatar size={28} />
      <div className="msg-col">
        <p className="bubble bubble-gaffer">
          {shown}
        </p>
        {steps.length > 0 ? (
          <div className="step-chips">
            {steps.map(({ a, label }, i) => {
              const link = stepLink(a.detail);
              return (
                <span key={i} className={a.ok ? 'step-chip step-ok' : 'step-chip step-bad'}>
                  {a.ok ? label : `Could not complete: ${label.toLowerCase()}`}
                  {link ? <Link to={link.href}>{link.label}</Link> : null}
                </span>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The scrolling conversation. Keeps the newest message in view. */
export function ChatThread({
  messages,
  thinking,
  onStop,
  empty,
}: {
  messages: GafferMessage[];
  thinking: boolean;
  onStop?: () => void;
  empty?: ReactNode;
}) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const last = messages[messages.length - 1];
  const writing = last?.streaming === true;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: writing ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, thinking, writing, last?.text.length]);
  // A reply being revealed grows the thread without any message changing: follow it down while the reader is at the
  // bottom, and leave them be if they have scrolled up to read something earlier.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const scroller = scrollRef.current;
    const thread = threadRef.current;
    if (!scroller || !thread || typeof ResizeObserver === 'undefined') return;
    let lastHeight = thread.offsetHeight;
    const ro = new ResizeObserver(() => {
      const grew = thread.offsetHeight - lastHeight;
      lastHeight = thread.offsetHeight;
      if (grew <= 0) return;
      const fromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (fromBottom - grew < 120) bottomRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
    });
    ro.observe(thread);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="chat-scroll" ref={scrollRef}>
      <div
        ref={threadRef}
        className="chat-thread"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Conversation with Gaffer"
      >
        {messages.length === 0 && !thinking ? empty : null}
        {messages.map((m, i) => (
          <Bubble key={i} message={m} />
        ))}
        {thinking && !writing ? (
          <div className="msg-row">
            <GafferAvatar size={28} />
            <p className="bubble bubble-gaffer">
              <TypingDots />
            </p>
            {onStop ? (
              <button className="btn btn-ghost" type="button" onClick={onStop}>
                Stop
              </button>
            ) : null}
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

/** Shown while a hands-free conversation is running. */
export function VoiceOrb({ state, hearing, onEnd }: { state: LiveState; hearing: string; onEnd: () => void }) {
  if (state === 'off') return null;
  const text =
    state === 'listening'
      ? hearing
        ? hearing
        : 'Listening. Speak, then pause.'
      : state === 'thinking'
        ? 'Thinking…'
        : 'Talk to interrupt.';
  return (
    <div className={`voice-orb voice-orb-${state}`} role="status" aria-live="polite">
      <span className="voice-bars" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      <span className="voice-orb-text">{text}</span>
      <button className="btn btn-ghost" type="button" onClick={onEnd}>
        End
      </button>
    </div>
  );
}

const WaveIcon = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
    <rect x="2" y="8" width="2" height="4" rx="1" fill="currentColor" />
    <rect x="6" y="5" width="2" height="10" rx="1" fill="currentColor" />
    <rect x="10" y="2.5" width="2" height="15" rx="1" fill="currentColor" />
    <rect x="14" y="6" width="2" height="8" rx="1" fill="currentColor" />
    <rect x="18" y="8.5" width="1.5" height="3" rx="0.75" fill="currentColor" />
  </svg>
);

const StopIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor" />
  </svg>
);

const MicIcon = () => (
  <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="6" y="1" width="4" height="8" rx="2" fill="currentColor" />
    <path d="M3 7a5 5 0 0 0 10 0h-1.5a3.5 3.5 0 0 1-7 0H3z" fill="currentColor" />
    <rect x="7.25" y="12" width="1.5" height="3" fill="currentColor" />
  </svg>
);

/** Message box with attach, voice note, live voice and send. Optional parts appear only if wired. */
export function ChatComposer({
  value,
  onChange,
  onSend,
  busy,
  placeholder,
  photos,
  onAttach,
  onRemovePhoto,
  onToggleRecord,
  recording,
  live,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  busy: boolean;
  placeholder: string;
  photos?: string[];
  onAttach?: (files: FileList | null) => void;
  onRemovePhoto?: (index: number) => void;
  onToggleRecord?: () => void;
  recording?: boolean;
  live?: { active: boolean; onToggle: () => void };
  autoFocus?: boolean;
}) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [value]);
  const liveActive = live?.active ?? false;
  const hasPhotos = (photos?.length ?? 0) > 0;
  const canSend = !busy && !liveActive && (value.trim() !== '' || hasPhotos);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSend) onSend();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) onSend();
    }
  };
  return (
    <form className="chat-composer" onSubmit={submit}>
      {hasPhotos ? (
        <div className="photo-strip">
          {photos?.map((src, i) => (
            <div className="photo-thumb" key={i}>
              <img src={src} alt={`Attached photo ${i + 1}`} />
              <button
                type="button"
                className="photo-remove"
                aria-label={`Remove photo ${i + 1}`}
                onClick={() => onRemovePhoto?.(i)}
              >
                &times;
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="composer">
        <textarea
          ref={inputRef}
          className="composer-input"
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKey}
          placeholder={placeholder}
          maxLength={2000}
          aria-label="Message Gaffer"
          autoFocus={autoFocus}
          disabled={liveActive}
        />
        <div className="composer-row">
          {onAttach ? (
            <label className="iconbtn" aria-label="Attach photos" title="Attach photos">
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <rect x="9" y="4" width="2" height="12" rx="1" fill="currentColor" />
                <rect x="4" y="9" width="12" height="2" rx="1" fill="currentColor" />
              </svg>
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  onAttach(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          ) : null}
          <span className="composer-spacer" />
          {onToggleRecord ? (
            <button
              className={recording ? 'iconbtn iconbtn-recording' : 'iconbtn'}
              type="button"
              disabled={(busy && !recording) || liveActive}
              onClick={onToggleRecord}
              aria-label={recording ? 'Stop recording' : 'Record a voice note'}
              title={recording ? 'Stop recording' : 'Record a voice note'}
            >
              {recording ? <StopIcon /> : <MicIcon />}
            </button>
          ) : null}
          {live ? (
            <button
              className={liveActive ? 'iconbtn iconbtn-recording' : 'iconbtn'}
              type="button"
              disabled={(busy && !liveActive) || recording}
              onClick={live.onToggle}
              aria-label={liveActive ? 'End live voice' : 'Start live voice'}
              title={liveActive ? 'End live voice' : 'Live voice'}
            >
              {liveActive ? <StopIcon /> : <WaveIcon />}
            </button>
          ) : null}
          <button
            className="iconbtn iconbtn-send"
            type="submit"
            disabled={!canSend}
            aria-label={busy ? 'Gaffer is replying' : 'Send message'}
            title="Send"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M9 2.5 15.5 9 9 15.5 7.6 14.1 11.7 10H2.5V8h9.2L7.6 3.9 9 2.5z" fill="currentColor" />
            </svg>
          </button>
        </div>
      </div>
    </form>
  );
}
