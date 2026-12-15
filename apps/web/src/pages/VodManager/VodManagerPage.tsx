import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  Link2,
  Maximize2,
  Minimize2,
  Pencil,
  SkipBack,
  SkipForward,
  Trash2,
  X,
} from 'lucide-react';
import { MAX_PLAYLISTS_PER_USER, type Fighter, type Match } from '@smash-tracker/shared';
import { getFighterById } from '@/data/sprites';
import { useActiveSubject } from '@/hooks/useActiveSubject';
import { useCoachingReviews, useCreateCoachingReview } from '@/hooks/useCoachingReviews';
import { useResearchSubject } from '@/hooks/useResearchSubject';
import { useFighters } from '@/hooks/useFighters';
import { useSortedFighters } from '@/hooks/useFighterName';
import { useFilteredMatches } from '@/hooks/useFilteredMatches';
import { useOwnedWorkspaceSubject } from '@/hooks/useOwnedWorkspaceSubject';
import { useCreateNote, useDeleteNote, useUpdateNote } from '@/hooks/useVodNotes';
import {
  useCreatePlaylist,
  useDeletePlaylist,
  usePlaylists,
  useUpdatePlaylist,
} from '@/hooks/usePlaylists';
import { MAX_TIMESTAMPS, detectVodProvider, parseVodStartSeconds } from '@/lib/vod';
import { logProductEvent } from '@/lib/firebase';
import {
  MAX_NOTE_TAGS,
  addTagToList,
  deriveCustomTagVocabulary,
  filterTimestampIndices,
} from '@/lib/tags';
import { filterContributorIndices } from '@/lib/contributors';
import { movePlaylistItem, resolvePlaylistMatches } from '@/lib/playlists';
import { ApiError, type VodTimestampInput } from '@/lib/api';
import { cn } from '@/lib/utils';
import { revealElement } from '@/lib/revealElement';
import { useEnrichmentAttribution } from '@/hooks/useEnrichmentAttribution';
import {
  LiquipediaAttributionBadge,
  LiquipediaLicenseNote,
} from '@/components/enrichment/LiquipediaAttributionBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DEFAULT_VOD_MANAGER_FILTERS,
  applyVodManagerFilters,
  countActiveVodFilters,
  getVodManagerFilterOptions,
  sortByRecency,
  type VodManagerFilterState,
  type VodSortDirection,
} from './lib/vodManagerFilters';
import { getDisplayedSetKey } from './lib/vodSetGrouping';
import {
  readStoredQuickTags,
  persistQuickTags,
  readStoredPlayerSize,
  persistPlayerSize,
  readStoredSidebarCollapsed,
  persistSidebarCollapsed,
  type VodPlayerSize,
} from './lib/vodPrefs';
import { AddMatchForm } from '@/pages/Dashboard/components/AddMatchForm';
import { VodMatchList } from './components/VodMatchList';
import { VodPlayer } from './components/VodPlayer';
import { TimestampList } from './components/TimestampList';
import { QuickTagPanel } from './components/QuickTagPanel';
import { SelectedMatchMeta } from './components/SelectedMatchMeta';
import { PlaylistSelector } from './components/PlaylistSelector';
import { MySharesDialog } from './MySharesDialog';

/**
 * Resolves the second to start playback at for `match`'s VOD: the player's
 * own user-set `vodStartSeconds` (V-Manager fix-up #3 — lets one video shared
 * by several matches be typed once per match, no URL `t=` editing required)
 * takes precedence over whatever offset happens to be encoded in the stored
 * `vodUrl`'s `t=`/`start=` query param. Shared by both the initial player
 * mount (`startSeconds` prop) and the same-video-identity reposition effect
 * below so the two can never drift apart.
 */
function resolveMatchStartSeconds(match: Match): number {
  return match.vodStartSeconds ?? parseVodStartSeconds(match.vodUrl ?? '');
}

/**
 * `${provider}:${videoId}` identity key for `match`'s VOD, or `null` if it
 * has no VOD / an unrecognized host — mirrors the reposition effect's own
 * identity computation below and `useVodPlayer`'s internal `identityKey`,
 * so "same video" is judged identically everywhere in this component.
 */
function videoIdentityOf(match: Match): string | null {
  if (!match.vodUrl) {
    return null;
  }
  const detected = detectVodProvider(match.vodUrl);
  return detected.provider != null ? `${detected.provider}:${detected.videoId}` : null;
}

/**
 * `/vod` — the VOD Manager: a master-detail page listing every match with a
 * VOD attached (LIB-01), filterable/sortable (LIB-02) in the left panel,
 * with the right panel showing the embedded, seekable player (PLAY-01/02),
 * the click-to-seek timestamp list directly below it (PLAY-03, D-03), and
 * the selected match's read-only metadata.
 *
 * Selection is URL-driven (`?match=<id>`, `useSearchParams` — the single
 * source of truth per ARCHITECTURE.md): selecting a list row updates the
 * URL, and `/vod?match=<id>` deep-links directly into that match. On
 * cold-open (no `?match=` yet, D-04) the most-recent VOD match is
 * auto-selected via a replace navigation so the panel is never empty on
 * entry with at least one VOD-having match.
 */
export function VodManagerPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // PAR-04 (T-11-14): VOD shares are hidden in Coaching mode this phase
  // (CONTEXT.md) — the "My shares" entry point below renders an honest
  // unavailable state instead, never the coach's own personal share list.
  const { mode: activeMode, clientId } = useActiveSubject();
  // Phase 24 (Coach Issuance & Client Claim Experience, CTRL-01): in the
  // client-owned workspace family `useActiveSubject()` resolves
  // personal/null by design (that hook only route-matches `/coach`), so
  // this is the only signal that the fighter-setup CTA below needs to
  // avoid sending the owner to their PERSONAL fighter picker.
  const { tenantId: ownedTenantId } = useOwnedWorkspaceSubject();
  // Phase 29 (RTEN-04, D-06): gates the quick-tag-capture note-created
  // product event below, never the note creation itself — a
  // research/pending/errored workspace still creates the note.
  const {
    isResearch: isResearchWorkspace,
    isPending: isResearchPending,
    isError: isResearchError,
  } = useResearchSubject();
  // D-01: the "Start review / Continue review" entry point — Continue when
  // an open draft exists for this client, Start otherwise (12-07's own
  // Claude's Discretion: no durable "review sources" schema exists yet to
  // check whether a draft already references THIS specific VOD, so "any
  // open draft" is the signal, matching the plan's own action text).
  const coachingReviewsQuery = useCoachingReviews(clientId ?? undefined);
  const createReview = useCreateCoachingReview(clientId ?? '');
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedMatchId = searchParams.get('match');
  // Sibling param to `?match=` — a playlist can be active with no match
  // selected, and Library (browsing all VOD matches) has no playlist. Never
  // conflate the two selections.
  const selectedPlaylistId = searchParams.get('playlist');

  const { matches, isLoading } = useFilteredMatches();
  const vodMatches = useMemo(() => matches.filter((m) => m.vodUrl != null), [matches]);
  // Phase 30.2 Plan 11 (ENR-09): the witness lives OFF the match row — this
  // is the only way the page learns whether a VOD-bearing match's link came
  // from Liquipedia. Keyed by every VOD-bearing match's id.
  const vodMatchIds = useMemo(() => vodMatches.map((m) => m.id), [vodMatches]);
  const enrichmentAttribution = useEnrichmentAttribution(vodMatchIds);
  const hasAnyEnrichmentAttribution = Object.keys(enrichmentAttribution).length > 0;

  const { data: playlists = [] } = usePlaylists();
  const createPlaylist = useCreatePlaylist();
  const updatePlaylist = useUpdatePlaylist();
  const deletePlaylist = useDeletePlaylist();
  const selectedPlaylist = useMemo(
    () => playlists.find((playlist) => playlist.id === selectedPlaylistId) ?? null,
    [playlists, selectedPlaylistId],
  );
  // Resolved against `vodMatches` (every VOD-bearing match the caller owns,
  // T-04-05's client-side soft-orphan join) rather than the locally-filtered
  // list — filters are hidden while a playlist is active (D- per CONTEXT),
  // so playlist order is unaffected by whatever the filter controls were
  // last set to.
  const playlistMatches = useMemo(
    () => (selectedPlaylist ? resolvePlaylistMatches(selectedPlaylist, vodMatches) : null),
    [selectedPlaylist, vodMatches],
  );
  // The selected match's position within playlistMatches (`-1` if no
  // playlist is active or the selection isn't in it) — drives the Prev/Next
  // boundary disable state and the "N of M" indicator (Task 3).
  const playlistMatchIndex = useMemo(
    () => (playlistMatches ? playlistMatches.findIndex((m) => m.id === selectedMatchId) : -1),
    [playlistMatches, selectedMatchId],
  );

  // Fighters offered by the inline edit form's "Your Fighter" select
  // (NOTE-04) — same primary+secondary sprite lookup MatchDataPage uses.
  const { data: fighterSelection, isLoading: fightersLoading } = useFighters();
  const rawFighterSprites = useMemo<Fighter[]>(() => {
    const ids = [...(fighterSelection?.primary ?? []), ...(fighterSelection?.secondary ?? [])];
    return ids
      .map((id) => getFighterById(id))
      .filter((sprite): sprite is Fighter => sprite != null);
  }, [fighterSelection]);
  // 260725-Q1: alphabetized by localized name — matches every other fighter
  // picker in the app.
  const fighterSprites = useSortedFighters(rawFighterSprites);
  // Fighter-setup dead-end fix: same tenancy-correct branch every subject
  // consumer uses (`clientId != null`, never `activeMode === 'coaching'` —
  // see useActiveSubject's doc rule) so the CTA lands on the right fighter
  // picker for a coach's client workspace vs. the signed-in user's own.
  // Phase 24 extends this to a three-way branch: a coach's client
  // workspace wins first, then an owned (claimed) workspace — without this
  // branch the workspace's own empty-fighters CTA would silently send the
  // owner to their PERSONAL fighter picker and write fighters to the wrong
  // subject — and personal is still the final fallback.
  const fighterSetupHref = clientId
    ? `/coach/${clientId}/fighters`
    : ownedTenantId
      ? `/workspace/${ownedTenantId}/fighters`
      : '/choose-primary';

  const [filters, setFilters] = useState<VodManagerFilterState>(DEFAULT_VOD_MANAGER_FILTERS);
  // The explicit user choice, when one has been made — `null` until then.
  // Once set, this choice wins for the rest of the page session (see the
  // effective-sort derivation below) even if the set context later changes
  // — a DEFAULT-only flip, never a forced override. Playlist view is
  // unaffected either way: `displayedMatches` prefers `playlistMatches`, and
  // the sort control itself is hidden under `isPlaylistView`.
  const [explicitSort, setExplicitSort] = useState<VodSortDirection | null>(null);
  // Stable note id of the last-clicked timestamp note (or `null`) — keyed
  // by id, never array position (Phase 8, RESEARCH Pitfall 3): a concurrent
  // write reordering the notes array can never move the highlight (or the
  // Prev/Next cursor below) onto a different note.
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  // Note-tag filter chips (retest fix-up #12, "filter notes by tag") — OR
  // semantics across selected slugs, empty means no narrowing. Reset
  // alongside `selectedNoteId` whenever the selected match changes
  // (below) — a filter set for the PREVIOUS match's tag vocabulary must
  // never silently carry over and hide a newly-selected match's notes.
  const [noteTagFilter, setNoteTagFilter] = useState<string[]>([]);
  // Single-select "Filter by contributor" chip row (item 2) — AND-composes
  // with `noteTagFilter` above. Resets on match change alongside it, for
  // the same reason: a filter set for the PREVIOUS match's author list must
  // never silently carry over and hide a newly-selected match's notes.
  const [contributorFilter, setContributorFilter] = useState<string | null>(null);
  // Lifted from `TimestampList` so the quick-tag panel's capture handler
  // can command a freshly-created row straight into edit mode once the
  // create resolves with the server-assigned note id. Id-keyed for the
  // same Pitfall-3 reason as `selectedNoteId` above: an open editor must
  // never silently retarget a different note under a concurrent reorder.
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  // Quick-tag button set (device preference, `vodPrefs.ts`) — seeded from
  // localStorage once at mount, persisted on every add/remove. Never sent
  // to the API (locked decision).
  const [quickTags, setQuickTags] = useState<string[]>(() => readStoredQuickTags());
  // Custom tag vocabulary (TAG-01..05) spans ALL loaded VOD-bearing matches
  // (locked decision, 03-CONTEXT.md) — not just the currently filtered/
  // selected one — so the add-combobox always offers every custom tag the
  // user has ever typed, reused by 03-03's note-tag combobox too. Also
  // folds in `quickTags` (the Quick Tags panel's device-local button set,
  // above): a tag the user customizes into their Quick Tags set reads as
  // "already added" from their perspective and must be offered in every
  // OTHER add-combobox immediately — not only once it happens to get
  // captured onto some note first (the bug this fold-in fixes; see
  // `deriveCustomTagVocabulary`'s `extraTags` doc comment).
  const tagVocabulary = useMemo(
    () => deriveCustomTagVocabulary(vodMatches, quickTags),
    [vodMatches, quickTags],
  );
  // Player compact/fill size (device preference, `vodPrefs.ts`) — a PURE
  // className toggle on the wrapper below; the VodPlayer JSX element stays
  // at exactly one unconditional position and this value is never threaded
  // into `useVodPlayer`'s options/identity, so toggling never remounts the
  // player (playback continues uninterrupted).
  const [playerSize, setPlayerSize] = useState<VodPlayerSize>(() => readStoredPlayerSize());
  // Left-rail collapse (device preference, `vodPrefs.ts`) — collapsing
  // REMOVES the rail panel (`vod-sidebar-panel`) from the DOM entirely
  // rather than hiding it with CSS, so the grid track it occupied can
  // shrink to `auto` and hand its width to the main column.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readStoredSidebarCollapsed(),
  );
  // Set by handleAutoplayBlocked (LIST-04) whenever the browser blocks an
  // auto-advance attempt — surfaces the native play-button fallback hint
  // (Task 3). Reset alongside selectedTimestampIndex below: a blocked flag
  // from the PREVIOUS video must never carry over to a newly selected one.
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // A new match starts with no timestamp note selected — the highlight is
  // fixed to the last click (D-13/D-14), not carried over between matches.
  // React's "adjusting state when a prop changes" pattern (reset during
  // render, not an effect) so switching matches never flashes a stale
  // selection from the previous match before an effect gets a chance to run.
  const [trackedMatchId, setTrackedMatchId] = useState(selectedMatchId);
  if (selectedMatchId !== trackedMatchId) {
    setTrackedMatchId(selectedMatchId);
    setSelectedNoteId(null);
    setAutoplayBlocked(false);
    // A row editing on the PREVIOUS match must never carry over either.
    setEditingNoteId(null);
    // Nor must a note-tag filter set for the PREVIOUS match's vocabulary.
    setNoteTagFilter([]);
    // Nor must a contributor filter set for the PREVIOUS match's authors.
    setContributorFilter(null);
  }

  // Inline rename draft for the active playlist's selector row — re-seeded
  // from the playlist's current name whenever the SELECTED PLAYLIST ID
  // changes (same "adjusting state when a prop changes" reset-during-render
  // pattern as `trackedMatchId` above), never on every render (which would
  // otherwise clobber in-progress typing on invalidation-driven refetches).
  // `renaming` gates which of the two rows (read-only name + Rename button,
  // vs the editable Input + Save/Cancel) renders — switching to a DIFFERENT
  // playlist mid-rename must never leave the new playlist's row stuck open
  // in edit mode, so it resets to `false` in lockstep with the draft.
  const [trackedPlaylistId, setTrackedPlaylistId] = useState(selectedPlaylistId);
  const [renameDraft, setRenameDraft] = useState(selectedPlaylist?.name ?? '');
  const [renaming, setRenaming] = useState(false);
  if (selectedPlaylistId !== trackedPlaylistId) {
    setTrackedPlaylistId(selectedPlaylistId);
    setRenameDraft(selectedPlaylist?.name ?? '');
    setRenaming(false);
  }
  const [confirmingDeletePlaylist, setConfirmingDeletePlaylist] = useState(false);
  // "My shares" manage/revoke dialog (SHARE-04/05) — a toolbar entry point
  // independent of the selected match, so it stays open across selection
  // changes rather than living in URL state like `?match=`/`?playlist=`.
  const [mySharesOpen, setMySharesOpen] = useState(false);

  const filterOptions = useMemo(() => getVodManagerFilterOptions(vodMatches), [vodMatches]);
  // Display-only hint for the collapsed rail's filter-count badge — never
  // consulted by applyVodManagerFilters itself.
  const activeFilterCount = useMemo(() => countActiveVodFilters(filters), [filters]);
  // Membership (which matches pass the filter dimensions) is resolved BEFORE
  // sort, so set detection below reads what's actually displayed — not an
  // unfiltered superset — while staying independent of sort direction
  // itself (sortByRecency never changes which matches are present).
  const filterMembership = useMemo(
    () => applyVodManagerFilters(vodMatches, filters),
    [vodMatches, filters],
  );
  // Set-view derivation (see vodSetGrouping.ts's doc comment): purely a
  // DEFAULT-SORT signal, computed fresh off the currently displayed
  // membership list — never filters, never persists, never overrides an
  // explicit user choice.
  const isSetScoped = useMemo(
    () => getDisplayedSetKey(filterMembership) != null,
    [filterMembership],
  );
  // Effective sort: the user's explicit choice wins once made (for the rest
  // of the page session, even if the set context later changes); otherwise
  // the set-scoped default ('oldest', so game 1 lands at the top) or the
  // general library default ('newest').
  const sort: VodSortDirection = explicitSort ?? (isSetScoped ? 'oldest' : 'newest');
  const filtered = useMemo(() => sortByRecency(filterMembership, sort), [filterMembership, sort]);

  // The list the panel actually renders: a playlist's matches (in playlist
  // order, soft-orphan skipped) when one is selected, else the normal
  // filter/sort pipeline's result.
  const displayedMatches = playlistMatches ?? filtered;

  // D-04 cold-open: once loaded, with nothing deep-linked/clicked yet and at
  // least one VOD match available, auto-select the most-recent one via a
  // replace navigation so the back button doesn't get stuck on an empty
  // intermediate URL.
  //
  // Retest fix-up #9: also fires whenever the CURRENT `selectedMatchId`
  // isn't actually present in `displayedMatches` — not only when nothing is
  // selected yet. Applying a filter/tag combination that excludes the
  // currently-selected match previously left `?match=` pointed at an
  // invisible id, and the panel fell back to the "Select a match" blank
  // placeholder even though the (now-different) filtered list still has
  // results — wrong per the same D-04 principle this effect already
  // enforces on cold-open: never show an empty detail panel when there's
  // something to show. Same replace-navigation auto-select, just no longer
  // gated on `selectedMatchId == null`.
  useEffect(() => {
    if (isLoading || displayedMatches.length === 0) {
      return;
    }
    const selectionIsVisible =
      selectedMatchId != null && displayedMatches.some((m) => m.id === selectedMatchId);
    if (selectionIsVisible) {
      return;
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('match', displayedMatches[0]!.id);
        return next;
      },
      { replace: true },
    );
  }, [isLoading, selectedMatchId, displayedMatches, setSearchParams]);

  // A `?match=` id not (yet) present in `displayedMatches` — including the
  // one render between a filter change and the auto-select effect above
  // committing its replacement — resolves to `null` rather than throwing;
  // the right panel falls back to the placeholder copy for that one render.
  const selectedMatch = displayedMatches.find((m) => m.id === selectedMatchId) ?? null;

  // D-01: "Continue review" targets the most-recently-autosaved open draft
  // for this client, or `null` when there is none (→ "Start review" mints
  // a fresh one instead).
  const openDraftReview = useMemo(() => {
    const drafts = (coachingReviewsQuery.data ?? []).filter((review) => review.status === 'draft');
    if (drafts.length === 0) {
      return null;
    }
    return drafts.reduce((latest, review) =>
      review.lastAutosavedAt > latest.lastAutosavedAt ? review : latest,
    );
  }, [coachingReviewsQuery.data]);

  // Populated by VodPlayer once its live player instance exists; invoking
  // it is how TimestampList's row clicks reach the LIVE player (not a URL
  // reload — PITFALLS.md Pitfall 1).
  const playerSeekRef = useRef<((seconds: number) => void) | null>(null);
  // The player's wrapper box — a notes-list click scrolls it back into view
  // when the coach has scrolled down a long list (coach feedback 2026-12).
  const playerBoxRef = useRef<HTMLDivElement | null>(null);

  // Populated by VodPlayer once its live player instance exists; invoking it
  // is how the quick-tag capture flow freezes playback at the just-captured
  // moment (retest fix-up #2) — never seeks, just pauses in place.
  const playerPauseRef = useRef<(() => void) | null>(null);

  // Populated by VodPlayer once its live player instance exists; invoking it
  // is how handleEnded's no-advance-target branches (retest fix-up #1)
  // reliably cancel a host platform's post-roll autoplay (documented for
  // Twitch: the "Up Next" overlay) — a plain pause() issued while already
  // ENDED does not cancel it, so this seeks back off the very end first.
  // NEVER used for the quick-tag capture flow; that stays on
  // `playerPauseRef` above (an in-place pause, never a seek).
  const playerPauseAtEndRef = useRef<(() => boolean) | null>(null);

  // Populated by VodPlayer once its live player instance exists; invoking it
  // is how NoteComposer's on-focus prefill reads the LIVE playback position
  // (a one-shot read, never polled — D-14 / CONTEXT.md's no-polling rule).
  const getCurrentTimeRef = useRef<(() => number) | null>(null);

  // LIST-04: single-use autoplay-intent flag (RESEARCH.md Open Question 2).
  // Set to `true` ONLY by handleEnded's cross-identity branch, immediately
  // before the setSearchParams call that triggers useVodPlayer's identity-
  // keyed remount — that remount reads this value (passed down as the
  // `autoplayOnConstruct` prop) via closure-capture at construction. Every
  // OTHER selection path (manual row click, Prev/Next, deep-link, cold-
  // open) leaves this `false`, so only an ENDED-triggered advance ever
  // autoplays. Reset back to `false` by the effect below, keyed on
  // selectedMatch identity, so a subsequent manual selection never
  // inherits a stale autoplay intent.
  const autoplayNextRef = useRef(false);

  // Drift recovery (video-end fix-up): set to `true` by handleEnded on
  // EVERY ENDED event, regardless of Library/playlist context — after
  // ENDED, a host platform's post-roll UI (documented for Twitch: the "Up
  // Next" overlay) can autoplay ITS OWN recommended video into the SAME
  // embedded iframe, silently hijacking it out from under the live player
  // object `useVodPlayer` returned. Cleared by handleSelect the moment the
  // user makes ANY selection (row click, quick-tag-triggered advance, deep
  // link, cold-open); if that selection targets the SAME video identity the
  // player was already showing, the existing no-op/reposition-seek path
  // (see `previousVodIdentityRef` below) is insufficient to recover a
  // hijacked iframe, so handleSelect instead bumps `remountToken` to force
  // `useVodPlayer` to fully reconstruct the player.
  const driftedRef = useRef(false);
  // Bumped by handleSelect's drift-recovery branch (directly, or via the
  // deferred effect below) — passed straight through to `VodPlayer`'s
  // `remountToken` prop, which `useVodPlayer` combines with video identity
  // to form its construction-effect key (see its doc comment). A no-op
  // remount trigger on its own; only forces a rebuild when combined with an
  // ENDED-observed drift.
  const [remountToken, setRemountToken] = useState(0);
  // Set by handleSelect when drift recovery targets a DIFFERENT match
  // sharing the current video identity (e.g. auto-advancing to the next
  // match in a shared-video playlist) — `react-router`'s `setSearchParams`
  // commits its navigation on a render separate from a plain `useState`
  // update fired in the same handler, so bumping `remountToken` directly
  // there would race and reconstruct using the STALE (pre-navigation)
  // match's `startSeconds`/`vodUrl`. Recording the TARGET id here and
  // bumping `remountToken` only once `selectedMatch` has actually
  // transitioned to it (the effect below, keyed on `selectedMatch`)
  // guarantees the reconstruction always reads the CORRECT match's props.
  // Reselecting the exact SAME match id needs no such deferral (nothing
  // about `selectedMatch` changes either way) — handleSelect bumps
  // `remountToken` immediately for that case instead.
  const forceRemountForIdRef = useRef<string | null>(null);

  const createNote = useCreateNote();
  const updateNote = useUpdateNote();
  const deleteNote = useDeleteNote();

  // An entire event can be recorded as ONE video with each match's stored
  // vodUrl carrying its own `?t=` offset into it — switching between two
  // such matches shares the same video IDENTITY, so `useVodPlayer`
  // intentionally does NOT remount the underlying player (see its docs) and
  // therefore never re-applies `startSeconds` on its own. Reposition the
  // live player manually whenever the identity is unchanged AND the
  // selection actually switched matches; a genuine identity change is
  // already handled by the remount applying the new match's `startSeconds`
  // at construction time.
  //
  // Retest fix-up #2 (root cause of "player resets to 0:00 on quick-tag
  // capture"): this effect is keyed on `selectedMatch` (needed to read its
  // `vodUrl`), but `selectedMatch` is a BRAND NEW object reference every
  // time `matches` refetches — including the invalidateQueries refetch that
  // follows the quick-tag capture's own PATCH — even when the actual
  // selection hasn't changed. Detecting "did the match actually switch" by
  // comparing `selectedMatchId` (a stable primitive, unaffected by refetch
  // object identity) against the id this effect last repositioned for is
  // what distinguishes a genuine match switch from an unrelated refetch —
  // the effect body still runs on every refetch, but only ever calls
  // `seek` when `selectedMatchId` itself changed.
  const previousVodIdentityRef = useRef<string | null>(null);
  const previousMatchIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedMatch?.vodUrl) {
      previousVodIdentityRef.current = null;
      previousMatchIdRef.current = selectedMatchId;
      return;
    }
    const detected = detectVodProvider(selectedMatch.vodUrl);
    const identityKey =
      detected.provider != null ? `${detected.provider}:${detected.videoId}` : null;
    const matchSwitched = selectedMatchId !== previousMatchIdRef.current;
    if (matchSwitched && identityKey != null && identityKey === previousVodIdentityRef.current) {
      playerSeekRef.current?.(resolveMatchStartSeconds(selectedMatch));
    }
    previousVodIdentityRef.current = identityKey;
    previousMatchIdRef.current = selectedMatchId;
  }, [selectedMatchId, selectedMatch]);

  // Consumes `forceRemountForIdRef` (see its doc comment above) once
  // `selectedMatch` has actually landed on the target — the deferred half
  // of the different-match drift-recovery branch.
  useEffect(() => {
    if (selectedMatch && forceRemountForIdRef.current === selectedMatch.id) {
      forceRemountForIdRef.current = null;
      setRemountToken((token) => token + 1);
    }
  }, [selectedMatch]);

  // Single-use reset for autoplayNextRef (see its declaration above).
  // Declared AFTER the VodPlayer/useVodPlayer usage in this component's
  // render (VodPlayer is mounted further down in the JSX below) so the
  // CHILD's construction effect — which reads autoplayOnConstruct via
  // closure-capture — always fires before this reset runs. React commits
  // child effects before parent effects on every render, so this ordering
  // holds regardless of textual position, but keeping it declared here
  // (after VodPlayer's own hook usage in the render this effect belongs
  // to) documents the invariant explicitly (RESEARCH.md Open Question 2).
  useEffect(() => {
    autoplayNextRef.current = false;
  }, [selectedMatch?.id]);

  // Every selection path (row click, quick-tag-triggered advance, deep
  // link, cold-open) routes through here, which is also the single place
  // that resolves drift recovery (see `driftedRef`'s doc comment above): if
  // the LAST ENDED event left the flag set and the target match shares the
  // SAME video identity the player was already showing (including
  // reselecting the exact same match), the normal no-op/reposition-seek
  // path can't recover a hijacked iframe, so a forced remount is requested
  // via `remountToken` instead.
  function handleSelect(id: string) {
    const wasDrifted = driftedRef.current;
    driftedRef.current = false;
    if (wasDrifted && selectedMatch) {
      const targetMatch = displayedMatches.find((m) => m.id === id);
      const currentIdentity = videoIdentityOf(selectedMatch);
      const targetIdentity = targetMatch ? videoIdentityOf(targetMatch) : null;
      if (currentIdentity != null && currentIdentity === targetIdentity) {
        if (id === selectedMatch.id) {
          // Reselecting the exact SAME match: nothing about vodUrl/
          // startSeconds needs to change either way, so it's safe (and
          // more responsive) to force the remount immediately rather than
          // deferring — `?match=` may not even change (see below), so no
          // downstream effect would ever fire for this case.
          setRemountToken((token) => token + 1);
        } else {
          // Advancing to a DIFFERENT match sharing this identity: defer to
          // the `forceRemountForIdRef` effect (see its doc comment) so the
          // reconstruction always reads the TARGET match's props, never a
          // stale pre-navigation render's.
          forceRemountForIdRef.current = id;
        }
      }
    }
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('match', id);
      return next;
    });
  }

  // Retest fix-up #1: called ONLY from handleEnded's two no-advance-target
  // branches (end of playlist / end of the library list). A plain pause()
  // issued while the player is already in the ENDED state does not cancel
  // Twitch's "Up Next" autoplay countdown — `playerPauseAtEndRef` (wired to
  // `useVodPlayer`'s `pauseAtEnd`) seeks back off the very end before
  // pausing instead, which reliably exits the ended state. If that
  // workaround itself couldn't be applied (Twitch's `getDuration()` missing
  // or unusable — `pauseAtEnd` returns `false`), fall back to forcing an
  // immediate paused rebuild of OUR video via the remountToken drift
  // mechanism: a freshly constructed embed has no post-roll overlay to
  // cancel, and `useVodPlayer` never autoplays a construction unless
  // `autoplayNextRef.current` is true (unrelated to this path).
  function preventEndOfListAutoplay() {
    const handled = playerPauseAtEndRef.current?.() ?? true;
    if (!handled) {
      setRemountToken((token) => token + 1);
    }
  }

  // Shared by `handleEnded` (real ENDED backstop) and `handleEndGuard`
  // (Twitch proactive end-guard, retest fix-up #11) — both observe the SAME
  // "this video is finished/about to finish" signal and must apply the
  // IDENTICAL advance-or-stop decision. Advances through `displayedMatches`
  // — the SAME list the left panel renders, so this is playlist order while
  // a playlist is active and the current filtered/sorted order in Library
  // view (LIST-04 originally playlist-only; Library now shares the
  // identical two-branch logic, since `displayedMatches` already resolves
  // to whichever list is visible). Also flags `driftedRef` unconditionally
  // — see its doc comment — so a subsequent reselect of a same-identity
  // video can recover from a hijacked iframe regardless of whether an
  // advance actually happened below.
  //   - same video identity as the current match -> just select the next
  //     match id; previousVodIdentityRef's reposition effect (above) seeks
  //     the ALREADY-PLAYING player to the new match's start time, no
  //     remount, no autoplay flag needed (documented MVP limitation:
  //     mid-video segments only advance at true video end).
  //   - different video identity -> flag autoplay FIRST, then select the
  //     next match id; the identity change remounts useVodPlayer, which
  //     reads the flag as autoplayOnConstruct.
  //   - NO next match (end of playlist or end of the library list, retest
  //     fix-up #10) -> stop playback via `stopPlayback` (see its doc
  //     comment for the `useEndPause` distinction). `driftedRef` is already
  //     flagged above regardless of an advance target as a second layer of
  //     protection: any subsequent reselection (including of the SAME
  //     match) forces a fresh player construction if the stop strategy
  //     somehow didn't win.
  function advanceOrStop(useEndPause: boolean) {
    driftedRef.current = true;
    if (!selectedMatch) {
      return;
    }
    const index = displayedMatches.findIndex((m) => m.id === selectedMatch.id);
    if (index === -1) {
      stopPlayback(useEndPause);
      return;
    }
    const nextMatch = displayedMatches[index + 1];
    if (!nextMatch) {
      stopPlayback(useEndPause);
      return;
    }
    const currentIdentity = videoIdentityOf(selectedMatch);
    const nextIdentity = videoIdentityOf(nextMatch);
    if (currentIdentity == null || currentIdentity !== nextIdentity) {
      autoplayNextRef.current = true;
    }
    handleSelect(nextMatch.id);
  }

  // No-advance-target stop strategy (retest fix-up #11): a real `ENDED`
  // event has ALREADY entered the ended state — Twitch's "Up Next" countdown
  // may already be armed by the time this fires — so it needs
  // `preventEndOfListAutoplay`'s seek-back-then-pause workaround
  // (`pauseAtEnd`, retest fix-up #1) to reliably exit that state. The
  // proactive guard (`handleEndGuard`) fires BEFORE the player ever reaches
  // the ended state, so a plain in-place pause is sufficient there — no seek
  // trick needed, since the "Up Next" overlay never gets a chance to arm.
  function stopPlayback(useEndPause: boolean) {
    if (useEndPause) {
      preventEndOfListAutoplay();
    } else {
      playerPauseRef.current?.();
    }
  }

  // Video-end auto-advance: fires when the live player reports ENDED
  // (backstop for both providers — see `useVodPlayer`'s `onEndGuard` doc
  // comment on why Twitch also gets the proactive `handleEndGuard` below).
  function handleEnded() {
    advanceOrStop(true);
  }

  // Twitch proactive end-guard trip (retest fix-up #11, wired to
  // `useVodPlayer`'s `onEndGuard` via `VodPlayer`) — fires ~1.5s BEFORE the
  // video actually reaches its end, while the player is still safely in a
  // non-ended state, eliminating the "Up Next" overlay window entirely
  // rather than reacting to it after the fact. Reuses the exact same
  // advance-or-stop decision as `handleEnded`. Never fires for YouTube (see
  // `useVodPlayer`'s doc comment).
  function handleEndGuard() {
    advanceOrStop(false);
  }

  // Authoritative "the browser blocked our auto-advance attempt" signal
  // (onAutoplayBlocked / PLAYBACK_BLOCKED, T-04-08) — surfaces the native
  // play-button fallback hint (Task 3) rather than leaving the user stuck
  // mid-transition. Reset alongside autoplayBlocked's other reset above
  // whenever the selected match changes.
  function handleAutoplayBlocked() {
    setAutoplayBlocked(true);
  }

  // Manual Prev/Next playback navigation (Task 3) — deliberately does NOT
  // touch autoplayNextRef: only handleEnded's cross-identity branch may
  // request autoplay. Manual navigation (a row click, Prev, or Next) must
  // never surprise-autoplay (RESEARCH.md anti-pattern list).
  function handlePrevMatch() {
    if (!playlistMatches || playlistMatchIndex <= 0) {
      return;
    }
    const prevMatch = playlistMatches[playlistMatchIndex - 1];
    if (prevMatch) {
      handleSelect(prevMatch.id);
    }
  }

  function handleNextMatch() {
    if (!playlistMatches || playlistMatchIndex === -1) {
      return;
    }
    const nextMatch = playlistMatches[playlistMatchIndex + 1];
    if (nextMatch) {
      handleSelect(nextMatch.id);
    }
  }

  // Sibling-param update (see `selectedPlaylistId` doc comment above) — the
  // current `?match=` selection is preserved as-is; if it isn't in the newly
  // selected playlist, `selectedMatch` resolves to null (T-01-04's existing
  // stale-id fallback) and the panel shows the placeholder rather than
  // throwing.
  function handleSelectPlaylist(id: string | null) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id != null) {
        next.set('playlist', id);
      } else {
        next.delete('playlist');
      }
      return next;
    });
  }

  async function handleCreatePlaylist(name: string) {
    try {
      const playlist = await createPlaylist.mutateAsync({ name });
      handleSelectPlaylist(playlist.id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        toast.error(t('vodManager.playlists.limitReached', { max: MAX_PLAYLISTS_PER_USER }));
      } else {
        console.error('Failed to create playlist', error);
      }
    }
  }

  // Reorder/remove arrays are computed from `playlistMatches` (the RESOLVED
  // present-only set, T-04-05's soft-orphan join) rather than the raw stored
  // matchIds — sending back the resolved ids prunes any soft-orphaned id
  // (deleted match, foreign id, stale cache) on save, per T-04-07's
  // mitigation. `updatePlaylist.isPending` is threaded into `VodMatchList`
  // as `reorderPending`, the race guard for rapid reorder clicks.
  async function handleMoveMatch(index: number, dir: 'up' | 'down') {
    if (!selectedPlaylist || !playlistMatches) {
      return;
    }
    const next = movePlaylistItem(
      playlistMatches.map((m) => m.id),
      index,
      dir,
    );
    try {
      await updatePlaylist.mutateAsync({ id: selectedPlaylist.id, input: { matchIds: next } });
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  async function handleRemoveFromPlaylist(matchId: string) {
    if (!selectedPlaylist || !playlistMatches) {
      return;
    }
    const next = playlistMatches.map((m) => m.id).filter((id) => id !== matchId);
    try {
      await updatePlaylist.mutateAsync({ id: selectedPlaylist.id, input: { matchIds: next } });
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  // Enters rename mode (Task: rename affordance) — seeds the draft fresh
  // from the CURRENT playlist name every time, so re-entering after a
  // previous cancel never carries over a stale draft.
  function handleStartRename() {
    if (!selectedPlaylist) {
      return;
    }
    setRenameDraft(selectedPlaylist.name);
    setRenaming(true);
  }

  // Reverts the draft and exits rename mode without mutating — Esc or the
  // explicit Cancel button.
  function handleCancelRename() {
    setRenameDraft(selectedPlaylist?.name ?? '');
    setRenaming(false);
  }

  // Enter or the explicit Save button. An unchanged/invalid draft is treated
  // as an implicit cancel (revert + close, no PATCH) rather than an error —
  // matches the pre-rename-mode "silent no-op" behavior. On failure the
  // draft is left AS TYPED (not reverted) and rename mode stays open so the
  // user can retry without re-typing.
  async function handleCommitRename() {
    if (!selectedPlaylist) {
      return;
    }
    const trimmed = renameDraft.trim();
    if (trimmed.length < 1 || trimmed.length > 40 || trimmed === selectedPlaylist.name) {
      setRenameDraft(selectedPlaylist.name);
      setRenaming(false);
      return;
    }
    try {
      await updatePlaylist.mutateAsync({ id: selectedPlaylist.id, input: { name: trimmed } });
      setRenaming(false);
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  function handleRenameKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleCommitRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCancelRename();
    }
  }

  // Deleting a playlist never touches its member matches — only the
  // `playlists/{uid}/{playlistId}` node is removed. If the deleted playlist
  // was the active selection, fall back to Library (never leave `?playlist=`
  // pointing at a now-nonexistent id).
  async function handleConfirmDeletePlaylist() {
    if (!selectedPlaylist) {
      return;
    }
    try {
      await deletePlaylist.mutateAsync(selectedPlaylist.id);
      handleSelectPlaylist(null);
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    } finally {
      setConfirmingDeletePlaylist(false);
    }
  }

  function handleSeek(seconds: number) {
    playerSeekRef.current?.(seconds);
  }

  /** A notes-list click: seek, then bring the player back on screen if the list scrolled it away. */
  function handleSeekFromList(seconds: number) {
    handleSeek(seconds);
    revealElement(playerBoxRef.current);
  }

  // D-01: opens the composer with `selectedMatch` preloaded as a source
  // (`?source={matchId}`, read by `ReviewComposerPage`) — Continue when an
  // open draft exists for this client, Start (mint a fresh review) otherwise.
  async function handleStartOrContinueReview() {
    if (!clientId || !selectedMatch) {
      return;
    }
    const sourceParam = `?source=${encodeURIComponent(selectedMatch.id)}`;
    if (openDraftReview) {
      navigate(`/coach/${clientId}/reviews/${openDraftReview.reviewId}${sourceParam}`);
      return;
    }
    try {
      const created = await createReview.mutateAsync();
      navigate(`/coach/${clientId}/reviews/${created.reviewId}${sourceParam}`);
    } catch {
      toast.error(t('vodManager.review.startError'));
    }
  }

  // Create-note mutation wrapper (Phase 8): the composer's single new note
  // goes through the dedicated `POST /api/matches/:id/notes` endpoint —
  // never the full-match PATCH — so a note add can never stomp a concurrent
  // match-fact edit (or vice versa). The server owns id assignment and the
  // read normalizer owns ordering; nothing is built or sorted client-side.
  async function handleCreateNote(input: VodTimestampInput) {
    if (!selectedMatch) {
      return;
    }
    try {
      await createNote.mutateAsync({ matchId: selectedMatch.id, input });
      toast.success(t('shared.vod.saved'));
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  // Row-edit mutation wrapper: a committed `{ seconds, note, tags? }` goes
  // to `PATCH /api/matches/:id/notes/:noteId` addressed by the note's
  // stable id — never a rebuilt full array, never a full-match PATCH.
  async function handleCommitNoteEdit(id: string, next: VodTimestampInput) {
    if (!selectedMatch) {
      return;
    }
    try {
      await updateNote.mutateAsync({ matchId: selectedMatch.id, noteId: id, input: next });
      toast.success(t('shared.vod.saved'));
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  // Row-delete mutation wrapper: `DELETE /api/matches/:id/notes/:noteId`.
  async function handleDeleteNote(id: string) {
    if (!selectedMatch) {
      return;
    }
    try {
      await deleteNote.mutateAsync({ matchId: selectedMatch.id, noteId: id });
      toast.success(t('shared.vod.saved'));
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  // Tag-change mutation wrapper (TAG-02): the note endpoints take a
  // full-note body, so the target's current `seconds`/`note` are carried
  // through unchanged with the next tag list. The `tags` key is omitted
  // entirely when the list empties so RTDB drops it (the established
  // omit-to-clear convention).
  async function handleUpdateNoteTags(id: string, tags: string[]) {
    if (!selectedMatch) {
      return;
    }
    const target = (selectedMatch.vodTimestamps ?? []).find((stamp) => stamp.id === id);
    if (!target) {
      return;
    }
    try {
      await updateNote.mutateAsync({
        matchId: selectedMatch.id,
        noteId: id,
        input: {
          seconds: target.seconds,
          note: target.note,
          ...(tags.length > 0 ? { tags } : {}),
        },
      });
      toast.success(t('shared.vod.saved'));
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  function handleQuickTagsChange(next: string[]) {
    setQuickTags(next);
    persistQuickTags(next);
  }

  // Quick-tag capture: one click on a QuickTagPanel button instantly saves
  // a pre-tagged, empty-text note at the current playback time via the
  // dedicated create-note endpoint — the shared MAX_TIMESTAMPS cap (also
  // enforced by NoteComposer) is checked here, not inside QuickTagPanel.
  // The just-captured note then drops into inline edit mode
  // (setEditingNoteId, keyed by the server-assigned id the create resolves
  // with) so the user can optionally type text: Enter commits, Esc keeps
  // the already-saved note.
  //
  // Retest fix-up #2: capture also PAUSES the live player at the just-read
  // `seconds` position — never a seek, just a freeze-in-place — so the
  // captured frame stays visible while the user types the note text. Fired
  // synchronously, before the async PATCH, so it feels instant regardless
  // of network latency. Never touches `selectedMatch.vodTimestamps` update
  // ordering above the reposition-effect fix (see `previousMatchIdRef`'s
  // doc comment) — that fix is what stops the invalidateQueries refetch
  // this PATCH triggers from seeking the player back to its start time.
  //
  // Retest fix-up #5 (same-timecode = same note): if a note ALREADY exists
  // at exactly this second (e.g. two quick-tag captures on the same paused
  // frame), the tag is added to THAT existing note (deduped, capped at
  // `MAX_NOTE_TAGS`) via update-by-id and that row drops into edit mode —
  // never a second duplicate row at the identical timestamp. The
  // `MAX_TIMESTAMPS` cap only applies to the "create a new row" path;
  // adding a tag to an existing row never counts against it.
  async function handleQuickTag(tagSlug: string) {
    if (!selectedMatch) {
      return;
    }
    const existing = selectedMatch.vodTimestamps ?? [];
    const seconds = getCurrentTimeRef.current?.() ?? 0;
    playerPauseRef.current?.();

    // The same-second DECISION stays client-side for the owner path (locked
    // — only the dispatch target changed): find an existing note at this
    // exact playback second, then dispatch update-by-id or create.
    const existingAtSecond = existing.find((stamp) => stamp.seconds === seconds);
    if (existingAtSecond) {
      const nextTags = addTagToList(existingAtSecond.tags ?? [], tagSlug, MAX_NOTE_TAGS);
      handleUpdateNoteTags(existingAtSecond.id, nextTags);
      setEditingNoteId(existingAtSecond.id);
      return;
    }

    if (existing.length >= MAX_TIMESTAMPS) {
      toast.error(t('shared.vod.timestampLimit', { max: MAX_TIMESTAMPS }));
      return;
    }
    // FUNNEL-01: this branch is the one genuine note CREATION path through
    // quick-tag capture — the sibling branch above adds a tag to an EXISTING
    // note and must never fire this (RESEARCH.md Pitfall 3). Fired before
    // the create resolves, mirroring NoteComposer's dispatch-time event.
    // Phase 29 (RTEN-04): suppressed for a research/pending/errored
    // workspace (fail-closed) — the note is still created either way.
    if (!isResearchWorkspace && !isResearchPending && !isResearchError) {
      logProductEvent('vod_note_created');
    }
    try {
      const created = await createNote.mutateAsync({
        matchId: selectedMatch.id,
        input: { seconds, note: '', tags: [tagSlug] },
      });
      toast.success(t('shared.vod.saved'));
      // The server-assigned id arrives with the create response — the
      // freshly-captured row opens in edit mode once the invalidated
      // matches query renders it.
      setEditingNoteId(created.id);
    } catch {
      toast.error(t('shared.vod.saveFailed'));
    }
  }

  // Player compact/fill toggle (Task 3) — a pure className swap on the
  // wrapper below; never threaded into useVodPlayer, so the player never
  // remounts and playback continues uninterrupted.
  function handleTogglePlayerSize() {
    const next: VodPlayerSize = playerSize === 'compact' ? 'fill' : 'compact';
    setPlayerSize(next);
    persistPlayerSize(next);
  }

  // Left-rail collapse toggle — mirrors handleTogglePlayerSize exactly.
  function handleToggleSidebar() {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    persistSidebarCollapsed(next);
  }

  // The notes (from the FULL, normalizer-sorted `selectedMatch.vodTimestamps`
  // array) currently visible under `noteTagFilter` (retest fix-up #12) —
  // the SAME `filterTimestampIndices` helper `TimestampList` uses for its
  // own row visibility, so Prev/Next TIMESTAMP navigation below and the
  // rendered rows always agree on what's "visible". Mapped to the note
  // entries themselves so navigation is id-addressed end-to-end.
  const visibleTimestamps = useMemo(() => {
    const notes = selectedMatch?.vodTimestamps ?? [];
    const tagIndices = filterTimestampIndices(notes, noteTagFilter);
    const contributorIndexSet = new Set(filterContributorIndices(notes, contributorFilter));
    return tagIndices.filter((i) => contributorIndexSet.has(i)).map((i) => notes[i]!);
  }, [selectedMatch, noteTagFilter, contributorFilter]);

  // Prev/Next TIMESTAMP jump — distinct from the playlist Prev/Next added
  // in 04-04. Moves the id-keyed `selectedNoteId` through the same
  // time-sorted note order TimestampList renders, restricted to
  // `visibleTimestamps` (retest fix-up #12: filtered-out notes are skipped
  // entirely) — clamped at the boundaries of the VISIBLE set; if nothing is
  // selected yet (or the current selection isn't itself visible), Prev
  // jumps to the last visible note and Next jumps to the first. The cursor
  // position is resolved by finding the selected ID fresh each press, so a
  // concurrent reorder can never advance from a stale position (Pitfall 3).
  function handlePrevTimestamp() {
    if (visibleTimestamps.length === 0) {
      return;
    }
    const posInVisible =
      selectedNoteId == null
        ? -1
        : visibleTimestamps.findIndex((stamp) => stamp.id === selectedNoteId);
    const nextPos =
      posInVisible === -1 ? visibleTimestamps.length - 1 : Math.max(0, posInVisible - 1);
    const target = visibleTimestamps[nextPos]!;
    handleSeek(target.seconds);
    setSelectedNoteId(target.id);
  }

  function handleNextTimestamp() {
    if (visibleTimestamps.length === 0) {
      return;
    }
    const posInVisible =
      selectedNoteId == null
        ? -1
        : visibleTimestamps.findIndex((stamp) => stamp.id === selectedNoteId);
    const nextPos =
      posInVisible === -1 ? 0 : Math.min(visibleTimestamps.length - 1, posInVisible + 1);
    const target = visibleTimestamps[nextPos]!;
    handleSeek(target.seconds);
    setSelectedNoteId(target.id);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t('vodManager.title')}</h1>
        <div className="flex items-center gap-2">
          {/* requireVod guarantees a non-blank vodUrl, so the new match
              always qualifies for `vodMatches` (m.vodUrl != null) once
              useCreateMatch's existing matchesQueryKey invalidation runs —
              no extra invalidation wiring needed here. */}
          <AddMatchForm
            requireVod
            fighterSprites={fighterSprites}
            triggerSize="sm"
            disabledReason={t('vodManager.fighterSetup.disabledReason')}
          />
          {/* D-05/D5: VOD shares are a non-parity capability — the coaching
              surface renders no button here at all (not a disabled control,
              not an "unavailable" chip), so manual "+ Add match" reads as
              the only path. */}
          {activeMode !== 'coaching' && (
            <Button type="button" variant="outline" size="sm" onClick={() => setMySharesOpen(true)}>
              <Link2 className="size-4" />
              {t('vodManager.shares.mySharesButton')}
            </Button>
          )}
          {/* D-01: the VOD Manager's one prominent Start/Continue review
              entry point — opens the composer with the currently-selected
              VOD preloaded as a source. */}
          {activeMode === 'coaching' && clientId && (
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={!selectedMatch?.vodUrl || createReview.isPending}
              onClick={handleStartOrContinueReview}
            >
              <FileText className="size-4" />
              {openDraftReview
                ? t('vodManager.review.continueButton')
                : t('vodManager.review.startButton')}
            </Button>
          )}
        </div>
      </div>
      {activeMode !== 'coaching' && (
        <MySharesDialog open={mySharesOpen} onOpenChange={setMySharesOpen} />
      )}

      {!fightersLoading && fighterSprites.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <p className="font-medium">{t('vodManager.fighterSetup.title')}</p>
              <p className="text-sm text-muted-foreground">{t('vodManager.fighterSetup.body')}</p>
            </div>
            <Button type="button" onClick={() => navigate(fighterSetupHref)}>
              {t('vodManager.fighterSetup.cta')}
            </Button>
          </CardContent>
        </Card>
      )}

      {!isLoading && vodMatches.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('vodManager.emptyState')}</p>
      ) : (
        <div
          data-testid="vod-layout-grid"
          className={cn(
            'grid gap-4',
            sidebarCollapsed ? 'md:grid-cols-[auto_1fr]' : 'md:grid-cols-[360px_1fr]',
          )}
        >
          <div data-testid="vod-sidebar" className="flex flex-col gap-3">
            {/* The collapse toggle renders at EVERY breakpoint, unconditionally.
                Collapsing REMOVES the rail panel from the DOM (not a CSS hide),
                so hiding this affordance below a breakpoint would strand a
                tester who collapsed on desktop and then opened the page on a
                phone with no way to get the list back. The stacked (< md)
                layout is therefore unchanged in the default expanded state. */}
            <div
              className={cn(
                'flex items-center gap-2',
                sidebarCollapsed ? 'justify-start' : 'justify-end',
              )}
            >
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={handleToggleSidebar}
                aria-expanded={!sidebarCollapsed}
                aria-controls="vod-sidebar-panel"
                aria-label={
                  sidebarCollapsed
                    ? t('vodManager.sidebar.expandAria')
                    : t('vodManager.sidebar.collapseAria')
                }
              >
                {sidebarCollapsed ? <ChevronRight /> : <ChevronLeft />}
              </Button>
              {sidebarCollapsed && activeFilterCount > 0 && (
                <span
                  data-testid="vod-sidebar-filter-count"
                  className="text-xs text-muted-foreground"
                >
                  {t('vodManager.sidebar.activeFilters', { count: activeFilterCount })}
                </span>
              )}
            </div>
            {!sidebarCollapsed && (
              <div
                id="vod-sidebar-panel"
                data-testid="vod-sidebar-panel"
                className="flex flex-col gap-3"
              >
                <PlaylistSelector
                  playlists={playlists}
                  selectedPlaylistId={selectedPlaylistId}
                  onSelect={handleSelectPlaylist}
                  onCreate={handleCreatePlaylist}
                  creating={createPlaylist.isPending}
                />
                {selectedPlaylist && (
                  <div className="flex items-center gap-2">
                    {/* Rename affordance (Task: rename UX): a clear read-only
                        row with an explicit Rename trigger by default; entering
                        rename mode swaps in a labeled Input + Save/Cancel pair
                        rather than a permanently-open, unlabeled input (D-
                        fixed-up from the original always-editable field, which
                        read as an unexplained bare box). */}
                    {renaming ? (
                      <>
                        <Input
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={handleRenameKeyDown}
                          placeholder={t('vodManager.playlists.renamePlaceholder')}
                          aria-label={t('vodManager.playlists.renamePlaceholder')}
                          maxLength={40}
                          className="flex-1"
                          autoFocus
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          aria-label={t('vodManager.playlists.saveRenameAria')}
                          // Prevents the Input's onBlur-adjacent focus loss from
                          // stealing the click before onClick fires — mousedown
                          // on this button would otherwise blur the input first.
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={handleCommitRename}
                        >
                          <Check />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          aria-label={t('vodManager.playlists.cancelRenameAria')}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={handleCancelRename}
                        >
                          <X />
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className="flex-1 truncate text-sm font-medium">
                          {selectedPlaylist.name}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={t('vodManager.playlists.rename')}
                          onClick={handleStartRename}
                        >
                          <Pencil />
                          {t('vodManager.playlists.rename')}
                        </Button>
                      </>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={t('vodManager.playlists.delete')}
                      onClick={() => setConfirmingDeletePlaylist(true)}
                    >
                      <Trash2 />
                      {t('vodManager.playlists.delete')}
                    </Button>
                    <AlertDialog
                      open={confirmingDeletePlaylist}
                      onOpenChange={setConfirmingDeletePlaylist}
                    >
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            {t('vodManager.playlists.deleteConfirmTitle')}
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            {t('common.cannotBeUndone')}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                          <AlertDialogAction onClick={handleConfirmDeletePlaylist}>
                            {t('common.delete')}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                )}
                <VodMatchList
                  matches={displayedMatches}
                  filters={filters}
                  filterOptions={filterOptions}
                  onFiltersChange={setFilters}
                  sort={sort}
                  onSortChange={setExplicitSort}
                  selectedId={selectedMatchId}
                  onSelect={handleSelect}
                  isPlaylistView={selectedPlaylist != null}
                  onMoveMatch={handleMoveMatch}
                  onRemoveFromPlaylist={handleRemoveFromPlaylist}
                  reorderPending={updatePlaylist.isPending}
                />
              </div>
            )}
          </div>

          <div
            className={cn(
              'flex flex-col gap-4',
              // Compact-mode desktop "combination rail": on lg+ viewports
              // ONLY while compact, the detail panel becomes a two-item
              // grid — the primary column (player, autoplay notice,
              // controls, details card, all in normal flow inside ONE flex
              // wrapper) on the left, and the quick-tags/notes rail on the
              // right. Fill mode and small screens ALWAYS stay the plain
              // stacked flex-col above (unaffected by these `lg:` classes,
              // which never apply outside compact). Because the primary
              // column is a single unconditional wrapper rather than
              // several individually-placed grid items, a tall rail can
              // only make the row track tall — it can no longer inflate
              // the space between the player, the controls and the
              // details card below them, so the details card always sits
              // one gap under the player regardless of rail height. The
              // wrapper renders in every state (VOD, no-VOD, compact,
              // fill), so the compact/fill toggle remains a pure
              // className swap and the VodPlayer element's position in
              // the tree never changes — it is never remounted.
              playerSize === 'compact' &&
                'lg:grid lg:grid-cols-[2fr_minmax(320px,1fr)] lg:items-start lg:gap-6',
            )}
          >
            <div
              data-testid="vod-primary-column"
              className={cn(
                'flex min-w-0 flex-col gap-4',
                playerSize === 'compact' && 'lg:col-start-1 lg:row-start-1',
              )}
            >
              {selectedMatch?.vodUrl != null ? (
                <>
                  {/* Compact/fill size toggle (Task 3) is a PURE className
                      swap on this wrapper — the VodPlayer element stays at
                      exactly one unconditional JSX position below, never
                      remounted, never given a size-dependent key, and
                      playerSize is never threaded into useVodPlayer's
                      options/identity. Compact's own cap is bumped (720px,
                      was 560px) below `lg`, and removed entirely at `lg`
                      where the grid column (`2fr`) governs width instead —
                      letting compact run noticeably larger on desktop. */}
                  <div
                    ref={playerBoxRef}
                    className={cn(
                      'relative scroll-mt-4',
                      playerSize === 'compact' &&
                        'mx-auto w-full md:max-w-[720px] lg:mx-0 lg:max-w-none',
                    )}
                  >
                    <VodPlayer
                      vodUrl={selectedMatch.vodUrl}
                      startSeconds={resolveMatchStartSeconds(selectedMatch)}
                      seekRef={playerSeekRef}
                      pauseRef={playerPauseRef}
                      pauseAtEndRef={playerPauseAtEndRef}
                      getCurrentTimeRef={getCurrentTimeRef}
                      onEnded={handleEnded}
                      onEndGuard={handleEndGuard}
                      onAutoplayBlocked={handleAutoplayBlocked}
                      autoplayOnConstructRef={autoplayNextRef}
                      remountToken={remountToken}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      className="absolute top-2 right-2 z-10"
                      aria-label={
                        playerSize === 'compact'
                          ? t('vodManager.player.fillAria')
                          : t('vodManager.player.compactAria')
                      }
                      onClick={handleTogglePlayerSize}
                    >
                      {playerSize === 'compact' ? <Maximize2 /> : <Minimize2 />}
                    </Button>
                  </div>
                  {autoplayBlocked && (
                    <p className="text-sm text-muted-foreground">
                      {t('vodManager.playback.autoplayBlocked')}
                    </p>
                  )}
                  {/* Playback controls (LIST-04 playlist Prev/Next + Task 3
                      timestamp Prev/Next), grouped together below the player.
                      Playlist Prev/Next only renders while a playlist is
                      active; clicking it never sets autoplayNextRef (manual
                      navigation must never surprise-autoplay). Timestamp
                      Prev/Next always renders (disabled with zero notes) —
                      playlist-agnostic, works in Library view too. */}
                  <div className="flex flex-wrap items-center justify-center gap-4">
                    {selectedPlaylist && playlistMatches && playlistMatches.length > 0 && (
                      <div className="flex items-center gap-3">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          aria-label={t('vodManager.playback.prev')}
                          disabled={playlistMatchIndex <= 0}
                          onClick={handlePrevMatch}
                        >
                          <SkipBack />
                        </Button>
                        <span className="text-sm text-muted-foreground">
                          {t('vodManager.playback.position', {
                            current: playlistMatchIndex + 1,
                            total: playlistMatches.length,
                          })}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          aria-label={t('vodManager.playback.next')}
                          disabled={
                            playlistMatchIndex === -1 ||
                            playlistMatchIndex >= playlistMatches.length - 1
                          }
                          onClick={handleNextMatch}
                        >
                          <SkipForward />
                        </Button>
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label={t('vodManager.capture.prevTimestamp')}
                        disabled={visibleTimestamps.length === 0}
                        onClick={handlePrevTimestamp}
                      >
                        <ChevronLeft />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label={t('vodManager.capture.nextTimestamp')}
                        disabled={visibleTimestamps.length === 0}
                        onClick={handleNextTimestamp}
                      >
                        <ChevronRight />
                      </Button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="aspect-video rounded-lg border bg-muted flex items-center justify-center text-sm text-muted-foreground">
                  {t('vodManager.playerPlaceholder')}
                </div>
              )}

              {selectedMatch && (
                <div data-testid="vod-match-meta">
                  {/* 30.2 gap-closure BLOCKER 2: the VOD half only — a
                      stage-only-enriched match must render no VOD badge
                      here, and a both-enriched one must link to the VOD
                      observation's page, not the stage observation's. */}
                  <LiquipediaAttributionBadge
                    attribution={enrichmentAttribution[selectedMatch.id]?.vod}
                    variant="vod"
                  />
                  <SelectedMatchMeta
                    match={selectedMatch}
                    fighterSprites={fighterSprites}
                    getCurrentTimeRef={getCurrentTimeRef}
                    tagVocabulary={tagVocabulary}
                    playlists={playlists}
                    onOpenMyShares={() => setMySharesOpen(true)}
                    // Phase 30.3 Gate 5: same witness map this page already
                    // reads for the VOD badge above — each half reads only
                    // its own field, same BLOCKER-2 discipline.
                    characterEvidence={enrichmentAttribution[selectedMatch.id]?.characters}
                    stockEvidence={enrichmentAttribution[selectedMatch.id]?.stocks}
                  />
                </div>
              )}
            </div>

            {/* Right rail (lg+ compact only): quick tags and notes share
                ONE flex column. With the primary column now a single
                normal-flow wrapper (see the panel comment above), the
                rail occupies exactly one row track instead of spanning
                the primary column's internal rows — a rail taller than
                the primary column just makes that one row tall, and can
                no longer inject space between the primary column's own
                children. Notes (`lg:flex-1 lg:min-h-0`) fill exactly the
                space quick tags don't use, with no gap either way. */}
            {selectedMatch?.vodUrl != null && (
              <div
                data-testid="vod-rail"
                className={cn(
                  // Coach feedback 2026-12: the rail used to stretch to its
                  // own content, so a long notes list grew the PAGE and the
                  // coach scrolled the whole page to reach a note. It now
                  // sticks beside the player, capped at the viewport, so the
                  // notes list below scrolls on its own with the wheel.
                  playerSize === 'compact' &&
                    'lg:sticky lg:top-4 lg:col-start-2 lg:row-start-1 lg:flex lg:max-h-[calc(100svh-2rem)] lg:flex-col lg:gap-4 lg:self-start',
                )}
              >
                {/* Quick tags panel (Task 2) — directly below the player
                    in the stacked layout; the TOP of the right rail in
                    the compact+lg combination-rail layout. */}
                <div
                  data-testid="vod-quicktag-rail"
                  className={cn(playerSize === 'compact' && 'lg:shrink-0')}
                >
                  <QuickTagPanel
                    quickTags={quickTags}
                    onQuickTag={handleQuickTag}
                    onQuickTagsChange={handleQuickTagsChange}
                    tagVocabulary={tagVocabulary}
                  />
                </div>
                {/* Notes (fix-up #7): fills whatever height remains below
                    quick tags in compact+lg (`lg:flex-1 lg:min-h-0`),
                    scrolling internally once its content overflows
                    rather than growing the page — `TimestampList`'s own
                    sticky composer (fix-up #6) stays pinned to the top
                    of THIS scrolling container as the note rows below it
                    scroll. */}
                <div
                  data-testid="vod-timestamp-rail"
                  className={cn(
                    // Stacked layouts (mobile, fill mode) cap the list too,
                    // so it scrolls in place instead of growing the page.
                    'max-h-[70svh] overflow-y-auto',
                    playerSize === 'compact' && 'lg:max-h-none lg:min-h-0 lg:flex-1',
                  )}
                >
                  <TimestampList
                    timestamps={selectedMatch.vodTimestamps ?? []}
                    selectedNoteId={selectedNoteId}
                    onSelect={setSelectedNoteId}
                    onSeek={handleSeekFromList}
                    getCurrentTimeRef={getCurrentTimeRef}
                    onCreateNote={handleCreateNote}
                    onCommitEdit={handleCommitNoteEdit}
                    onDelete={handleDeleteNote}
                    onUpdateTags={handleUpdateNoteTags}
                    tagVocabulary={tagVocabulary}
                    editingNoteId={editingNoteId}
                    onEditingNoteIdChange={setEditingNoteId}
                    noteTagFilter={noteTagFilter}
                    onNoteTagFilterChange={setNoteTagFilter}
                    contributorFilter={contributorFilter}
                    onContributorFilterChange={setContributorFilter}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {hasAnyEnrichmentAttribution && <LiquipediaLicenseNote />}
    </div>
  );
}
