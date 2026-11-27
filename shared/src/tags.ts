/** Quick "how did it happen" tags for goals, in the order they're shown. */
export const GOAL_TAGS: { id: string; label: string }[] = [
  { id: 'rebound', label: 'Rebound' },
  { id: 'rush', label: 'Rush' },
  { id: 'oddman', label: 'Odd-man rush' },
  { id: 'breakaway', label: 'Breakaway' },
  { id: 'turnover', label: 'Off a turnover' },
  { id: 'cycle', label: 'Cycle / forecheck' },
  { id: 'faceoff', label: 'Off the faceoff' },
  { id: 'point', label: 'Point shot' },
  { id: 'screen', label: 'Screen' },
  { id: 'deflection', label: 'Deflection' },
  { id: 'wrap', label: 'Wraparound' },
  { id: 'bad', label: 'Soft goal' },
];
const LABEL = new Map(GOAL_TAGS.map((t) => [t.id, t.label]));
/** "Rebound · Screen" (unknown ids are shown as they are) */
export const tagLabels = (tags?: string[]) => (tags ?? []).map((t) => LABEL.get(t) ?? t).join(' · ');
