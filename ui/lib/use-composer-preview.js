import { useLayoutEffect, useState } from "preact/hooks";
import { composerDraftKey, composerDrafts } from "./composer-drafts.js";
import { composerDraftPreview, sameDraftPreview } from "./composer-draft-preview.js";

export function useComposerPreview(kind, id) {
  const key = composerDraftKey(kind, id);
  const [state, setState] = useState(() => ({ key, value: composerDraftPreview(composerDrafts.get(key)) }));
  useLayoutEffect(() => {
    const update = draft => {
      const value = composerDraftPreview(draft);
      setState(old => old.key === key && sameDraftPreview(old.value, value) ? old : { key, value });
    };
    const off = composerDrafts.subscribe(key, update);
    update(composerDrafts.get(key));
    return off;
  }, [key]);
  return state.key === key ? state.value : composerDraftPreview(composerDrafts.get(key));
}
