import { Logger } from '../../core/system/logger';
import { showSnackBar } from '../widgets/SnackBar';

type SnackOpts = { background?: string; duration?: number };

/**
 * Writes text to the clipboard and only reports success when the write
 * actually resolved. Returns whether the text is on the clipboard.
 * Pass successMessage: null when the caller gives its own success feedback.
 */
export async function copyTextToClipboard(
  text: string,
  opts: { successMessage?: string | null; snackOptions?: SnackOpts } = {},
): Promise<boolean> {
  const write = navigator.clipboard?.writeText(text);
  if (!write) {
    Logger.e('Clipboard unavailable');
    showSnackBar('Couldn’t copy — clipboard is not available here.', { duration: 2000 });
    return false;
  }
  try {
    await write;
  } catch (e) {
    Logger.e('Clipboard write failed', e);
    showSnackBar('Couldn’t copy. Please try again.', { duration: 2000 });
    return false;
  }
  const message = opts.successMessage === undefined ? 'Copied to clipboard' : opts.successMessage;
  if (message) showSnackBar(message, opts.snackOptions ?? { duration: 1000 });
  return true;
}
