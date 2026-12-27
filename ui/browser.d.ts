interface Navigator {
  readonly standalone?: boolean;
  readonly deviceMemory?: number;
}

interface Window {
  __ambBoot?: { ready(): void };
  webkitAudioContext?: typeof AudioContext;
  queryLocalFonts?: () => Promise<Array<{ family: string }>>;
  completionMessages(language: string): Record<string, string>;
}

// Classic script shared by the root service worker and the home-screen page.
declare module "*/boji-completion-text.js";
