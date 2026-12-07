/* Types for the console's bilingual copy module. The module is plain ESM served
   to the browser; this declaration lets `tsc --noEmit` type the node tests. */

export type Translate = (key: string, vars?: Record<string, unknown>) => string;

export const LOCALES: string[];
export const DEFAULT_LOCALE: string;
export interface PackOverlay {
  name?: string;
  description?: string;
  evidenceScale?: string[];
  questions?: Record<
    string,
    { prompt?: string; options?: Record<string, string> }
  >;
  gates?: Record<string, { name?: string; criteria?: string; falsifier?: string }>;
}
export const PACK_ZH: Record<string, PackOverlay>;
export function messageKeys(locale: unknown): string[];
export function normalizeLocale(value: unknown): string;
export function localeTag(locale: unknown): string;
export function createTranslator(locale?: string): Translate;
export function plural(translate: Translate, n: number, stem: string): string;
export function localizePack<T>(pack: T, locale: unknown): T;
export function localizePackOption(id: string, fallback: string, locale: unknown): string;
export function localizeQuestion<T>(packId: string, question: T, locale: unknown): T;
export function localizePrompt(packId: string, variable: string, prompt: string, locale: unknown): string;
export function localizeGate<T>(packId: string, gate: T, locale: unknown): T;
