import {
  collectThemeIssues,
  collectThemeWarningIssues,
  THEME_VERSION,
  themeColorTokens,
} from './theme';

describe('shared action-surface theme tokens', () => {
  it('recognizes action fills and their hover roles in both theme validation passes', () => {
    const actionColors = {
      'rgb-surface-action': '37 99 235',
      'rgb-surface-action-hover': '29 78 216',
    };
    const theme = {
      version: THEME_VERSION,
      name: 'action-surface-contract',
      modes: {
        light: { colors: actionColors },
        dark: { colors: actionColors },
      },
    };

    expect(themeColorTokens).toEqual(
      expect.arrayContaining(['rgb-surface-action', 'rgb-surface-action-hover']),
    );
    expect(collectThemeIssues(theme)).toEqual([]);
    expect(collectThemeWarningIssues(theme)).toEqual([]);
  });
});
