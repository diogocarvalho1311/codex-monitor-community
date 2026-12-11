/** Online prediction evaluated only after the same execution explicitly completes. */
export interface PredictionError {
  /** Absolute error of the published interval midpoint, in seconds. */
  absoluteSeconds: number;
  /** Midpoint absolute error divided by max(actual remaining, 60 seconds). */
  relativeError: number;
  /** Whether the published bounds contained the actual remaining active time. */
  covered: boolean;
  /** Error of the median actually issued online; null for legacy predictions. */
  medianAbsoluteSeconds: number | null;
  /** Normalized median error; null when no median was issued. */
  medianRelativeError: number | null;
}

/** Evaluate a previously stored prediction without using future data to generate it. */
export function predictionError(
  min: number,
  max: number,
  actual: number,
  median: number | null = null,
): PredictionError {
  const absoluteSeconds = Math.abs((min + max) / 2 - actual);
  return {
    absoluteSeconds,
    relativeError: absoluteSeconds / Math.max(60, actual),
    covered: min <= actual && actual <= max,
    medianAbsoluteSeconds: median === null ? null : Math.abs(median - actual),
    medianRelativeError:
      median === null ? null : Math.abs(median - actual) / Math.max(60, actual),
  };
}
