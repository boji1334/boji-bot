// Generated Orca web catalog: v1.4.320 c8fecc7869c364120d9b0c0b45bdf128e4a5a538
/*
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/

// src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership.ts
var EXPIRING_AGENT_MODEL_LISTING_TTL_MS = 15 * 6e4;

// src/shared/agent-session/options/model-catalog/structured-agent-session-discovered-model.ts
function structuredModelEfforts(model) {
  return [...model.efforts, ...model.chatEfforts ?? []];
}
function isFastServiceTier(tier) {
  return tier.label.toLowerCase() === "fast" || tier.value.toLowerCase() === "fast";
}
function serviceTierOption(tiers, defaultFastMode) {
  const fast = defaultFastMode ? tiers.find(isFastServiceTier) : void 0;
  return {
    id: "serviceTier",
    label: "Speed",
    category: "mode",
    kind: {
      type: "select",
      choices: [{ value: "default", label: "Standard" }, ...tiers],
      defaultValue: fast?.value ?? "default",
      ...fast ? { defaultIsCliDefault: true } : {}
    },
    apply: {}
  };
}

// src/shared/agent-session/options/reconciliation/structured-agent-session-effective-tier.ts
var STANDARD_SERVICE_TIER = "default";
function effectiveServiceTier(input) {
  const { tier, modelTiers } = input;
  if (tier === STANDARD_SERVICE_TIER || !modelTiers || modelTiers.includes(tier)) {
    return tier;
  }
  return input.reported && !input.listedTiers.includes(tier) ? tier : STANDARD_SERVICE_TIER;
}

// <stdin>
var catalogVersion = "v1.4.320";
export {
  catalogVersion,
  effectiveServiceTier,
  isFastServiceTier,
  serviceTierOption,
  structuredModelEfforts
};
