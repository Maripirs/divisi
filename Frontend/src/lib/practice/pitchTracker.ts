// The mic tracker Pitch mode uses on the piece page. Null until Slice 6's
// `micTracker.ts` is wired in here (adapt it to `PitchTracker`: `start`
// takes the frame callback and rejects with a `MicError` or a getUserMedia
// DOMException). While null, the Pitch button stays disabled.

import type { PitchTrackerFactory } from './pitchMode';

export const createPitchTracker: PitchTrackerFactory | null = null;
