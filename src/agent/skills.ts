/** Skill selections are capabilities discovered on the execution device, not arbitrary client paths. */
export interface SkillRef { name: string; path: string }
export const MAX_SELECTED_SKILLS = 8;
export function resolveSkillSelection(value: unknown, catalog?: any): SkillRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_SELECTED_SKILLS) throw new Error("每条消息最多选择 8 个技能。");
  const seen = new Set<string>();
  return value.map((raw: any) => {
    if (!raw || typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > 256 || typeof raw.path !== "string" || !raw.path || raw.path.length > 4096 || /[\u0000-\u001f]/.test(raw.name + raw.path)) throw new Error("技能选择格式无效，请重新选择。");
    if (seen.has(raw.path)) throw new Error("同一技能请只选择一次。");
    seen.add(raw.path);
    if (catalog) {
      const match = (catalog.data || []).flatMap((entry: any) => entry.skills || []).find((skill: any) => skill.enabled === true && skill.name === raw.name && skill.path === raw.path);
      if (!match) throw new Error("所选技能已失效、已禁用或不属于当前设备，请刷新技能列表。");
      return { name: match.name, path: match.path };
    }
    return { name: raw.name, path: raw.path };
  });
}
