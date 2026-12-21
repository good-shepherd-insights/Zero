/**
 * The colours a label can have. They are saved with each label and sent to the mail provider, so
 * they are fixed data (label-colours.json), not theme tokens.
 */
import colours from './label-colours.json';

export const LABEL_COLORS = colours.choices;
/** What a label without a chosen colour is saved with. */
export const DEFAULT_LABEL_COLOR = colours.default;
export type LabelColor = (typeof LABEL_COLORS)[number];
