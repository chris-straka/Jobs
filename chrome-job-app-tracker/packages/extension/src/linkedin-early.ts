import {
  LINKEDIN_CLEAN_KEY,
  isLinkedInHost,
  parseLinkedInCleanSettings,
  startLinkedInClean,
} from "./linkedin-clean.js";

function redirectAllResultsToJobs(): void {
  if (/^\/search\/results\/all\/?$/i.test(location.pathname)) {
    // Keep the exact query and skip mixed results when going Back.
    location.replace(`${location.origin}/jobs/search/${location.search}`);
  }
}

// document_start entry (see manifest): the observer attaches before first
// paint, so modules hide on insert instead of flashing. documentElement
// always exists here; the sweep simply no-ops on the empty DOM and the
// observer catches everything after. Server-free, and it never throws, so
// declutter can never break capture.
if (typeof chrome !== "undefined" && chrome.runtime?.id && isLinkedInHost(location.hostname)) {
  redirectAllResultsToJobs();
  // LinkedIn also changes the URL in place when searching from its header.
  if ("navigation" in window && window.navigation instanceof EventTarget) {
    window.navigation.addEventListener("currententrychange", redirectAllResultsToJobs);
  }

  void chrome.storage.local
    .get([LINKEDIN_CLEAN_KEY])
    .then((stored) => startLinkedInClean(parseLinkedInCleanSettings(stored[LINKEDIN_CLEAN_KEY])))
    .catch(() => {});
}
