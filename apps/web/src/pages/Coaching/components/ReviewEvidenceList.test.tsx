import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReviewSection, VodTimestamp } from '@smash-tracker/shared';
import { ReviewEvidenceList } from './ReviewEvidenceList';

function makeTimestamp(overrides: Partial<VodTimestamp> = {}): VodTimestamp {
  return { id: 't1', seconds: 42, note: 'missed ledgetrap', ...overrides } as VodTimestamp;
}

function makeSection(overrides: Partial<ReviewSection> = {}): ReviewSection {
  return { id: 'summary', kind: 'summary', hidden: false, title: null, body: '', ...overrides };
}

describe('ReviewEvidenceList', () => {
  it('renders each note as an evidence row with its timestamp and text', () => {
    render(
      <ReviewEvidenceList
        timestamps={[makeTimestamp()]}
        sourceMatchId="m1"
        sections={[]}
        getCurrentTimeRef={{ current: null }}
        onCite={vi.fn()}
      />,
    );

    expect(screen.getByText('missed ledgetrap')).toBeInTheDocument();
    expect(screen.getByText('0:42')).toBeInTheDocument();
  });

  it('shows the empty state when there are no timestamps', () => {
    render(
      <ReviewEvidenceList
        timestamps={[]}
        sourceMatchId="m1"
        sections={[]}
        getCurrentTimeRef={{ current: null }}
        onCite={vi.fn()}
      />,
    );

    expect(screen.getByText('No timestamped notes on this source yet.')).toBeInTheDocument();
  });

  it('Cite fires onCite with a snapshot token built from the note current seconds/text', async () => {
    const user = userEvent.setup();
    const onCite = vi.fn();
    render(
      <ReviewEvidenceList
        timestamps={[makeTimestamp({ seconds: 90, note: 'panic airdodge' })]}
        sourceMatchId="m1"
        sections={[]}
        getCurrentTimeRef={{ current: null }}
        onCite={onCite}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Cite' }));

    expect(onCite).toHaveBeenCalledWith({
      sourceVodRef: 'm1',
      seconds: 90,
      label: 'panic airdodge',
    });
  });

  it('⏱ Cite current moment fires onCite with the live playback position and an empty label', async () => {
    const user = userEvent.setup();
    const onCite = vi.fn();
    render(
      <ReviewEvidenceList
        timestamps={[]}
        sourceMatchId="m1"
        sections={[]}
        getCurrentTimeRef={{ current: () => 222 }}
        onCite={onCite}
      />,
    );

    await user.click(screen.getByRole('button', { name: '⏱ Cite current moment' }));

    expect(onCite).toHaveBeenCalledWith({ sourceVodRef: 'm1', seconds: 222, label: '' });
  });

  it('disables Cite actions when no source is selected', () => {
    render(
      <ReviewEvidenceList
        timestamps={[makeTimestamp()]}
        sourceMatchId={null}
        sections={[]}
        getCurrentTimeRef={{ current: null }}
        onCite={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Cite' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '⏱ Cite current moment' })).toBeDisabled();
  });

  it('shows an already-cited indicator when a section body carries a matching citation token', () => {
    render(
      <ReviewEvidenceList
        timestamps={[makeTimestamp({ seconds: 42, note: 'missed ledgetrap' })]}
        sourceMatchId="m1"
        sections={[
          makeSection({
            body: 'Look here {{cite:matchId=m1;seconds=42;label=missed%20ledgetrap}} again',
          }),
        ]}
        getCurrentTimeRef={{ current: null }}
        onCite={vi.fn()}
      />,
    );

    expect(screen.getByText('cited')).toBeInTheDocument();
  });

  it('does not show a cited indicator for a note that has not been cited yet', () => {
    render(
      <ReviewEvidenceList
        timestamps={[makeTimestamp({ seconds: 42 })]}
        sourceMatchId="m1"
        sections={[makeSection({ body: 'no citations here' })]}
        getCurrentTimeRef={{ current: null }}
        onCite={vi.fn()}
      />,
    );

    expect(screen.queryByText('cited')).not.toBeInTheDocument();
  });

  describe('260731-b1: expandable notes + shortened cite label', () => {
    const LONG_NOTE =
      'This is a very long timestamped note describing exactly what went wrong on that punish attempt and how to fix it next time';

    it('a note row is collapsed by default and expands/collapses on activation, reflected via aria-expanded', async () => {
      const user = userEvent.setup();
      render(
        <ReviewEvidenceList
          timestamps={[makeTimestamp({ note: LONG_NOTE })]}
          sourceMatchId="m1"
          sections={[]}
          getCurrentTimeRef={{ current: null }}
          onCite={vi.fn()}
        />,
      );

      const toggle = screen.getByRole('button', { name: 'Show full note' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      await user.click(toggle);
      expect(screen.getByRole('button', { name: 'Collapse note' })).toHaveAttribute(
        'aria-expanded',
        'true',
      );

      await user.click(screen.getByRole('button', { name: 'Collapse note' }));
      expect(screen.getByRole('button', { name: 'Show full note' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });

    it('expanding one row leaves the other rows collapsed', async () => {
      const user = userEvent.setup();
      render(
        <ReviewEvidenceList
          timestamps={[
            makeTimestamp({ id: 't1', note: 'first note' }),
            makeTimestamp({ id: 't2', note: 'second note' }),
          ]}
          sourceMatchId="m1"
          sections={[]}
          getCurrentTimeRef={{ current: null }}
          onCite={vi.fn()}
        />,
      );

      const toggles = screen.getAllByRole('button', { name: 'Show full note' });
      expect(toggles).toHaveLength(2);
      await user.click(toggles[0]!);

      const afterToggle = screen.getAllByRole('button', { name: /note$/ });
      expect(afterToggle.find((el) => el.textContent === 'first note')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(screen.getByRole('button', { name: 'Show full note' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });

    it('Cite fires onCite with the SHORTENED label for a long note, not the full note text', async () => {
      const user = userEvent.setup();
      const onCite = vi.fn();
      render(
        <ReviewEvidenceList
          timestamps={[makeTimestamp({ seconds: 90, note: LONG_NOTE })]}
          sourceMatchId="m1"
          sections={[]}
          getCurrentTimeRef={{ current: null }}
          onCite={onCite}
        />,
      );

      await user.click(screen.getByRole('button', { name: 'Cite' }));

      const call = onCite.mock.calls[0]![0] as {
        sourceVodRef: string;
        seconds: number;
        label: string;
      };
      expect(call.sourceVodRef).toBe('m1');
      expect(call.seconds).toBe(90);
      expect(call.label).not.toBe(LONG_NOTE);
      expect(call.label.length).toBeLessThanOrEqual(41);
      expect(call.label.endsWith('…')).toBe(true);
    });
  });

  // Coach feedback 2026-12: "be able to click the timestamps while doing the
  // review".
  it('a timestamp seeks the player to that note when onSeek is wired, and never cites', async () => {
    const user = userEvent.setup();
    const onSeek = vi.fn();
    const onCite = vi.fn();
    render(
      <ReviewEvidenceList
        timestamps={[makeTimestamp({ seconds: 323, note: 'drift mixup' })]}
        sourceMatchId="m1"
        sections={[]}
        getCurrentTimeRef={{ current: null }}
        onCite={onCite}
        onSeek={onSeek}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Jump to 5:23' }));

    expect(onSeek).toHaveBeenCalledWith(323);
    expect(onCite).not.toHaveBeenCalled();
  });

  it('a timestamp stays plain text when no onSeek is wired', () => {
    render(
      <ReviewEvidenceList
        timestamps={[makeTimestamp({ seconds: 323 })]}
        sourceMatchId="m1"
        sections={[]}
        getCurrentTimeRef={{ current: null }}
        onCite={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Jump to 5:23' })).not.toBeInTheDocument();
    expect(screen.getByText('5:23')).toBeInTheDocument();
  });
});
