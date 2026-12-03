import { config } from "@vscode/l10n";
import type { l10nJsonFormat } from "@vscode/l10n";

// Re-export `t` so webview modules share one import point.
export { t } from "@vscode/l10n";

declare global {
  interface Window {
    /** Merged l10n bundle injected by the extension host before this script runs. */
    __LYNVO_I18N__?: l10nJsonFormat;
  }
}

// The extension host injects the merged (English base + locale) bundle
// into the page before this module loads,
// so configure the webview's @vscode/l10n copy with it.
// Without it, t() still degrades to the English keys.
if (typeof window !== "undefined" && window.__LYNVO_I18N__) {
  config({ contents: window.__LYNVO_I18N__ });
}

// The display language code that the webview renders with (e.g. "de").
// This exist for exposing the current display language code to the extension for
// edge cases where localizations has to be parametrized (e.g. getModifierKeyLabel);
// defaults to "en" until the host tells us otherwise.
let activeLanguageCode = "en";

// Re-configure the webview's l10n bundle at runtime
// (caused by the display language toggle command).
// t() reads the module-level bundle at call time,
// so that a re-render after this call picks up the new strings.
export function setWebviewLanguage(bundle: l10nJsonFormat, lang?: string): void {
  config({ contents: bundle });
  if (lang && lang.trim()) {
    activeLanguageCode = lang.trim().toLowerCase().split("-")[0].split("_")[0];
  }
}

/** The active display language code (e.g. "de"), as reported by the extension host. */
export function getWebviewLanguage(): string {
  return activeLanguageCode;
}
