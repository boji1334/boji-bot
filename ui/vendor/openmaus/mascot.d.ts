import type { ComponentType } from "preact";

export const CursorAvatar: ComponentType<{
  size: number | string;
  state: string;
  gradient: string[];
  lookAround: number;
  paused: boolean;
  spring: number;
  autoBlink: boolean;
  autoExpression: boolean;
  effects: boolean;
  glyphs: boolean;
}>;
