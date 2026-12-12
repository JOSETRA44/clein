/**
 * Quotes one argument for the device-side POSIX shell. `adb shell` and
 * `adb exec-out` join their arguments into a single command line, so every
 * user-supplied value must be quoted before it reaches the device.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
