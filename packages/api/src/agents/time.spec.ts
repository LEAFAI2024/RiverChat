import { fingerprintAdditionalInstructions, setTurnTime, turnTimeContext } from './time';

describe('turn time', () => {
  const instant = Date.parse('2024-01-15T18:30:00Z');

  it('uses the server instant and a validated timezone', () => {
    expect(turnTimeContext(instant, 'America/New_York')).toContain('2024-01-15 13:30:00 GMT-05:00');
    expect(turnTimeContext(instant, 'Asia/Singapore')).toContain('2024-01-16 02:30:00');
  });

  it.each([undefined, '', 'Mars/Olympus', '+08:00'])('reports unknown zone for %s', (zone) => {
    expect(turnTimeContext(instant, zone)).toBe(
      "Server turn start: 2024-01-15T18:30:00.000Z. User timezone: unknown; the user's local date and time cannot be determined.",
    );
  });

  it('replaces an earlier snapshot instead of accumulating it', () => {
    const agent = { additional_instructions: 'existing' };
    agent.additional_instructions = setTurnTime(agent, turnTimeContext(instant, 'UTC'));
    const current = setTurnTime(agent, turnTimeContext(instant + 1000, 'UTC'));
    expect(current).not.toContain('18:30:00.000Z');
    expect(current).toContain('18:30:01.000Z');
    expect(current.match(/\[server-turn-time\]/g)).toHaveLength(1);
  });

  it('preserves user instructions even if they contain the server block delimiters', () => {
    const supplied = '[server-turn-time]\nuser supplied instruction\n[/server-turn-time]';
    const agent = { additional_instructions: supplied };
    agent.additional_instructions = setTurnTime(agent, turnTimeContext(instant, 'UTC'));
    agent.additional_instructions = setTurnTime(agent, turnTimeContext(instant + 1000, 'UTC'));
    expect(agent.additional_instructions).toContain(supplied);
    expect(fingerprintAdditionalInstructions(agent)).toBe(supplied);
  });

  it('replaces its own prior block when initialization clones a reused agent', () => {
    const original = { additional_instructions: 'existing' };
    original.additional_instructions = setTurnTime(original, turnTimeContext(instant, 'UTC'));
    const copy = { ...original };
    const next = setTurnTime(copy, turnTimeContext(instant + 1000, 'UTC'), original);
    expect(next).not.toContain('18:30:00.000Z');
    expect(next.match(/\[server-turn-time\]/g)).toHaveLength(1);
    expect(original.additional_instructions).toContain('18:30:00.000Z');
  });
});
