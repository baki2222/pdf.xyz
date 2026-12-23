/** Request Signatures' size limits, for its readers here and in a child. */
export const SIGNATURE_REQUEST_LIMITS = {
  maxInputBytes: 100 * 1024 * 1024,
  maxOutputBytes: 100 * 1024 * 1024,
} as const;
