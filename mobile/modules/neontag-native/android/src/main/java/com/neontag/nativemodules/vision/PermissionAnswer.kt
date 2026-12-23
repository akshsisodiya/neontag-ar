package com.neontag.nativemodules.vision

private const val NO_DIALOG_MS = 400L

/**
 * What the answer to a permission request means for the app: 'granted' | 'denied' (asking again is possible) | 'blocked'.
 * Android does not say whether it showed its dialog; [couldExplain] and [canExplain] are
 * shouldShowRequestPermissionRationale() before and after.
 */
internal fun permissionAnswer(
    granted: Boolean,
    /** The dialog was closed without an answer, for example by another window. */
    interrupted: Boolean,
    couldExplain: Boolean,
    canExplain: Boolean,
    tookMs: Long,
): String =
    when {
      granted -> "granted"
      interrupted || canExplain -> "denied"
      // Refused for the second time, or no dialog was shown: only the settings help now. A dialog dismissed on the first
      // request looks the same but took longer.
      couldExplain || tookMs < NO_DIALOG_MS -> "blocked"
      else -> "denied"
    }
