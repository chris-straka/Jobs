import {
  LINKEDIN_CLEAN_KEY,
  isFeedPath,
  isLinkedInHost,
  parseLinkedInCleanSettings,
  startLinkedInClean,
} from "./linkedin-clean.js";

function redirectToJobs(): void {
  // Other LinkedIn sites, such as business.linkedin.com, have their own homepages.
  if (/^(www\.)?linkedin\.com$/.test(location.hostname) && isFeedPath(location.pathname)) {
    location.replace("https://www.linkedin.com/jobs/");
  } else if (/^\/search\/results\/all\/?$/i.test(location.pathname)) {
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
  redirectToJobs();
  // Both the Home link and header search can change the URL in place.
  if ("navigation" in window && window.navigation instanceof EventTarget) {
    window.navigation.addEventListener("currententrychange", redirectToJobs);
  }

  void chrome.storage.local
    .get([LINKEDIN_CLEAN_KEY])
    .then((stored) => startLinkedInClean(parseLinkedInCleanSettings(stored[LINKEDIN_CLEAN_KEY])))
    .catch(() => {});
}
