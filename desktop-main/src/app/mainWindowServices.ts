import {
  forgetStorageAnalytics,
  initBackgroundStorageAnalytics,
} from "@/shared/utils/cacheManager";
import { api, initEdgeKey, registerSignOutTask } from "@/shared/api";
import { initClientVisitorSession } from "@/shared/youtube";
import { initSavedTracks } from "@/features/library/saved";
import { initConnectivity } from "@/features/connectivity";
import { initLyricsChangeSync } from "@/features/player/engine/lyricsChangeSync";
import { initAudioMixEngine } from "@/features/audioMix";

export function initMainWindowServices() {
  initBackgroundStorageAnalytics();
  initClientVisitorSession();
  initConnectivity();
  initSavedTracks();
  initLyricsChangeSync();
  initAudioMixEngine();
  initEdgeKey(() => api.fetchEdgeKey());
  registerSignOutTask(forgetStorageAnalytics);
}
